'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction, closeQuickGame } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
const { snapshot } = require('../src/gameView');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');
const rs = require('../src/rulesSnapshot');

const BASE_AUTH = {
  clientRouteRevision: 'opportunity-routes-v1',
  clientQuickRevision: 'quick-mode-v1',
  stockInvestmentProtocol: 2,
  managementEconomyProtocol: 1,
  turnExperienceProtocol: 1,
  rulesProtocol: 1,
};

const V3_OPTS = {
  routeRevision: 'opportunity-routes-v1',
  worldRevision: 'world-news-v2',
  stockInvestmentRevision: 'stock-investment-v2',
  activeManagementRevision: 'active-management-v4',
  managementEconomyRevision: 'management-economy-v1',
  turnExperienceRevision: 'turn-experience-v1',
};

function makeClientSocket(id) {
  return { id, handshake: { auth: { ...BASE_AUTH } }, emit() {} };
}

function actionEnvelope(room, playerId, action, idSuffix = '1') {
  return {
    ...action,
    gameId: room.state.gameId,
    actionId: `r01:${room.code}:${idSuffix}`,
    decisionId: room.actionClock.decisionId,
    actorRevision: room.state.actorRevision[playerId],
  };
}

function makeFakeRoom(code, profileId, fakeNowRef) {
  const isQuick = profileId !== 'classic_g';
  const s = createGameState(code, ['甲', '乙'], 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 1000 } : {}),
  });
  const shIdx = s.board.findIndex(q => q.cityId === '上海');
  assert.ok(shIdx > 2, '上海 should exist on board past index 2');
  const sh = s.cities['上海'];
  sh.ownerId = 'p0';
  sh.houseLevel = 4;
  sh.buildCosts = Array(4).fill(econ.buildFee(sh, s));
  sh.mortgaged = false;
  s.players[0].cities = ['上海'];
  s.players[0].lapDone = true;
  s.players[1].lapDone = true;
  s.firstRoundDone = true;
  s.turnIndex = 1;
  s.phase = 'waiting_roll';
  s.players[1].position = shIdx - 2;
  s.diceBag = [2];
  s.players[1].cash = 150000;
  s.players[0].cash = 150000;
  s.routeFlow.initialCompletedOrdinal = 3;
  s.routeFlow.initialDueOrdinal = 3;
  s.routeFlow.quickDueMask = [true, true];
  inv.listing(s, '上海');

  const ac = createActionClock({ now: () => fakeNowRef.value, setTimeout: () => 1, clearTimeout: () => {} });
  const room = {
    code,
    hostId: 'sock-p0',
    players: [
      { id: 'p0', name: '甲', seat: 0, connected: true, socketId: 'sock-p0', kind: 'human' },
      { id: 'p1', name: '乙', seat: 1, connected: true, socketId: 'sock-p1', kind: 'human' },
    ],
    state: s,
    timers: new Map(),
    actionClock: ac,
    lastEvents: [],
    lastEventBase: 0,
    events: [],
    rng: () => 0.1,
    quickClockOptions: { now: () => fakeNowRef.value, setTimeout: () => 1, clearTimeout: () => {} },
    botMemory: new Map(),
  };
  s.players[0].socketId = 'sock-p0';
  s.players[1].socketId = 'sock-p1';

  if (isQuick) {
    const v3r = rs.getV3Rules(s);
    const clock = createQuickClock({
      durationMs: v3r.durationMs,
      nodes: rs.quickNodesFor(v3r),
      now: () => fakeNowRef.value,
      setTimeout: () => 1,
      clearTimeout: () => {},
    });
    clock.start(s.gameId, 1000);
    room.quickClock = clock;
    room.quickTimeProvider = {
      read: () => clock.read(),
      close: () => closeQuickGame(room, 'time_limit'),
    };
  }
  ac.sync(s, () => {}, true, isQuick ? rs.getV3Rules(s).durationMs : null);
  rooms.set(code, room);
  return room;
}

function cleanupRoom(room) {
  room.quickClock?.stop();
  room.actionClock?.clear();
  rooms.delete(room.code);
}

