'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameState } = require('../src/state');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');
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
  return createGameState('R03T', names, 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 1000 } : {}),
  });
}

function setupShanghai(s, level = 4) {
  const c = s.cities['上海'];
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

test('R03: real applySettlement generates structured ledger entries that pass auditLedger and catch all 4 tampers', () => {
  const s = makeState('speed_s15');
  setupShanghai(s, 4);
  grantShares(s, '上海', 'p0', 2, 5600);
  grantShares(s, '上海', 'p1', 4, 5600);
  grantShares(s, '上海', 'p2', 4, 5600);

  const before = Object.fromEntries(s.players.map(p => [p.id, p.cash]));
  const events = [];
  const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海', elapsedMs: 720000 });
  econ.applySettlement(s, q, events);
  const after = Object.fromEntries(s.players.map(p => [p.id, p.cash]));

  const entries = events.flatMap(e => e.ledgerEntries || []);
  assert.ok(entries.length >= 6, 'production settlement must emit real structured ledger entries');
  for (const e of entries) {
    assert.equal(e.gameId, s.gameId);
    assert.ok(e.eventId);
    assert.ok(Number.isSafeInteger(e.settlementSeq));
    assert.ok(Number.isSafeInteger(e.subSeq));
    assert.ok(e.type);
    assert.ok(e.from);
    assert.ok(e.to);
    assert.ok(Number.isSafeInteger(e.amount) && e.amount >= 0);
  }

  const audit = auditLedger(before, after, entries);
  assert.equal(audit.ok, true, audit.errors.join('; '));
  assert.equal(after.p0 - before.p0, 39104);
  assert.equal(after.p1 - before.p1, -40592);
  assert.equal(after.p2 - before.p2, 8908);
  assert.equal(audit.bankOutflow, 7420);

  // 1. Missing entry
  const missing = auditLedger(before, after, entries.slice(0, -1));
  assert.equal(missing.ok, false);
  // 2. Wrong payee
  const wrongPayee = auditLedger(before, after, entries.map((e, i) => (i === entries.length - 1 ? { ...e, to: 'p0' } : e)));
  assert.equal(wrongPayee.ok, false);
  // 3. Duplicate entry
  const dup = auditLedger(before, after, [...entries, entries[0]]);
  assert.equal(dup.ok, false);
  // 4. +1 yuan error
  const plusOne = auditLedger(before, after, entries.map((e, i) => (i === 0 ? { ...e, amount: e.amount + 1 } : e)));
  assert.equal(plusOne.ok, false);
});

test('R03: QB partial-sold Shanghai emits exact bank outflow 1,980 and no unissued bonus', () => {
  const s = makeState('quick_qb');
  setupShanghai(s, 4);
  grantShares(s, '上海', 'p0', 2, 8160);
  grantShares(s, '上海', 'p1', 4, 8160);
  const before = Object.fromEntries(s.players.map(p => [p.id, p.cash]));
  const events = [];
  const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海' });
  econ.applySettlement(s, q, events);
  const after = Object.fromEntries(s.players.map(p => [p.id, p.cash]));
  const entries = events.flatMap(e => e.ledgerEntries || []);
  const audit = auditLedger(before, after, entries);
  assert.equal(audit.ok, true, audit.errors.join('; '));
  assert.equal(after.p0 - before.p0, 31020);
  assert.equal(after.p1 - before.p1, -29040);
  assert.equal(after.p2 - before.p2, 0);
  assert.equal(audit.bankOutflow, 1980);
});

test('R03: mortgaged Shanghai landing emits zero cash flow entries and passes audit', () => {
  const s = makeState('speed_s15');
  const c = setupShanghai(s, 4);
  c.mortgaged = true;
  const before = Object.fromEntries(s.players.map(p => [p.id, p.cash]));
  const events = [];
  const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海', elapsedMs: 720000 });
  econ.applySettlement(s, q, events);
  const after = Object.fromEntries(s.players.map(p => [p.id, p.cash]));
  const entries = events.flatMap(e => e.ledgerEntries || []);
  const audit = auditLedger(before, after, entries);
  assert.equal(audit.ok, true, audit.errors.join('; '));
  assert.equal(after.p0 - before.p0, 0);
  assert.equal(after.p1 - before.p1, 0);
  assert.equal(after.p2 - before.p2, 0);
  assert.equal(audit.bankOutflow, 0);
  assert.equal(audit.bankInflow, 0);
});
