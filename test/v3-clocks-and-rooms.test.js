'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { io: Client } = require('socket.io-client');
const { server, rooms, closeQuickGame } = require('../server');
const { createGameState } = require('../src/state');
const econ = require('../src/economy');
const routes = require('../src/opportunityRoutes');
const { createActionClock, decisionDescriptor } = require('../src/actionClock');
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

function listen() {
  return new Promise((resolve) => {
    const srv = server.listen(0, () => resolve(srv.address().port));
  });
}

function connect(port, auth = BASE_AUTH) {
  return new Promise((resolve) => {
    const sock = Client(`http://127.0.0.1:${port}`, { auth, transports: ['websocket'], forceNew: true });
    sock.on('connect', () => resolve(sock));
  });
}

function emitAck(sock, event, data) {
  return new Promise((resolve) => sock.emit(event, data, resolve));
}

function makeS15State(names = ['甲', '乙']) {
  return createGameState('S15T', names, 2, {
    ...V3_OPTS,
    profileId: 'speed_s15',
    gameMode: 'quick',
    quickRevision: 'quick-mode-v1',
    startedAt: 0,
  });
}

test('A01: feature flags, ready reset, rulesProtocol gate, and 3 parallel rooms on one server', async () => {
  const prevEnv = {
    V3_CLASSIC_G_ENABLED: process.env.V3_CLASSIC_G_ENABLED,
    V3_QUICK_QB_ENABLED: process.env.V3_QUICK_QB_ENABLED,
    V3_SPEED_S15_ENABLED: process.env.V3_SPEED_S15_ENABLED,
    V3_SPEED_S15_ROOMS: process.env.V3_SPEED_S15_ROOMS,
  };
  delete process.env.V3_CLASSIC_G_ENABLED;
  delete process.env.V3_QUICK_QB_ENABLED;
  delete process.env.V3_SPEED_S15_ENABLED;
  delete process.env.V3_SPEED_S15_ROOMS;

  const port = await listen();
  const sockets = [];
  try {
    const h1 = await connect(port);
    const g1 = await connect(port);
    const oldClient = await connect(port, { ...BASE_AUTH, rulesProtocol: undefined });
    sockets.push(h1, g1, oldClient);

    // 1. Default OFF: trying to select speed_s15 is rejected
    const r1 = await emitAck(h1, 'createRoom', { name: '房主G' });
    assert.equal(r1.ok, true);
    const deniedOff = await emitAck(h1, 'setRoomMode', { profileId: 'speed_s15', gameMode: 'quick' });
    assert.equal(deniedOff.ok, false);
    assert.equal(deniedOff.code, 'PROFILE_UNAVAILABLE');

    // Enable all three profiles for the test
    process.env.V3_CLASSIC_G_ENABLED = '1';
    process.env.V3_QUICK_QB_ENABLED = '1';
    process.env.V3_SPEED_S15_ENABLED = '1';

    // Non-host cannot switch mode
    await emitAck(g1, 'joinRoom', { roomCode: r1.roomCode, name: '房客G' });
    const nonHost = await emitAck(g1, 'setRoomMode', { profileId: 'classic_g', gameMode: 'normal' });
    assert.equal(nonHost.ok, false);

    // Host switches to classic_g -> increments settingsRevision
    const mG = await emitAck(h1, 'setRoomMode', { profileId: 'classic_g', gameMode: 'normal' });
    assert.equal(mG.ok, true);
    assert.equal(mG.profileId, 'classic_g');
    const rev1 = mG.settingsRevision;

    // Cannot start before guest confirms ready
    const notReady = await emitAck(h1, 'startGame', { profileId: 'classic_g', settingsRevision: rev1 });
    assert.equal(notReady.ok, false);
    assert.equal(notReady.code, 'NOT_READY');

    // Guest confirms ready, then host switches mode -> ready invalidated!
    const ready1 = await emitAck(g1, 'setRoomReady', { settingsRevision: rev1, ready: true });
    assert.equal(ready1.ok, true);
    const mQB = await emitAck(h1, 'setRoomMode', { profileId: 'quick_qb', gameMode: 'quick', expectedSettingsRevision: rev1 });
    assert.equal(mQB.ok, true);
    assert.ok(mQB.settingsRevision > rev1);
    const staleStart = await emitAck(h1, 'startGame', { profileId: 'quick_qb', settingsRevision: mQB.settingsRevision });
    assert.equal(staleStart.ok, false);
    assert.equal(staleStart.code, 'NOT_READY');

    // Switch back to classic_g, guest confirms, start G room
    const mG2 = await emitAck(h1, 'setRoomMode', { profileId: 'classic_g', gameMode: 'normal' });
    await emitAck(g1, 'setRoomReady', { settingsRevision: mG2.settingsRevision, ready: true });
    const startG = await emitAck(h1, 'startGame', { profileId: 'classic_g', settingsRevision: mG2.settingsRevision });
    assert.equal(startG.ok, true);

    // Old client without rulesProtocol blocked from starting V3 room
    const hOld = await connect(port);
    sockets.push(hOld);
    const rOld = await emitAck(hOld, 'createRoom', { name: '房主旧' });
    await emitAck(oldClient, 'joinRoom', { roomCode: rOld.roomCode, name: '旧客户端' });
    const mOld = await emitAck(hOld, 'setRoomMode', { profileId: 'classic_g', gameMode: 'normal' });
    await emitAck(oldClient, 'setRoomReady', { settingsRevision: mOld.settingsRevision, ready: true });
    const oldStart = await emitAck(hOld, 'startGame', { profileId: 'classic_g', settingsRevision: mOld.settingsRevision });
    assert.equal(oldStart.ok, false);
    assert.equal(oldStart.code, 'CLIENT_UPDATE_REQUIRED');

    // Open QB and S15 rooms in parallel on same server
    const hQB = await connect(port), gQB = await connect(port);
    const hS = await connect(port), gS = await connect(port);
    sockets.push(hQB, gQB, hS, gS);
    const rQB = await emitAck(hQB, 'createRoom', { name: '房主Q' });
    await emitAck(gQB, 'joinRoom', { roomCode: rQB.roomCode, name: '房客Q' });
    const setQB = await emitAck(hQB, 'setRoomMode', { profileId: 'quick_qb', gameMode: 'quick' });
    await emitAck(gQB, 'setRoomReady', { settingsRevision: setQB.settingsRevision, ready: true });
    assert.equal((await emitAck(hQB, 'startGame', { profileId: 'quick_qb', settingsRevision: setQB.settingsRevision })).ok, true);

    const rS = await emitAck(hS, 'createRoom', { name: '房主S' });
    process.env.V3_SPEED_S15_ROOMS = rS.roomCode;
    await emitAck(gS, 'joinRoom', { roomCode: rS.roomCode, name: '房客S' });
    const setS = await emitAck(hS, 'setRoomMode', { profileId: 'speed_s15', gameMode: 'quick' });
    assert.equal(setS.ok, true, setS.error);
    await emitAck(gS, 'setRoomReady', { settingsRevision: setS.settingsRevision, ready: true });
    assert.equal((await emitAck(hS, 'startGame', { profileId: 'speed_s15', settingsRevision: setS.settingsRevision })).ok, true);

    // Verify all 3 rooms coexist with distinct snapshots and durations
    const roomG = rooms.get(r1.roomCode);
    const roomQB = rooms.get(rQB.roomCode);
    const roomS = rooms.get(rS.roomCode);
    assert.equal(roomG.state.rulesSnapshot.profileId, 'classic_g');
    assert.equal(roomG.state.rulesSnapshot.durationMs, null);
    assert.equal(roomQB.state.rulesSnapshot.profileId, 'quick_qb');
    assert.equal(roomQB.state.quick.durationMs, 1800000);
    assert.equal(roomS.state.rulesSnapshot.profileId, 'speed_s15');
    assert.equal(roomS.state.quick.durationMs, 900000);

    // Verify closing S15 does not affect G or QB
    roomS.quickClock.stop();
    roomQB.quickClock.stop();
    closeQuickGame(roomS, 'time_limit');
    assert.equal(roomS.state.phase, 'game_over');
    assert.equal(roomQB.state.phase, 'opportunity_choose');
    assert.equal(roomG.state.phase, 'opportunity_choose');
  } finally {
    for (const r of rooms.values()) {
      r.quickClock?.stop();
      r.actionClock?.clear();
      clearTimeout(r.quickHeartbeat);
    }
    rooms.clear();
    for (const s of sockets) s.disconnect();
    await new Promise((res) => server.close(res));
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('A07: S15 rent stage boundary -1/0/+1 ms and opportunity/route/cutoff nodes', () => {
  const s = makeS15State();
  const c = s.cities['上海'];
  c.ownerId = 'p0';
  c.houseLevel = 4;
  c.buildCosts = [9000, 9000, 9000, 9000];
  s.players[0].cities = ['上海'];

  const checks = [
    [179999, 33000],
    [180000, 36300],
    [180001, 36300],
    [479999, 36300],
    [480000, 42900],
    [480001, 42900],
    [719999, 42900],
    [720000, 49500],
    [720001, 49500],
  ];
  for (const [ms, expected] of checks) {
    const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海', elapsedMs: ms });
    assert.equal(q.income, expected, `elapsedMs=${ms}`);
  }

  // Opportunity and route nodes
  const makeTime = (ms) => ({ mode: 'quick', elapsedMs: ms, totalRemainingMs: Math.max(0, 900000 - ms), closed: ms >= 900000 });
  routes.markQuickDue(s, makeTime(0));
  assert.equal(s.routeFlow.initialDueOrdinal, 1);
  routes.markQuickDue(s, makeTime(180000));
  assert.equal(s.routeFlow.initialDueOrdinal, 2);
  routes.markQuickDue(s, makeTime(360000));
  assert.equal(s.routeFlow.initialDueOrdinal, 3);
  routes.markQuickDue(s, makeTime(540000));
  assert.equal(s.routeFlow.quickDueMask[0], true);
  assert.equal(s.routeFlow.quickDueMask[1], false);
  routes.markQuickDue(s, makeTime(720000));
  assert.equal(s.routeFlow.quickDueMask[1], true);
  assert.equal(s.routeFlow.laterClosed, false);
  routes.markQuickDue(s, makeTime(780000));
  assert.equal(s.routeFlow.laterClosed, true);
});

test('A08: S15 tied net-asset finish produces both winners and is idempotent', () => {
  const s = makeS15State(['甲', '乙']);
  const first = quick.finalize(s, { reason: 'time_limit', elapsedMs: 900000, endedAt: 900000 });
  assert.deepEqual(first.result.winnerIds, ['p0', 'p1']);
  assert.equal(s.winner, null);
  assert.equal(first.events.some(e => e.text.includes('15分钟已到')), true);

  const second = quick.finalize(s, { reason: 'time_limit', elapsedMs: 900001, endedAt: 900001 });
  assert.deepEqual(second.result.winnerIds, ['p0', 'p1']);
  assert.equal(second.events.length, 0);
});

test('A09: S15 decision windows 12/10/8s and untimed self_rescue while QB keeps 45/20s', () => {
  const s15 = makeS15State();
  const qb = createGameState('QBT', ['甲', '乙'], 2, { ...V3_OPTS, profileId: 'quick_qb', gameMode: 'quick', quickRevision: 'quick-mode-v1', startedAt: 0 });

  for (const [phase, expS15, expQB] of [
    ['waiting_roll', 12, 45],
    ['buy', 10, 20],
    ['build_decide', 10, 20],
    ['buy_airport', 10, 20],
    ['auction_bid', 8, 20],
    ['self_rescue', null, null],
  ]) {
    s15.phase = phase;
    qb.phase = phase;
    assert.equal(decisionDescriptor(s15).seconds, expS15, `S15 ${phase}`);
    assert.equal(decisionDescriptor(qb).seconds, expQB, `QB ${phase}`);
  }

  // Self-rescue stays untimed past 26s
  let fakeNow = 0;
  const ac = createActionClock({ now: () => fakeNow, setTimeout: () => 1, clearTimeout: () => {} });
  s15.phase = 'self_rescue';
  ac.sync(s15, () => {}, true, 900000);
  fakeNow = 26000;
  assert.equal(ac.expired(), false);
  assert.equal(ac.remainingMilliseconds(), null);
});
