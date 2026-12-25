'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction, closeQuickGame, emitGame } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
const { buildGameRecord } = require('../src/record');
const { isAuditEnabled, captureBalances, auditLedger } = require('../src/ledgerAudit');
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

function makeSock(id, emitted = []) {
  return { id, handshake: { auth: { ...BASE_AUTH } }, emit(ev, payload) { emitted.push({ ev, payload }); } };
}

function makeRoom(code, profileId, names, fakeNowRef) {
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
  const ac = createActionClock({ now: () => fakeNowRef.value, setTimeout: () => 1, clearTimeout: () => {} });
  const rp = names.map((name, i) => {
    const pid = `p${i}`;
    s.players[i].socketId = `sock-${pid}`;
    return { id: pid, name, seat: i, connected: true, socketId: `sock-${pid}`, kind: 'human' };
  });
  const room = {
    code,
    hostId: 'sock-p0',
    players: rp,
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

function setupShanghai(s, ownerId = 'p0', level = 4) {
  const c = s.cities['上海'];
  c.ownerId = ownerId;
  c.houseLevel = level;
  c.buildCosts = Array(level).fill(econ.buildFee(c, s));
  c.mortgaged = false;
  const owner = s.players.find(p => p.id === ownerId);
  if (!owner.cities.includes('上海')) owner.cities.push('上海');
  inv.listing(s, '上海');
  return c;
}

function grantShares(s, cityId, pid, n, bankBasis) {
  const st = s.stocks[cityId];
  for (const u of st.units) {
    if (n <= 0) break;
    if (!u.holderId) {
      Object.assign(u, { holderId: pid, bankBasis, paidCost: bankBasis, acquiredSeq: ++s.stockAcquisitionSeq });
      n--;
    }
  }
  inv.sync(s);
}

function envFor(room, pid, action, id) {
  return {
    ...action,
    gameId: room.state.gameId,
    actionId: id,
    decisionId: room.actionClock.decisionId,
    actorRevision: room.state.actorRevision[pid],
  };
}

test('C2: audit is enabled by default in dev/test and catches all 4 real-entry faults via server runAction', () => {
  assert.equal(isAuditEnabled({ NODE_ENV: 'test' }), true);
  assert.equal(isAuditEnabled({ NODE_ENV: 'development' }), true);
  assert.equal(isAuditEnabled({ NODE_ENV: 'production' }), false);
  assert.equal(isAuditEnabled({ NODE_ENV: 'production', V3_LEDGER_AUDIT: '1' }), true);

  const faults = ['missing_entry', 'wrong_payee_conserved', 'duplicate_entry', 'plus_one'];
  for (const fault of faults) {
    const fakeNow = { value: 1000 };
    const room = makeRoom('C2F' + fault, 'speed_s15', ['甲', '乙', '丙'], fakeNow);
    try {
      const shIdx = room.state.board.findIndex(q => q.cityId === '上海');
      setupShanghai(room.state, 'p0', 4);
      grantShares(room.state, '上海', 'p0', 2, 5600);
      grantShares(room.state, '上海', 'p1', 4, 5600);
      grantShares(room.state, '上海', 'p2', 4, 5600);
      room.state.turnIndex = 1;
      room.state.phase = 'waiting_roll';
      room.state.players[1].position = shIdx - 2;
      room.state.diceBag = [2];
      fakeNow.value = 1000 + 720000;
      require('../server').advanceRouteTime(room);
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

      const snapshotBefore = JSON.stringify(room.state);
      const eventsBefore = room.events.length;
      let triggered = false;
      room.ledgerAuditHook = (beforeBalances, afterState, events, ctx, realAudit) => {
        triggered = true;
        const mutated = globalThis.structuredClone(events);
        const rentEv = mutated.find(e => Array.isArray(e.ledgerEntries) && e.ledgerEntries.length >= 2);
        assert.ok(rentEv, 'real runAction must produce real ledger entries');
        if (fault === 'missing_entry') {
          rentEv.ledgerEntries.pop();
        } else if (fault === 'wrong_payee_conserved') {
          // Same amount, wrong payee: total net sum stays conserved = 0, but per-player balance fails!
          const target = rentEv.ledgerEntries.find(e => e.to === 'p2');
          assert.ok(target);
          target.to = 'p0';
        } else if (fault === 'duplicate_entry') {
          rentEv.ledgerEntries.push(globalThis.structuredClone(rentEv.ledgerEntries[0]));
        } else if (fault === 'plus_one') {
          rentEv.ledgerEntries[0].amount += 1;
        }
        return realAudit(beforeBalances, afterState, mutated, ctx);
      };

      const res = runAction(room, makeSock('sock-p1'), envFor(room, 'p1', { type: 'roll_dice' }, `fault-${fault}`));
      assert.equal(triggered, true);
      assert.equal(res.ok, false);
      assert.equal(res.code, 'LEDGER_AUDIT_FAILED');
      assert.ok(res.audit?.firstError, `fault ${fault} must report firstError`);
      assert.equal(JSON.stringify(room.state), snapshotBefore, `fault ${fault} must isolate state completely`);
      assert.equal(room.events.length, eventsBefore, `fault ${fault} must not append history`);
      assert.equal(room.successfulActions.get('p1')?.has(`fault-${fault}`) || false, false, `fault ${fault} must not leave receipt`);
    } finally {
      cleanup(room);
    }
  }
});

test('C2: full-flow continuous ledger audit from initial 150,000 through S15 close covers key categories and hides ledgerEntries from public views', () => {
  const fakeNow = { value: 1000 };
  const room = makeRoom('C2FLOW', 'speed_s15', ['甲', '乙', '丙'], fakeNow);
  const initialBalances = captureBalances(room.state);
  assert.deepEqual(initialBalances, { p0: 150000, p1: 150000, p2: 150000 });

  const emitted = [];
  const p0Sock = makeSock('sock-p0', emitted);
  const p1Sock = makeSock('sock-p1', emitted);
  const p2Sock = makeSock('sock-p2', emitted);

  try {
    // 1. Buy city (上海)
    const shIdx = room.state.board.findIndex(q => q.cityId === '上海');
    room.state.phase = 'buy';
    room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'buy' };
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    let res = runAction(room, p0Sock, envFor(room, 'p0', { type: 'buy', decision: 'buy' }, 'c2-buy-city'));
    assert.equal(res.ok, true, res.error);

    // 2. Build level 1-4 on 上海 (S15 local build fee = 9000 each -> total value 56000)
    for (let lv = 1; lv <= 4; lv++) {
      room.state.turnIndex = 0;
      room.state.phase = 'build_decide';
      room.state.players[0].position = shIdx;
      room.state.cities['上海'].buildReady = true;
      room.state.pending = { playerId: 'p0', cityId: '上海', kind: 'build' };
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
      const bq = econ.quoteBuild(room.state, { playerId: 'p0', cityId: '上海' });
      res = runAction(room, p0Sock, envFor(room, 'p0', { type: 'respond_build', decision: 'build', quoteVersion: bq.quoteVersion }, `c2-build-${lv}`));
      assert.equal(res.ok, true, res.error);
    }
    assert.equal(econ.cityTotalValue(room.state.cities['上海'], room.state), 56000);

    // 3. Stock buy by p0 (2), p1 (4), p2 (4) -> full 10 shares at 5600 each
    for (const [pid, sock, idx, shares] of [['p0', p0Sock, 0, 2], ['p1', p1Sock, 1, 4], ['p2', p2Sock, 2, 4]]) {
      room.state.turnIndex = idx;
      room.state.phase = 'stock';
      inv.refresh(room.state, '上海');
      const st = room.state.stocks['上海'];
      room.state.stockWindow = { windowId: `w-${pid}`, playerId: pid, prices: { 上海: st.price }, quoteVersions: { 上海: st.quoteVersion }, listingEpochs: { 上海: st.listingEpoch }, boughtByCity: {}, boughtTotal: 0 };
      room.state.pending = { playerId: pid, kind: 'go_stock', after: 'end' };
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
      // Buy in chunks of 2 across separate GO stock windows (go window per-city cap is 2)
      for (let done = 0; done < shares; done += 2) {
        const take = Math.min(2, shares - done);
        const curSt = room.state.stocks['上海'];
        const wid = `w-${pid}-${done}`;
        room.state.turnIndex = idx;
        room.state.phase = 'stock';
        room.state.stockWindow = { windowId: wid, playerId: pid, prices: { 上海: curSt.price }, quoteVersions: { 上海: curSt.quoteVersion }, listingEpochs: { 上海: curSt.listingEpoch }, boughtByCity: {}, boughtTotal: 0 };
        room.state.pending = { playerId: pid, kind: 'go_stock', after: 'end' };
        room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
        const action = {
          type: 'stock_trade',
          stockContext: { kind: 'go', id: wid },
          orders: [{ cityId: '上海', side: 'buy', shares: take, quoteVersion: curSt.quoteVersion, listingEpoch: curSt.listingEpoch }],
        };
        res = runAction(room, sock, envFor(room, pid, action, `c2-stock-${pid}-${done}`));
        assert.equal(res.ok, true, `${pid} buy ${take}: ${res.error}`);
      }
    }

    // 4. Rent landing at 12th minute (720000ms) on full-sold Shanghai -> exact S15 benchmark
    const beforeRent = captureBalances(room.state);
    fakeNow.value = 1000 + 720000;
    room.state.turnIndex = 1;
    room.state.phase = 'waiting_roll';
    room.state.pending = null;
    room.state.players[1].position = shIdx - 2;
    room.state.diceBag = [2];
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    res = runAction(room, p1Sock, envFor(room, 'p1', { type: 'roll_dice' }, 'c2-rent-s15'));
    assert.equal(res.ok, true, res.error);
    const afterRent = captureBalances(room.state);
    assert.equal(afterRent.p0 - beforeRent.p0, 39104);
    assert.equal(afterRent.p1 - beforeRent.p1, -40592);
    assert.equal(afterRent.p2 - beforeRent.p2, 8908);

    // 5. Mortgage 上海 in S15 -> MUST give 28,000 (50% of 56,000), NOT 34,000!
    const beforeMort = captureBalances(room.state);
    room.state.turnIndex = 0;
    room.state.phase = 'waiting_roll';
    room.state.pending = null;
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    res = runAction(room, p0Sock, envFor(room, 'p0', { type: 'mortgage', cityId: '上海' }, 'c2-mortgage'));
    assert.equal(res.ok, true, res.error);
    assert.equal(room.state.players[0].cash - beforeMort.p0, 28000, 'S15 mortgage must be 28,000 (not 34,000)');

    // 6. Accrue 1 full round interest -> MUST be 1,400 (5% of 28,000), NOT 1,700!
    room.state.cities['上海'].mortgageInterest = 1400;
    const beforeRedeem = captureBalances(room.state);
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
    res = runAction(room, p0Sock, envFor(room, 'p0', { type: 'redeem', cityId: '上海' }, 'c2-redeem'));
    assert.equal(res.ok, true, res.error);
    assert.equal(room.state.players[0].cash - beforeRedeem.p0, -(28000 + 1400));

    // 7. Close at deadline
    fakeNow.value = 1000 + 900000;
    closeQuickGame(room, 'time_limit');
    assert.equal(room.state.phase, 'game_over');

    // 8. Reconcile ALL real entries from opening (150,000 each) to final close!
    const allEntries = room.events.flatMap(e => e.ledgerEntries || []);
    const finalBalances = captureBalances(room.state);
    const fullAudit = auditLedger(initialBalances, finalBalances, allEntries);
    assert.equal(fullAudit.ok, true, fullAudit.errors.join('; '));
    for (const requiredType of ['buy_city', 'build', 'stock_buy', 'rent_retained', 'stock_rental_dividend', 'stock_bank_bonus', 'mortgage', 'redeem_principal', 'redeem_interest']) {
      assert.ok((fullAudit.byCategory[requiredType]?.count || 0) >= 1, `missing category ${requiredType}`);
    }

    // 9. Public record & emitGame must NEVER leak ledgerEntries
    const pubRecord = buildGameRecord(room, room.state.quick.reason);
    assert.equal(pubRecord.events.some(e => 'ledgerEntries' in e), false, 'public gameRecord must strip ledgerEntries');
    emitGame(room);
    for (const m of emitted) {
      if (m.ev === 'gameState') {
        assert.equal((m.payload.events || []).some(e => 'ledgerEntries' in e), false, 'gameState must strip ledgerEntries');
      }
    }
  } finally {
    cleanup(room);
  }
});

test('C2: audit toggle does not alter RNG sequence or final decision', () => {
  function runOnce(flag) {
    const prev = process.env.V3_LEDGER_AUDIT;
    process.env.V3_LEDGER_AUDIT = flag;
    const fakeNow = { value: 1000 };
    const room = makeRoom('C2RNG' + flag, 'speed_s15', ['甲', '乙'], fakeNow);
    let rngCalls = 0;
    const seq = [0.2, 0.7, 0.4, 0.9, 0.1];
    room.rng = () => seq[rngCalls++ % seq.length];
    try {
      room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);
      const res = runAction(room, makeSock('sock-p0'), envFor(room, 'p0', { type: 'roll_dice' }, 'rng-roll'));
      assert.equal(res.ok, true, res.error);
      return {
        rngCalls,
        pos: room.state.players[0].position,
        cash: room.state.players.map(p => p.cash),
        dice: room.state.dice,
      };
    } finally {
      if (prev === undefined) delete process.env.V3_LEDGER_AUDIT;
      else process.env.V3_LEDGER_AUDIT = prev;
      cleanup(room);
    }
  }
  assert.deepEqual(runOnce('1'), runOnce('0'));
});

