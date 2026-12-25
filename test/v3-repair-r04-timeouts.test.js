'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction, closeQuickGame } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
const rs = require('../src/rulesSnapshot');
const quick = require('../src/quickMode');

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
  s.players[0].lapDone = true;
  s.players[1].lapDone = true;
  s.firstRoundDone = true;
  s.players[0].socketId = 'sock-p0';
  s.players[1].socketId = 'sock-p1';

  let pendingTimerCb = null;
  const ac = createActionClock({
    now: () => fakeNowRef.value,
    setTimeout: (fn) => { pendingTimerCb = fn; return 1; },
    clearTimeout: () => { pendingTimerCb = null; },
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
    fireActionTimer: () => { const fn = pendingTimerCb; pendingTimerCb = null; if (fn) fn(); },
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
    room.quickTimeProvider = {
      read: () => clock.read(),
      close: () => closeQuickGame(room, 'time_limit'),
    };
  }
  rooms.set(code, room);
  return room;
}

function cleanup(room) {
  room.quickClock?.stop();
  room.actionClock?.clear();
  rooms.delete(room.code);
}

test('R04: buy decision window boundary 9999ms succeeds, 10000ms rejects as EXPIRED without spending cash', () => {
  for (const [elapsed, expectOk] of [[9999, true], [10000, false]]) {
    const fakeNow = { value: 1000 };
    const room = makeRoom('R04B' + elapsed, 'speed_s15', fakeNow);
    try {
      room.state.phase = 'buy';
      room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
      const beforeCash = room.state.players[0].cash;

      fakeNow.value = 1000 + elapsed;
      const res = runAction(room, makeClientSocket('sock-p0'), {
        type: 'buy',
        decision: 'buy',
        gameId: room.state.gameId,
        actionId: 'buy:' + elapsed,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      });

      assert.equal(res.ok, expectOk, `buy at ${elapsed}ms: ${res.error}`);
      if (expectOk) {
        assert.equal(room.state.cities['上海'].ownerId, 'p0');
        assert.ok(room.state.players[0].cash < beforeCash);
      } else {
        assert.equal(res.code, 'EXPIRED');
        assert.equal(room.state.cities['上海'].ownerId, null);
        assert.equal(room.state.players[0].cash, beforeCash);
      }
    } finally {
      cleanup(room);
    }
  }
});

test('R04: duplicate action receipt returns identical result without double deduction', () => {
  const fakeNow = { value: 1000 };
  const room = makeRoom('R04DUP', 'speed_s15', fakeNow);
  try {
    room.state.phase = 'buy';
    room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    const sock = makeClientSocket('sock-p0');
    const env = {
      type: 'buy',
      decision: 'buy',
      gameId: room.state.gameId,
      actionId: 'dup-buy-1',
      decisionId: room.actionClock.decisionId,
      actorRevision: room.state.actorRevision.p0,
    };
    const r1 = runAction(room, sock, env);
    assert.equal(r1.ok, true, r1.error);
    const cashAfter1 = room.state.players[0].cash;

    const r2 = runAction(room, sock, env);
    assert.equal(r2.ok, true);
    assert.deepEqual(r2, r1);
    assert.equal(room.state.players[0].cash, cashAfter1);

    // Same actionId with tampered payload must fail
    const r3 = runAction(room, sock, { ...env, decision: 'pass' });
    assert.equal(r3.ok, false);
    assert.equal(r3.code, 'ACTION_ID');
  } finally {
    cleanup(room);
  }
});

test('R04: self_rescue has no personal countdown past 26s and settles cleanly at global deadline', () => {
  const fakeNow = { value: 1000 };
  const room = makeRoom('R04SR', 'speed_s15', fakeNow);
  try {
    room.state.phase = 'self_rescue';
    room.state.pending = { playerId: 'p0', due: 5000, reason: '支付租金' };
    room.state.players[0].cash = -5000;
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

    fakeNow.value = 1000 + 26000;
    assert.equal(room.actionClock.expired(), false);
    assert.equal(room.actionClock.remainingMilliseconds(), null);
    assert.equal(room.state.players[0].alive, true);

    // Advance to global S15 deadline
    fakeNow.value = 1000 + 900000;
    const closed = closeQuickGame(room, 'time_limit');
    assert.equal(room.state.phase, 'game_over');
    assert.equal(room.state.quick.reason, 'time_limit');
    assert.deepEqual(closed.result?.winnerIds || room.state.quick.result.winnerIds, ['p1']);
  } finally {
    cleanup(room);
  }
});

test('R04: early win (last survivor) before deadline preserves normal reason when clock crosses deadline', () => {
  const fakeNow = { value: 1000 };
  const room = makeRoom('R04EW', 'speed_s15', fakeNow);
  try {
    room.state.phase = 'waiting_roll';
    room.state.turnIndex = 0;
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

    // Surrender right before deadline (new turn synced at 899999ms)
    fakeNow.value = 1000 + 899999;
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    const res = runAction(room, makeClientSocket('sock-p0'), {
      type: 'surrender',
      gameId: room.state.gameId,
      actionId: 'ew-surrender',
      decisionId: room.actionClock.decisionId,
      actorRevision: room.state.actorRevision.p0,
    });
    assert.equal(res.ok, true, res.error);
    assert.equal(room.state.phase, 'game_over');
    assert.equal(room.state.quick.reason, 'normal');

    // Second finalize after deadline must NOT change reason or double-emit
    fakeNow.value = 1000 + 900005;
    const again = quick.finalize(room.state, { reason: 'time_limit', elapsedMs: 900005, endedAt: 901005 });
    assert.equal(room.state.quick.reason, 'normal');
    assert.equal(again.events.length, 0);
  } finally {
    cleanup(room);
  }
});