test('R01: real room roll action on full Shanghai charges authoritative stage rent at every boundary', () => {
  const cases = [
    [0, 33000],
    [179999, 33000],
    [180000, 36300],
    [180001, 36300],
    [479999, 36300],
    [480000, 42900],
    [480001, 42900],
    [719999, 42900],
    [720000, 49500],
    [720001, 49500],
    [899999, 49500],
  ];

  for (const [elapsedMs, expectedRent] of cases) {
    const fakeNow = { value: 10000 };
    const code = 'R01' + elapsedMs;
    const room = makeFakeRoom(code, 'speed_s15', fakeNow);
    try {
      // Advance authoritative room clock without touching state.quick.elapsedMs or passing elapsedMs to quoteRent
      fakeNow.value = 10000 + elapsedMs;
      const timeNow = room.quickTimeProvider.read();
      room.actionClock.sync(room.state, () => {}, true, timeNow.totalRemainingMs);
      const beforeView = snapshot(room.state, 'p1', room.actionClock.view(room.state.gameId), {
        timeContext: timeNow,
      });
      assert.equal(beforeView.self.quotes.rent['上海'].income, expectedRent, `preview rent at ${elapsedMs}ms`);

      const p0Before = room.state.players[0].cash;
      const p1Before = room.state.players[1].cash;
      const res = runAction(room, makeClientSocket('sock-p1'), actionEnvelope(room, 'p1', { type: 'roll_dice' }, elapsedMs));
      assert.equal(res.ok, true, `roll at ${elapsedMs}ms should succeed: ${res.error}`);

      const p0Delta = room.state.players[0].cash - p0Before;
      const p1Delta = room.state.players[1].cash - p1Before;
      assert.equal(p1Delta, -expectedRent, `tenant deduction at ${elapsedMs}ms`);
      assert.equal(p0Delta, expectedRent, `owner credit at ${elapsedMs}ms`);

      const rentEvent = room.lastEvents.find(e => e.type === 'rent' && e.cityId === '上海');
      assert.ok(rentEvent, `rent event must exist at ${elapsedMs}ms`);
      assert.equal(rentEvent.finalAmount, expectedRent, `event finalAmount at ${elapsedMs}ms`);
    } finally {
      cleanupRoom(room);
    }
  }
});

test('R01: S15 at 900000ms and 900001ms rejects roll and closes game instead of charging rent', () => {
  for (const elapsedMs of [900000, 900001]) {
    const fakeNow = { value: 10000 };
    const room = makeFakeRoom('R01CL' + elapsedMs, 'speed_s15', fakeNow);
    try {
      fakeNow.value = 10000 + elapsedMs;
      const p0Before = room.state.players[0].cash;
      const p1Before = room.state.players[1].cash;
      const res = runAction(room, makeClientSocket('sock-p1'), actionEnvelope(room, 'p1', { type: 'roll_dice' }, elapsedMs));
      assert.equal(res.ok, false, `action at ${elapsedMs}ms must be rejected`);
      assert.equal(res.code, 'OVER');
      assert.equal(room.state.phase, 'game_over');
      assert.equal(room.state.quick.reason, 'time_limit');
      assert.equal(room.state.players[0].cash, p0Before);
      assert.equal(room.state.players[1].cash, p1Before);
    } finally {
      cleanupRoom(room);
    }
  }
});

test('R01: G and QB do not apply S15 rent multipliers even past 12 minutes', () => {
  for (const profileId of ['classic_g', 'quick_qb']) {
    const fakeNow = { value: 10000 };
    const room = makeFakeRoom('R01NO' + profileId, profileId, fakeNow);
    try {
      fakeNow.value = 10000 + 720000;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider ? room.quickTimeProvider.read().totalRemainingMs : null);
      const p0Before = room.state.players[0].cash;
      const p1Before = room.state.players[1].cash;
      const res = runAction(room, makeClientSocket('sock-p1'), actionEnvelope(room, 'p1', { type: 'roll_dice' }, profileId));
      assert.equal(res.ok, true, res.error);
      assert.equal(room.state.players[1].cash - p1Before, -33000, `${profileId} must stay 33000`);
      assert.equal(room.state.players[0].cash - p0Before, 33000, `${profileId} must stay 33000`);
    } finally {
      cleanupRoom(room);
    }
  }
});