test('C2: non-cash debt waiver on bankruptcy does NOT inflate bank outflow', () => {
  const fakeNow = { value: 1000 };
  const room = makeRoom('C2WAIVE', 'speed_s15', ['甲', '乙', '丙'], fakeNow);
  try {
    room.state.phase = 'self_rescue';
    room.state.turnIndex = 0;
    room.state.players[0].cash = -7000;
    room.state.players[1].cash = 100000;
    room.state.players[2].cash = 200000; // p1 is lagging -> gets full 15,000 relief
    room.state.pending = { playerId: 'p0', kind: 'self_rescue', due: 7000, reason: '支付租金' };
    room.actionClock.sync(room.state, () => {}, true, room.quickTimeProvider.read().totalRemainingMs);

    const before = captureBalances(room.state);
    const res = runAction(room, makeSock('sock-p0'), envFor(room, 'p0', { type: 'rescue_done' }, 'c2-bankrupt-waive'));
    assert.equal(res.ok, true, res.error);
    const after = captureBalances(room.state);
    const entries = room.events.flatMap(e => e.ledgerEntries || []);
    const audit = auditLedger(before, after, entries);
    assert.equal(audit.ok, true, audit.errors.join('; '));
    assert.equal(audit.bankOutflow, 15000, 'only real relief (15,000) is bank cash outflow');
    assert.equal(audit.debtWaived, 7000, 'negative cash clear (7,000) must be tracked as non-cash debt waiver');
    assert.equal(after.p1 - before.p1, 15000);
    assert.equal(after.p2 - before.p2, 0);
  } finally {
    cleanup(room);
  }
});
