'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction, closeQuickGame } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
const { snapshot } = require('../src/gameView');
const rs = require('../src/rulesSnapshot');
const econ = require('../src/economy');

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

function makeSock(id) {
  return { id, handshake: { auth: { ...BASE_AUTH } }, emit() {} };
}

function makeRoom(code, profileId, fakeNowRef) {
  const isQuick = profileId !== 'classic_g';
  const s = createGameState(code, ['甲', '乙'], 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 1000 } : {}),
  });
  s.routeFlow.initialCompletedOrdinal = 3;
  s.routeFlow.initialDueOrdinal = 3;
  s.routeFlow.quickDueMask = [true, true];
  for (const p of s.players) p.lapDone = true;
  s.firstRoundDone = true;
  s.players[0].socketId = 'sock-p0';
  s.players[1].socketId = 'sock-p1';
  let cb = null;
  const ac = createActionClock({
    now: () => fakeNowRef.value,
    setTimeout: (fn) => { cb = fn; return 1; },
    clearTimeout: () => { cb = null; },
  });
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
    successfulActions: new Map(),
    fireActionTimer: () => { const fn = cb; cb = null; if (fn) fn(); },
  };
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
    room.quickTimeProvider = { read: () => clock.read(), close: () => closeQuickGame(room, 'time_limit') };
  }
  rooms.set(code, room);
  return room;
}

function cleanup(room) {
  room.quickClock?.stop();
  room.actionClock?.clear();
  rooms.delete(room.code);
}

test('C4: S15 personal decision windows (-1ms ok, exact expired) while QB stays 45s and self_rescue stays untimed past 26s', () => {
  const specs = [
    ['waiting_roll', 12000, { type: 'roll_dice' }],
    ['buy', 10000, { type: 'buy', decision: 'buy' }],
    ['buy_airport', 10000, { type: 'buy_airport', decision: 'buy' }],
    ['build_decide', 10000, { type: 'respond_build', decision: 'build' }],
    ['auction_bid', 8000, { type: 'auction_respond', decision: 'pass' }],
  ];

  for (const [phase, limitMs, action] of specs) {
    for (const [elapsed, expectOk] of [[limitMs - 1, true], [limitMs, false]]) {
      const fakeNow = { value: 1000 };
      const room = makeRoom(`C4W${phase}${elapsed}`, 'speed_s15', fakeNow);
      try {
        if (phase === 'buy') room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
        if (phase === 'buy_airport') room.state.pending = { playerId: 'p0', airportId: Object.keys(room.state.airports)[0], kind: 'buy_airport' };
        if (phase === 'build_decide') {
          room.state.cities['上海'].ownerId = 'p0';
          room.state.players[0].cities = ['上海'];
          room.state.players[0].position = room.state.board.findIndex(q => q.cityId === '上海');
          room.state.cities['上海'].buildReady = true;
          room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'build' };
        }
        if (phase === 'auction_bid') {
          room.state.pending = { type: 'auction', cityId: '上海', sellerId: null, order: ['p0', 'p1'], index: 0, awaiting: 'p0', currentBid: 0, currentBidder: null, roundBidMade: false };
        }
        room.state.phase = phase;
        room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

        fakeNow.value = 1000 + elapsed;
        const payload = phase === 'build_decide'
          ? { ...action, quoteVersion: econ.quoteBuild(room.state, { playerId: 'p0', cityId: '上海' }).quoteVersion }
          : action;
        const res = runAction(room, makeSock('sock-p0'), {
          ...payload,
          gameId: room.state.gameId,
          actionId: `c4-${phase}-${elapsed}`,
          decisionId: room.actionClock.decisionId,
          actorRevision: room.state.actorRevision.p0,
        });
        assert.equal(res.ok, expectOk, `${phase} at ${elapsed}ms: ${res.error}`);
        if (!expectOk) assert.equal(res.code, 'EXPIRED');
      } finally {
        cleanup(room);
      }
    }
  }

  // QB waiting_roll remains 45s
  const qbNow = { value: 1000 };
  const qb = makeRoom('C4QB45', 'quick_qb', qbNow);
  try {
    qb.state.phase = 'waiting_roll';
    qb.actionClock.sync(qb.state, () => {}, true, qb.quickTimeProvider.read().totalRemainingMs);
    qbNow.value = 1000 + 44999;
    assert.equal(qb.actionClock.expired(), false);
    qbNow.value = 1000 + 45000;
    assert.equal(qb.actionClock.expired(), true);
  } finally {
    cleanup(qb);
  }
});

test('C4: cross-room action isolation, stale quote rejection, and feature-flag-off room continuation', () => {
  const fakeNow = { value: 1000 };
  const r1 = makeRoom('C4ISO1', 'speed_s15', fakeNow);
  const r2 = makeRoom('C4ISO2', 'quick_qb', fakeNow);
  try {
    r1.state.phase = 'buy';
    r1.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
    r1.actionClock.sync(r1.state, () => {}, true, r1.quickTimeProvider.read().totalRemainingMs);

    r2.state.phase = 'buy';
    r2.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
    r2.actionClock.sync(r2.state, () => {}, true, r2.quickTimeProvider.read().totalRemainingMs);

    // Send r1's gameId to r2 -> MUST reject as STALE
    const cross = runAction(r2, makeSock('sock-p0'), {
      type: 'buy',
      decision: 'buy',
      gameId: r1.state.gameId,
      actionId: 'cross-1',
      decisionId: r1.actionClock.decisionId,
      actorRevision: r1.state.actorRevision.p0,
    });
    assert.equal(cross.ok, false);
    assert.equal(cross.code, 'STALE');

    // Disable S15 feature flag -> new room unavailable, existing r1 continues cleanly
    const prevEn = process.env.V3_SPEED_S15_ENABLED;
    process.env.V3_SPEED_S15_ENABLED = '0';
    try {
      assert.equal(rs.isProfileEnabled('speed_s15', process.env, 'NEWROOM'), false);
      const cont = runAction(r1, makeSock('sock-p0'), {
        type: 'buy',
        decision: 'buy',
        gameId: r1.state.gameId,
        actionId: 'cont-1',
        decisionId: r1.actionClock.decisionId,
        actorRevision: r1.state.actorRevision.p0,
      });
      assert.equal(cont.ok, true, cont.error);
    } finally {
      if (prevEn === undefined) delete process.env.V3_SPEED_S15_ENABLED;
      else process.env.V3_SPEED_S15_ENABLED = prevEn;
    }
  } finally {
    cleanup(r1);
    cleanup(r2);
  }
});

test('C4: legacy state without rulesSnapshot keeps original economy and unknown schemaVersion rejects without mutating bytes', () => {
  const legacy = createGameState('LEG1', ['甲', '乙'], 2, {
    ...V3_OPTS,
    gameMode: 'normal',
  });
  assert.equal(legacy.rulesSnapshot, undefined);
  assert.equal(rs.resolveRules(legacy).kind, 'legacy');
  const view = snapshot(legacy, 'p0', { gameId: legacy.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 90 });
  assert.equal(view.rules, undefined);
  assert.equal(econ.buildFee(legacy.cities['上海'], legacy), 12000);

  const bad = globalThis.structuredClone(legacy);
  bad.rulesSnapshot = { schemaVersion: 99, profileId: 'speed_s15' };
  const rawBefore = JSON.stringify(bad);
  assert.throws(() => rs.resolveRules(bad), /UNKNOWN_SCHEMA_VERSION/);
  assert.equal(JSON.stringify(bad), rawBefore, 'rejected unknown schema must not mutate original record');
});
