'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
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

function makeControlledRoom(code, profileId, fakeNowRef) {
  const s = createGameState(code, ['甲', '乙'], 2, {
    ...V3_OPTS,
    profileId,
    gameMode: 'quick',
    quickRevision: 'quick-mode-v1',
    startedAt: 1000,
  });
  s.routeFlow.initialCompletedOrdinal = 3;
  s.routeFlow.initialDueOrdinal = 3;
  s.routeFlow.quickDueMask = [true, true];
  s.players[0].lapDone = true;
  s.players[1].lapDone = true;
  s.firstRoundDone = true;
  s.players[0].socketId = 'sock-p0';
  s.players[1].socketId = 'sock-p1';
  s.phase = 'waiting_roll';
  s.turnIndex = 0;

  const ac = createActionClock({
    now: () => fakeNowRef.value,
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  const v3r = rs.getV3Rules(s);
  const clock = createQuickClock({
    durationMs: v3r.durationMs,
    nodes: rs.quickNodesFor(v3r),
    now: () => fakeNowRef.value,
    setTimeout: () => 1,
    clearTimeout: () => {},
  });
  clock.start(s.gameId, 1000);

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
    quickClock: clock,
    quickTimeProvider: {
      read: () => clock.read(),
      close: () => require('../server').closeQuickGame(room, 'time_limit'),
    },
  };
  ac.sync(s, () => {}, true, v3r.durationMs);
  rooms.set(code, room);
  return { room, durationMs: v3r.durationMs };
}

function cleanup(room) {
  room.quickClock?.stop();
  room.actionClock?.clear();
  rooms.delete(room.code);
}

for (const profileId of ['quick_qb', 'speed_s15']) {
  test(`Q-A08: ${profileId} action accepted at T-1 with clock advancing to T+5 before finalize preserves normal reason`, () => {
    const fakeNow = { value: 1000 };
    const { room, durationMs } = makeControlledRoom('QA08' + profileId.slice(-3).toUpperCase(), profileId, fakeNow);
    const trace = { profileId, durationMs };
    try {
      // Sync turn at T-1
      fakeNow.value = 1000 + durationMs - 1;
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      const origRead = room.quickClock.read.bind(room.quickClock);
      let readCount = 0;
      room.quickClock.read = () => {
        readCount += 1;
        // First 2 reads during runAction validation/acceptance happen at T-1.
        // Once the game state enters game_over (before finalize writes), advance to T+5.
        if (readCount >= 3 && room.state.phase === 'game_over' && !room.gameRecord) {
          fakeNow.value = 1000 + durationMs + 5;
        }
        const t = origRead();
        if (readCount === 1) trace.acceptElapsedMs = t.elapsedMs;
        if (room.state.phase === 'game_over' && trace.normalIntentElapsedMs === undefined) {
          trace.normalIntentElapsedMs = t.elapsedMs;
          trace.normalIntentPhase = room.state.phase;
          trace.normalIntentQuickStatus = room.state.quick.status;
        }
        return t;
      };

      const res = runAction(room, makeClientSocket('sock-p0'), {
        type: 'surrender',
        gameId: room.state.gameId,
        actionId: `qa08-t1-t5-${profileId}`,
        decisionId: room.actionClock.decisionId,
        actorRevision: room.state.actorRevision.p0,
      });

      trace.actionOk = res.ok;
      trace.closeElapsedMs = room.state.quick.elapsedMs;
      trace.closeReason = room.state.quick.reason;
      trace.recordEndReason = room.gameRecord?.endReason ?? room.gameRecord?.reason ?? null;
      trace.recordWinnerIds = room.gameRecord?.winnerIds ?? room.state.quick.result?.winnerIds ?? null;

      console.log('QA08_TRACE', JSON.stringify(trace));

      assert.equal(res.ok, true, res.error);
      assert.equal(room.state.phase, 'game_over');
      assert.equal(room.state.quick.reason, 'normal', `expected normal but got ${room.state.quick.reason} (trace=${JSON.stringify(trace)})`);
      assert.deepEqual(trace.recordWinnerIds, ['p1']);
    } finally {
      cleanup(room);
    }
  });
}
