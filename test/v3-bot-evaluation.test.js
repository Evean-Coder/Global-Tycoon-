'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameState } = require('../src/state');
const { snapshot } = require('../src/gameView');
const botEval = require('../src/botEvaluation');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');

const V3_OPTS = {
  routeRevision: 'opportunity-routes-v1',
  worldRevision: 'world-news-v2',
  stockInvestmentRevision: 'stock-investment-v2',
  activeManagementRevision: 'active-management-v4',
  managementEconomyRevision: 'management-economy-v1',
  turnExperienceRevision: 'turn-experience-v1',
};

function makeState(profileId) {
  const isQuick = profileId !== 'classic_g';
  const s = createGameState('BOTT', ['甲', '乙'], 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 0 } : {}),
  });
  const c = s.cities['上海'];
  c.ownerId = 'p0';
  c.houseLevel = 4;
  c.buildCosts = Array(4).fill(econ.buildFee(c, s));
  s.players[0].cities = ['上海'];
  inv.listing(s, '上海');
  return s;
}

test('A10: S15 worldRent follows stage multiplier and ignores region news', () => {
  const s = makeState('speed_s15');
  s.world.active = { id: 1, type: 'boom', region: s.cities['上海'].continent, name: '繁荣', remaining: 3 };
  s.quick.elapsedMs = 720000;
  const view = snapshot(s, 'p1', { gameId: s.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 12 });
  view.quickTime = { mode: 'quick', elapsedMs: 720000, totalRemainingMs: 180000, closed: false };

  assert.equal(botEval.worldRent(view.cities['上海'], view, 0, 4), 49500);

  // S15 stock exit loss in AI valuation is 5% (95% exit), not hardcoded 10%
  const ctx = botEval.context(view);
  const res = botEval.evaluate(ctx, { kind: 'stock', cityId: '上海', shares: 1, cashCost: 5600, quote: { fee: 0 } });
  assert.equal(res.assetDelta, -280); // 5600 * 5%
});

test('A10: G stock valuation reacts to round tier 40 vs 41 and 121', () => {
  const s1 = makeState('classic_g');
  s1.roundFlow.index = 1;
  const v1 = snapshot(s1, 'p1', { gameId: s1.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 90 });
  const r1 = botEval.evaluate(botEval.context(v1), { kind: 'stock', cityId: '上海', shares: 1, cashCost: 8160, quote: { fee: 0 } });

  const s2 = makeState('classic_g');
  s2.roundFlow.index = 121;
  const v2 = snapshot(s2, 'p1', { gameId: s2.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 90 });
  const r2 = botEval.evaluate(botEval.context(v2), { kind: 'stock', cityId: '上海', shares: 1, cashCost: 8160, quote: { fee: 0 } });

  assert.equal(r1.assetDelta, -816); // 8160 * 10%
  assert.equal(r2.assetDelta, -816);
  assert.ok(r1.expectedIncome > r2.expectedIncome, 'Round 1 (30% tier) should yield higher expected dividend than Round 121 (10% tier)');
});
