'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rs = require('../src/rulesSnapshot');

test('rulesSnapshot creates immutable valid snapshots for G, QB, S15', () => {
  const g = rs.createRules('classic_g');
  const qb = rs.createRules('quick_qb');
  const s15 = rs.createRules('speed_s15');

  assert.equal(g.gameMode, 'normal');
  assert.equal(g.durationMs, null);
  assert.deepEqual(g.bankTiers, [[1, 30], [41, 25], [81, 15], [121, 10]]);
  assert.equal(g.stock.bankPct, null);
  assert.equal(g.stock.basePct, 12);
  assert.equal(g.stock.exitPct, 90);
  assert.equal(g.building.standardPct, 60);

  assert.equal(qb.gameMode, 'quick');
  assert.equal(qb.durationMs, 1800000);
  assert.equal(qb.stock.bankPct, 10);
  assert.equal(qb.bankTiers, null);
  assert.equal(qb.decisionMs.waiting_roll, 45000);

  assert.equal(s15.gameMode, 'quick');
  assert.equal(s15.durationMs, 900000);
  assert.equal(s15.stock.basePct, 10);
  assert.equal(s15.stock.rentalPct, 30);
  assert.equal(s15.stock.bankPct, 15);
  assert.equal(s15.stock.exitPct, 95);
  assert.equal(s15.stock.windowRounds, 2);
  assert.equal(s15.building.standardPct, 45);
  assert.deepEqual(s15.building.remotePct, [125, 150, 175, 200]);
  assert.equal(s15.building.floorPct, 125);
  assert.equal(s15.building.cooldownLaps, 1);
  assert.deepEqual(s15.rentStages, [[0, 100], [180000, 110], [480000, 130], [720000, 150]]);
  assert.equal(s15.decisionMs.waiting_roll, 12000);
  assert.equal(s15.decisionMs.buy, 10000);
  assert.equal(s15.decisionMs.build_decide, 10000);
  assert.equal(s15.decisionMs.buy_airport, 10000);
  assert.equal(s15.decisionMs.auction_bid, 8000);
  assert.equal(s15.decisionMs.self_rescue, null);

  assert.equal(typeof g.digest, 'string');
  assert.notEqual(g.digest, qb.digest);
  assert.notEqual(qb.digest, s15.digest);

  // Unknown profile throws
  assert.throws(() => rs.createRules('unknown_mode'), /PROFILE_UNAVAILABLE/);
});

test('resolveRules protects legacy states and rejects tampered snapshots', () => {
  assert.equal(rs.resolveRules({}).kind, 'legacy');
  const g = rs.createRules('classic_g');
  assert.equal(rs.resolveRules({ rulesSnapshot: g }).kind, 'v3');

  const tampered = JSON.parse(JSON.stringify(g));
  tampered.stock.exitPct = 99;
  assert.throws(() => rs.resolveRules({ rulesSnapshot: tampered }), /UNKNOWN_SCHEMA_VERSION/);

  const unknownSchema = JSON.parse(JSON.stringify(g));
  unknownSchema.schemaVersion = 99;
  assert.throws(() => rs.resolveRules({ rulesSnapshot: unknownSchema }), /UNKNOWN_SCHEMA_VERSION/);
});

test('phaseAt evaluates G round tiers, QB fixed rate, and S15 millisecond stages', () => {
  const g = rs.createRules('classic_g');
  assert.equal(rs.phaseAt(g, 1).bankPct, 30);
  assert.equal(rs.phaseAt(g, 39).warnSoon, false);
  assert.equal(rs.phaseAt(g, 40).bankPct, 30);
  assert.equal(rs.phaseAt(g, 40).warnSoon, true);
  assert.equal(rs.phaseAt(g, 41).bankPct, 25);
  assert.equal(rs.phaseAt(g, 80).bankPct, 25);
  assert.equal(rs.phaseAt(g, 81).bankPct, 15);
  assert.equal(rs.phaseAt(g, 120).bankPct, 15);
  assert.equal(rs.phaseAt(g, 121).bankPct, 10);
  assert.equal(rs.phaseAt(g, 200).bankPct, 10);

  const qb = rs.createRules('quick_qb');
  assert.equal(rs.phaseAt(qb, 1, 0).bankPct, 10);
  assert.equal(rs.phaseAt(qb, 150, 1799999).bankPct, 10);
  assert.equal(rs.phaseAt(qb, 150, 1799999).closed, false);
  assert.equal(rs.phaseAt(qb, 150, 1800000).closed, true);

  const s15 = rs.createRules('speed_s15');
  assert.equal(rs.phaseAt(s15, 1, 0).rentMultiplierPct, 100);
  assert.equal(rs.phaseAt(s15, 1, 179999).rentMultiplierPct, 100);
  assert.equal(rs.phaseAt(s15, 1, 180000).rentMultiplierPct, 110);
  assert.equal(rs.phaseAt(s15, 1, 479999).rentMultiplierPct, 110);
  assert.equal(rs.phaseAt(s15, 1, 480000).rentMultiplierPct, 130);
  assert.equal(rs.phaseAt(s15, 1, 719999).rentMultiplierPct, 130);
  assert.equal(rs.phaseAt(s15, 1, 720000).rentMultiplierPct, 150);
  assert.equal(rs.phaseAt(s15, 1, 839999).lastMinute, false);
  assert.equal(rs.phaseAt(s15, 1, 840000).lastMinute, true);
  assert.equal(rs.phaseAt(s15, 1, 899999).closed, false);
  assert.equal(rs.phaseAt(s15, 1, 900000).closed, true);
});

test('quickNodesFor includes all S15 opportunity, route, rent, cutoff, warning, and deadline nodes', () => {
  const s15 = rs.createRules('speed_s15');
  assert.deepEqual(rs.quickNodesFor(s15), [180000, 360000, 480000, 540000, 720000, 780000, 840000, 900000]);
  const qb = rs.createRules('quick_qb');
  assert.deepEqual(rs.quickNodesFor(qb), [300000, 600000, 900000, 1320000, 1500000, 1680000, 1800000]);
});

test('feature flags default to OFF and respect room allowlist for S15', () => {
  assert.deepEqual(rs.availableProfiles({}), []);
  assert.equal(rs.isProfileEnabled('classic_g', {}), false);
  assert.equal(rs.isProfileEnabled('quick_qb', {}), false);
  assert.equal(rs.isProfileEnabled('speed_s15', {}), false);

  const env = {
    V3_CLASSIC_G_ENABLED: '1',
    V3_QUICK_QB_ENABLED: 'true',
    V3_SPEED_S15_ENABLED: '1',
    V3_SPEED_S15_ROOMS: 'LAB1, LAB2',
  };
  assert.equal(rs.isProfileEnabled('classic_g', env), true);
  assert.equal(rs.isProfileEnabled('quick_qb', env), true);
  assert.equal(rs.isProfileEnabled('speed_s15', env, 'LAB1'), true);
  assert.equal(rs.isProfileEnabled('speed_s15', env, 'PUBLIC'), false);
});
