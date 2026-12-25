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

// ---- V3.0 Round 3: C1a-C1f authoritative accept-time vs finalization deadline tests ----

function makeMultiRoom(code, profileId, names, fakeNowRef) {
  const isQuick = profileId !== 'classic_g';
  const s = createGameState(code, names, 2, {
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

  let pendingTimerCb = null;
  const ac = createActionClock({
    now: () => fakeNowRef.value,
    setTimeout: (fn) => { pendingTimerCb = fn; return 1; },
    clearTimeout: () => { pendingTimerCb = null; },
  });
  const roomPlayers = names.map((name, i) => {
    const pid = `p${i}`;
    const sockId = `sock-${pid}`;
    s.players[i].socketId = sockId;
    return { id: pid, name, seat: i, connected: true, socketId: sockId, kind: 'human' };
  });
  const room = {
    code,
    hostId: 'sock-p0',
    players: roomPlayers,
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

for (const [profileId, T] of [['quick_qb', 1800000], ['speed_s15', 900000]]) {
  test(`C1a (${profileId}): surrender accepted at T-1 preserves normal when clock jumps to T+5 after quickEndIntent`, () => {
    const fakeNow = { value: 1000 };
    const room = makeMultiRoom(`C1A${profileId}`, profileId, ['甲', '乙'], fakeNow);
    try {
      room.state.phase = 'waiting_roll';
      room.state.turnIndex = 0;
      fakeNow.value = 1000 + T - 1;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      let jumped = false;
      const trace = [];
      const origRead = room.quickClock.read;
      room.quickClock.read = () => {
        if (!jumped && room.state?.quickEndIntent === 'normal' && room.state.quick.status !== 'closed') {
          jumped = true;
          fakeNow.value = 1000 + T + 5;
          trace.push({ step: 'clock_jumped_after_intent', elapsedMs: T + 5, quickEndIntent: room.state.quickEndIntent });
        }
        const t = origRead();
        trace.push({ step: 'read', elapsedMs: t.elapsedMs, quickEndIntent: room.state?.quickEndIntent || null, status: room.state?.quick?.status });
        return t;
      };

      const res = runAction(room, makeClientSocket('sock-p0'), {
        type: 'surrender',
        gameId: room.state.gameId,
        actionId: `c1a-${profileId}`,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      });

      assert.equal(jumped, true, 'clock jump must actually trigger between quickEndIntent and finalization');
      assert.equal(res.ok, true, `surrender at T-1 must succeed: ${res.error}`);
      assert.equal(room.state.phase, 'game_over');
      assert.equal(room.state.quick.reason, 'normal', `trace=${JSON.stringify(trace)}`);
      assert.equal(room.state.quick.result.reason, 'normal');
      assert.equal(room.gameRecord.endReason, 'normal');
      assert.deepEqual(room.state.quick.result.winnerIds, ['p1']);
      const shareSum = room.state.quick.result.winnerIds.reduce((s) => s + 1 / room.state.quick.result.winnerIds.length, 0);
      assert.equal(shareSum, 1);
      assert.ok(room.state.quick.elapsedMs <= T - 1, 'recorded elapsedMs must reflect accepted time, not T+5');
    } finally {
      cleanup(room);
    }
  });

  test(`C1b (${profileId}): real bankruptcy liquidation at T-1 preserves normal when clock jumps to T+5`, () => {
    const fakeNow = { value: 1000 };
    const room = makeMultiRoom(`C1B${profileId}`, profileId, ['甲', '乙'], fakeNow);
    try {
      room.state.phase = 'self_rescue';
      room.state.turnIndex = 0;
      room.state.players[0].cash = -5000;
      room.state.pending = { playerId: 'p0', kind: 'self_rescue', due: 5000, reason: '支付租金' };
      fakeNow.value = 1000 + T - 1;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      let jumped = false;
      const origRead = room.quickClock.read;
      room.quickClock.read = () => {
        if (!jumped && room.state?.quickEndIntent === 'normal' && room.state.quick.status !== 'closed') {
          jumped = true;
          fakeNow.value = 1000 + T + 5;
        }
        return origRead();
      };

      const res = runAction(room, makeClientSocket('sock-p0'), {
        type: 'rescue_done',
        gameId: room.state.gameId,
        actionId: `c1b-${profileId}`,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      });

      assert.equal(jumped, true);
      assert.equal(res.ok, true, res.error);
      assert.equal(room.state.players[0].alive, false);
      assert.equal(room.state.quick.reason, 'normal');
      assert.deepEqual(room.state.quick.result.winnerIds, ['p1']);
      const bankruptCount = room.events.filter(e => e.type === 'bankrupt').length;
      assert.equal(bankruptCount, 1, 'bankruptcy must execute exactly once');
    } finally {
      cleanup(room);
    }
  });

  test(`C1c (${profileId}): first submission of surrender or buy at T and T+1 is rejected as OVER with time_limit`, () => {
    for (const [offset, kind] of [[0, 'surrender'], [1, 'surrender'], [0, 'buy'], [1, 'buy']]) {
      const fakeNow = { value: 1000 };
      const room = makeMultiRoom(`C1C${profileId}${offset}${kind}`, profileId, ['甲', '乙'], fakeNow);
      try {
        if (kind === 'buy') {
          room.state.phase = 'buy';
          room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
        } else {
          room.state.phase = 'waiting_roll';
          room.state.turnIndex = 0;
        }
        room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
        const beforeCash = room.state.players[0].cash;

        fakeNow.value = 1000 + T + offset;
        const payload = kind === 'buy'
          ? { type: 'buy', decision: 'buy' }
          : { type: 'surrender' };
        const res = runAction(room, makeClientSocket('sock-p0'), {
          ...payload,
          gameId: room.state.gameId,
          actionId: `c1c-${profileId}-${offset}-${kind}`,
          decisionId: room.actionClock.decisionId,
          actorRevision: room.state.actorRevision.p0,
        });

        assert.equal(res.ok, false);
        assert.equal(res.code, 'OVER');
        assert.equal(room.state.phase, 'game_over');
        assert.equal(room.state.quick.reason, 'time_limit');
        assert.equal(room.state.cities['上海'].ownerId, null);
        assert.equal(room.state.players[0].cash, beforeCash);
        assert.equal(room.state.players[0].alive, true);
      } finally {
        cleanup(room);
      }
    }
  });

  test(`C1d (${profileId}): 3-player game with 1 surrender still leaves 2 alive, closes as time_limit by net assets`, () => {
    const fakeNow = { value: 1000 };
    const room = makeMultiRoom(`C1D${profileId}`, profileId, ['甲', '乙', '丙'], fakeNow);
    try {
      room.state.phase = 'waiting_roll';
      room.state.turnIndex = 0;
      room.state.players[1].cash = 180000;
      room.state.players[2].cash = 180000;
      fakeNow.value = 1000 + T - 1000;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      const res = runAction(room, makeClientSocket('sock-p0'), {
        type: 'surrender',
        gameId: room.state.gameId,
        actionId: `c1d-surrender-${profileId}`,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      });
      assert.equal(res.ok, true, res.error);
      assert.equal(room.state.phase, 'waiting_roll');
      assert.equal(room.state.quickEndIntent, undefined);
      assert.equal(room.state.players.filter(p => p.alive).length, 2);

      fakeNow.value = 1000 + T;
      closeQuickGame(room, 'time_limit');
      assert.equal(room.state.phase, 'game_over');
      assert.equal(room.state.quick.reason, 'time_limit');
      assert.deepEqual(room.state.quick.result.winnerIds.sort(), ['p1', 'p2']);
      assert.equal(room.state.winner, null, 'tied winners must not collapse to a single winner');
    } finally {
      cleanup(room);
    }
  });

  test(`C1e (${profileId}): global deadline and personal timeout at exact same instant produce identical result regardless of order`, () => {
    function runOrder(first) {
      const fakeNow = { value: 1000 };
      const room = makeMultiRoom(`C1E${profileId}${first}`, profileId, ['甲', '乙'], fakeNow);
      try {
        room.state.phase = 'buy';
        room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
        fakeNow.value = 1000 + T - 1000;
        room.actionClock.sync(room.state, () => {
          runAction(room, null, { type: 'buy', decision: 'pass' }, 'timeout');
        }, true, room.quickTimeProvider.read().totalRemainingMs);
        const beforeCash = room.state.players[0].cash;

        fakeNow.value = 1000 + T;
        if (first === 'personal') {
          room.fireActionTimer();
          closeQuickGame(room, 'time_limit');
        } else {
          closeQuickGame(room, 'time_limit');
          room.fireActionTimer();
        }
        assert.equal(room.state.players[0].cash, beforeCash);
        assert.equal(room.state.cities['上海'].ownerId, null);
        return {
          reason: room.state.quick.reason,
          winnerIds: room.state.quick.result.winnerIds,
          ranking: room.state.quick.result.ranking.map(r => ({ playerId: r.playerId, rank: r.rank, netAssets: r.netAssets })),
          endEvents: room.events.filter(e => e.kind === 'quick_end').length,
        };
      } finally {
        cleanup(room);
      }
    }
    const r1 = runOrder('personal');
    const r2 = runOrder('global');
    assert.deepEqual(r1, r2);
    assert.equal(r1.reason, 'time_limit');
    assert.equal(r1.endEvents, 1);
  });

  test(`C1f (${profileId}): replay, timer callback, and reconnect after normal close do not change reason or duplicate history`, () => {
    const fakeNow = { value: 1000 };
    const room = makeMultiRoom(`C1F${profileId}`, profileId, ['甲', '乙'], fakeNow);
    try {
      room.state.phase = 'waiting_roll';
      room.state.turnIndex = 0;
      fakeNow.value = 1000 + T - 1;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      const env = {
        type: 'surrender',
        gameId: room.state.gameId,
        actionId: `c1f-${profileId}`,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      };
      const r1 = runAction(room, makeClientSocket('sock-p0'), env);
      assert.equal(r1.ok, true, r1.error);
      const recordRef = room.gameRecord;
      const winEventsBefore = room.events.filter(e => e.kind === 'quick_end').length;

      fakeNow.value = 1000 + T + 50;
      const r2 = runAction(room, makeClientSocket('sock-p0'), env);
      assert.deepEqual(r2, r1);
      closeQuickGame(room, 'time_limit');
      room.fireActionTimer();
      assert.equal(room.state.quick.reason, 'normal');
      assert.equal(room.gameRecord, recordRef);
      assert.equal(room.events.filter(e => e.kind === 'quick_end').length, winEventsBefore);
    } finally {
      cleanup(room);
    }
  });
}
