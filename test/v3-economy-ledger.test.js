'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameState } = require('../src/state');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');
const offers = require('../src/stockOffers');
const assets = require('../src/assets');
const { auditLedger } = require('../src/ledgerAudit');

const V3_OPTS = {
  routeRevision: 'opportunity-routes-v1',
  worldRevision: 'world-news-v2',
  stockInvestmentRevision: 'stock-investment-v2',
  activeManagementRevision: 'active-management-v4',
  managementEconomyRevision: 'management-economy-v1',
  turnExperienceRevision: 'turn-experience-v1',
};

function makeState(profileId, names = ['甲', '乙', '丙']) {
  const isQuick = profileId !== 'classic_g';
  return createGameState('TEST1', names, 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 1000 } : {}),
  });
}

function setupShanghai(s, level = 4) {
  const c = s.cities['上海'];
  assert.ok(c, '上海 should exist on board');
  c.ownerId = 'p0';
  c.houseLevel = level;
  c.buildCosts = Array(level).fill(econ.buildFee(c, s));
  c.mortgaged = false;
  s.players[0].cities = ['上海'];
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

test('A03: G round tiers 40/41, 80/81, 120/121 and QB fixed 10% on full Shanghai', () => {
  const cases = [
    [1, 660, 990],
    [40, 660, 990],
    [41, 660, 825],
    [80, 660, 825],
    [81, 660, 495],
    [120, 660, 495],
    [121, 660, 330],
    [122, 660, 330],
  ];
  for (const [roundIdx, expRental, expBank] of cases) {
    const s = makeState('classic_g');
    s.roundFlow.index = roundIdx;
    setupShanghai(s, 4);
    assert.equal(econ.cityTotalValue(s.cities['上海'], s), 68000);
    assert.equal(econ.mortgageValue(s.cities['上海'], s), 34000);
    assert.equal(inv.quoteBuy(s, '上海'), 8160);
    const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海' });
    assert.equal(q.income, 33000);
    assert.equal(q.stockDividendFacts.rentalPerShare, expRental, `round ${roundIdx} rentalPerShare`);
    assert.equal(q.stockDividendFacts.bankPerShare, expBank, `round ${roundIdx} bankPerShare`);
  }

  // QB stays fixed at 10% regardless of round index
  const qb = makeState('quick_qb');
  qb.roundFlow.index = 122;
  setupShanghai(qb, 4);
  grantShares(qb, '上海', 'p0', 2, 8160);
  grantShares(qb, '上海', 'p1', 4, 8160);
  const q = econ.quoteRent(qb, { playerId: 'p1', cityId: '上海' });
  assert.equal(q.stockDividendFacts.rentalPerShare, 660);
  assert.equal(q.stockDividendFacts.bankPerShare, 330);
  assert.equal(q.cashDeltas.p0, 31020);
  assert.equal(q.cashDeltas.p1, -29040);
});

test('A04: S15 final stage full-sold Shanghai conserves every yuan and leaves 5 yuan remainder unissued', () => {
  const s = makeState('speed_s15');
  setupShanghai(s, 4);
  assert.equal(econ.cityTotalValue(s.cities['上海'], s), 56000);
  assert.equal(econ.mortgageValue(s.cities['上海'], s), 28000);
  assert.equal(inv.quoteBuy(s, '上海'), 5600);

  grantShares(s, '上海', 'p0', 2, 5600);
  grantShares(s, '上海', 'p1', 4, 5600);
  grantShares(s, '上海', 'p2', 4, 5600);

  const before = { p0: s.players[0].cash, p1: s.players[1].cash, p2: s.players[2].cash };
  const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海', elapsedMs: 720000 });
  assert.equal(q.income, 49500);
  assert.equal(q.stockDividendFacts.rentalPerShare, 1485);
  assert.equal(q.stockDividendFacts.bankPerShare, 742);
  assert.equal(q.cashDeltas.p0, 39104);
  assert.equal(q.cashDeltas.p1, -40592);
  assert.equal(q.cashDeltas.p2, 8908);

  const events = [];
  econ.applySettlement(s, q, events);
  const after = { p0: s.players[0].cash, p1: s.players[1].cash, p2: s.players[2].cash };

  const entries = [
    { eventId: 'e1', from: 'p1', to: 'p0', amount: 34650 }, // owner retained
    { eventId: 'e2', from: 'p1', to: 'p0', amount: 2 * 1485 },
    { eventId: 'e3', from: 'p1', to: 'p1', amount: 4 * 1485 },
    { eventId: 'e4', from: 'p1', to: 'p2', amount: 4 * 1485 },
    { eventId: 'e5', from: 'bank', to: 'p0', amount: 2 * 742 },
    { eventId: 'e6', from: 'bank', to: 'p1', amount: 4 * 742 },
    { eventId: 'e7', from: 'bank', to: 'p2', amount: 4 * 742 },
  ];
  const audit = auditLedger(before, after, entries);
  assert.equal(audit.ok, true, audit.errors.join('; '));
  assert.equal(audit.bankOutflow, 7420);

  // Tamper checks: missing entry, wrong payee, duplicate, +1 yuan must all fail
  assert.equal(auditLedger(before, after, entries.slice(0, -1)).ok, false);
  const wrongPayee = entries.map((e, i) => (i === 6 ? { ...e, to: 'p0' } : e));
  assert.equal(auditLedger(before, after, wrongPayee).ok, false);
  assert.equal(auditLedger(before, after, [...entries, entries[0]]).ok, false);
  const plusOne = entries.map((e, i) => (i === 6 ? { ...e, amount: e.amount + 1 } : e));
  assert.equal(auditLedger(before, after, plusOne).ok, false);
});

test('A05: exit valuation matches 7,344 (G/QB) and 5,320 (S15) and respects per-share cost cap', () => {
  const g = makeState('classic_g');
  setupShanghai(g, 4);
  grantShares(g, '上海', 'p1', 1, 8160);
  assert.equal(inv.exit(g, 'p1', '上海', 1, 'ordinary'), 7344);
  assert.equal(inv.exit(g, 'p1', '上海', 1, 'clear'), 4080);

  const s15 = makeState('speed_s15');
  setupShanghai(s15, 4);
  grantShares(s15, '上海', 'p1', 1, 5600);
  assert.equal(inv.exit(s15, 'p1', '上海', 1, 'ordinary'), 5320);
  assert.equal(inv.exit(s15, 'p1', '上海', 1, 'clear'), 2800);
  assert.equal(assets.assetSummary(s15, 'p1').stockValue, 5320);

  // Verify stockOffers uses 95% for S15
  s15.phase = 'waiting_roll';
  s15.turnIndex = 1;
  s15.players[1].jailed = false;
  s15.players[1].frozen = false;
  const offerEvents = [];
  offers.apply(s15, 'p1', {
    type: 'stock_offer_create',
    targetId: 'p2',
    side: 'sell',
    cityId: '上海',
    shares: 1,
    cash: 5600,
    quoteVersion: s15.stocks['上海'].quoteVersion,
    listingEpoch: s15.stocks['上海'].listingEpoch,
    stockContext: inv.context(s15, 'p1'),
  }, { now: 1000, decisionDeadline: 10000 }, offerEvents);
  const ov = offers.view(s15, 'p1');
  assert.equal(ov[0].recipientExit, 5320);

  // Per-share basis 0, 101, 101 -> floor each unit independently
  const sCap = makeState('speed_s15');
  setupShanghai(sCap, 4);
  const st = sCap.stocks['上海'];
  st.units[0] = { unitId: 0, holderId: 'p1', bankBasis: 0, paidCost: 0, acquiredSeq: 1 };
  st.units[1] = { unitId: 1, holderId: 'p1', bankBasis: 101, paidCost: 101, acquiredSeq: 2 };
  st.units[2] = { unitId: 2, holderId: 'p1', bankBasis: 101, paidCost: 101, acquiredSeq: 3 };
  inv.sync(sCap);
  assert.equal(inv.exit(sCap, 'p1', '上海', 3, 'ordinary'), 190); // 0 + 95 + 95
  assert.equal(inv.exit(sCap, 'p1', '上海', 3, 'clear'), 100); // 0 + 50 + 50
});

test('A06: S15 local build 9,000, remote 11,250/13,500/15,750/18,000, cooldown 1 lap', () => {
  const s = makeState('speed_s15');
  const c = s.cities['上海'];
  c.ownerId = 'p0';
  c.houseLevel = 0;
  c.buildCosts = [];
  s.players[0].cities = ['上海'];
  s.players[0].position = s.board.find(q => q.cityId === '上海').id;
  s.players[0].opportunities.lapEpoch = 1;
  s.phase = 'waiting_roll';
  s.turnIndex = 0;

  assert.equal(econ.buildFee(c, s), 9000);
  assert.equal(econ.quoteBuild(s, { playerId: 'p0', cityId: '上海', mode: 'normal' }).finalAmount, 9000);

  const expectedRemote = [11250, 13500, 15750, 18000];
  for (let lvl = 0; lvl < 4; lvl++) {
    c.houseLevel = lvl;
    const q = econ.quoteBuild(s, { playerId: 'p0', cityId: '上海', mode: 'active' });
    assert.equal(q.ok, true, q.reason);
    assert.equal(q.finalAmount, expectedRemote[lvl], `level ${lvl} -> ${lvl + 1}`);
  }

  // Cooldown 1 lap
  s.players[0].activeManagement.lastRemoteBuildLap = 1;
  s.players[0].opportunities.lapEpoch = 1;
  assert.equal(econ.quoteBuild(s, { playerId: 'p0', cityId: '上海', mode: 'active' }).ok, false);
  s.players[0].opportunities.lapEpoch = 2;
  assert.equal(econ.quoteBuild(s, { playerId: 'p0', cityId: '上海', mode: 'active' }).ok, true);
});
