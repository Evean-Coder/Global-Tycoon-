'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameState } = require('../src/state');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');
const rs = require('../src/rulesSnapshot');
const { previewOwnerCashflow } = require('../src/competitionPreview');

const V3_OPTS = {
  routeRevision: 'opportunity-routes-v1',
  worldRevision: 'world-news-v2',
  stockInvestmentRevision: 'stock-investment-v2',
  activeManagementRevision: 'active-management-v4',
  managementEconomyRevision: 'management-economy-v1',
  turnExperienceRevision: 'turn-experience-v1',
};

function makeS15State() {
  return createGameState('QM01', ['甲', '乙', '丙'], 2, {
    ...V3_OPTS,
    profileId: 'speed_s15',
    gameMode: 'quick',
    quickRevision: 'quick-mode-v1',
    startedAt: 1000,
  });
}

test('Q-A07: competition preview computes true dual-branch increment and keeps surcharge based on base rent', () => {
  const s = makeS15State();
  const c = s.cities['上海'];
  c.ownerId = 'p0';
  c.houseLevel = 4;
  c.buildCosts = Array(4).fill(econ.buildFee(c, s));
  c.mortgaged = false;
  s.players[0].cities = ['上海'];
  inv.listing(s, '上海');

  // Verify at both stage 0 (100%, 33,000) and final stage (150%, 49,500)
  const p0 = previewOwnerCashflow(s, 'p0', '上海', 0);
  const p12 = previewOwnerCashflow(s, 'p0', '上海', 720000);

  assert.equal(p0.baseRent, 33000);
  assert.equal(p12.baseRent, 33000, 'competition surcharge base rent must NOT scale with S15 stage multiplier');
  assert.equal(p0.surcharge, 3000);
  assert.equal(p12.surcharge, 3000);
  assert.equal(p0.increments[0].retained, 3000, 'with no shares sold, competition increment equals surcharge 3,000');
  assert.equal(p12.increments[0].retained, 3000, 'stage jump 33,000->49,500 must NOT inflate competition increment');
  assert.equal(p0.increments[0].total, 3000);
  assert.equal(p12.increments[0].total, 3000);
});

test('Q-A12: legacy state without rulesSnapshot resolves as legacy and unknown/tampered snapshots reject', () => {
  const legacyNormal = createGameState('LEG1', ['甲', '乙'], 2, { ...V3_OPTS, gameMode: 'normal' });
  const legacyQuick = createGameState('LEG2', ['甲', '乙'], 2, { ...V3_OPTS, gameMode: 'quick', quickRevision: 'quick-mode-v1', startedAt: 1000 });
  assert.equal(legacyNormal.rulesSnapshot, undefined);
  assert.equal(legacyQuick.rulesSnapshot, undefined);
  assert.equal(rs.resolveRules(legacyNormal).kind, 'legacy');
  assert.equal(rs.resolveRules(legacyQuick).kind, 'legacy');

  // Unknown schemaVersion must throw
  const badVer = makeS15State();
  const badVerSnap = JSON.parse(JSON.stringify(badVer));
  badVerSnap.rulesSnapshot.schemaVersion = 999;
  const rawBadVer = JSON.stringify(badVerSnap);
  assert.throws(() => rs.resolveRules(badVerSnap), /UNKNOWN_SCHEMA_VERSION/);
  assert.equal(JSON.stringify(badVerSnap), rawBadVer, 'rejected snapshot must remain unchanged');

  // Tampered digest must throw
  const tampered = makeS15State();
  tampered.rulesSnapshot.stock.bankPct = 99;
  assert.throws(() => rs.resolveRules(tampered), /UNKNOWN_SCHEMA_VERSION/);

  // Flag toggle only affects new-room availability, not existing state snapshot
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '0', V3_SPEED_S15_ROOMS: 'QM01' }, 'QM01'), false);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: '' }, 'QM01'), false);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'OTHER' }, 'QM01'), false);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'QM01' }, 'QM01'), true);
  const existing = makeS15State();
  assert.equal(rs.getV3Rules(existing).profileId, 'speed_s15');
});
