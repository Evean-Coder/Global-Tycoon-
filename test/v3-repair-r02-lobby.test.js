'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const rs = require('../src/rulesSnapshot');

test('R02: speed_s15 allowlist matrix denies when disabled, empty, or unmatched', () => {
  // 1. Disabled
  assert.equal(rs.isProfileEnabled('speed_s15', {}, 'LAB1'), false);
  // 2. Enabled, empty allowlist -> MUST DENY
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1' }, 'LAB1'), false);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: '   ,  ' }, 'LAB1'), false);
  // 3. Enabled, non-matching room
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'LAB1, LAB2' }, 'PUBLIC'), false);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'LAB1, LAB2' }, null), false);
  // 4. Enabled, matching room -> ALLOW
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'LAB1, LAB2' }, 'LAB1'), true);
  assert.equal(rs.isProfileEnabled('speed_s15', { V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'LAB1, LAB2' }, 'LAB2'), true);

  // availableProfiles reflects room authorization
  const env = { V3_CLASSIC_G_ENABLED: '1', V3_QUICK_QB_ENABLED: '1', V3_SPEED_S15_ENABLED: '1', V3_SPEED_S15_ROOMS: 'LAB1' };
  assert.deepEqual(rs.availableProfiles(env, 'PUBLIC').map(p => p.profileId), ['classic_g', 'quick_qb']);
  assert.deepEqual(rs.availableProfiles(env, 'LAB1').map(p => p.profileId), ['classic_g', 'quick_qb', 'speed_s15']);
});
