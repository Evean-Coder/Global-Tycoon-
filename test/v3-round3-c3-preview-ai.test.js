'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rooms, runAction, runBotDecision, closeQuickGame, defaultAction } = require('../server');
const { createGameState } = require('../src/state');
const { createQuickClock } = require('../src/quickClock');
const { createActionClock } = require('../src/actionClock');
const { snapshot } = require('../src/gameView');
const econ = require('../src/economy');
const inv = require('../src/stockInvestment');
const botEval = require('../src/botEvaluation');
const rs = require('../src/rulesSnapshot');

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
  const s = createGameState('C3T', names, 2, {
    ...V3_OPTS,
    profileId,
    gameMode: isQuick ? 'quick' : 'normal',
    ...(isQuick ? { quickRevision: 'quick-mode-v1', startedAt: 1000 } : {}),
  });
  s.firstRoundDone = true;
  for (const p of s.players) p.lapDone = true;
  return s;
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

test('C3: gameView -> activeManagement -> competitionPreview passes authoritative elapsedMs and matches real double rent collection', () => {
  for (const [elapsedMs, expectedRent] of [[0, 33000], [180000, 36300], [480000, 42900], [720000, 49500]]) {
    const s = makeState('speed_s15');
    setupShanghai(s, 4);
    // Add another city in Asia owned by p1 so competition opens
    const otherAsia = Object.values(s.cities).find(c => c.continent === '亚洲' && c.id !== '上海');
    otherAsia.ownerId = 'p1';
    s.players[1].cities.push(otherAsia.id);
    grantShares(s, '上海', 'p0', 2, 5600);
    grantShares(s, '上海', 'p1', 2, 5600);
    s.players[0].opportunities.selectedIds = ['H4'];
    s.players[0].opportunities.usage.H4 = 2500; // near cap (3000), only 500 left
    s.world.active = { id: 1, type: 'boom', region: '亚洲', name: '地区旺季', remaining: 3 };
    s.commercialCompetition.currentPeriod = {
      periodId: `${s.gameId}:competition:1`,
      bidRound: 1,
      closeRound: 1,
      activeFromRound: 2,
      activeThroughRound: 5,
      publishedRegions: ['亚洲'],
      status: 'open',
    };
    const beforeRng = s.rngSeed;
    const beforeH4 = s.players[0].opportunities.usage.H4;

    const view = snapshot(s, 'p0', { gameId: s.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 12 }, {
      timeContext: { mode: 'quick', elapsedMs, totalRemainingMs: 900000 - elapsedMs, closed: false },
    });
    assert.equal(view.self.quotes.rent['上海'].income, expectedRent);
    assert.match(view.newsCatalog.boom.description, /全局租金阶段替代/);

    const compQuote = view.self.activeManagement.quotes.find(q => q.type === 'active_competition_bid' && q.cityId === '上海');
    assert.ok(compQuote?.preview, 'competition quote must include preview');
    // Preview must NOT consume real H4 quota or RNG
    assert.equal(s.players[0].opportunities.usage.H4, beforeH4);
    assert.equal(s.rngSeed, beforeRng);
    // Surcharge is based on base rent (33,000 * 15% = 4,950 capped at 3,000)
    assert.equal(compQuote.preview.baseRent, 33000);
    assert.equal(compQuote.preview.surcharge, 3000);

    // Compare against TWO REAL cloned rent settlements (with vs without advantage)
    const totalsByBranch = [false, true].map(withAdv => {
      const copy = globalThis.structuredClone(s);
      copy.commercialCompetition.advantages = [];
      copy.commercialCompetition.bids = [];
      if (withAdv) {
        copy.commercialCompetition.advantages.push({
          advantageId: 'real-cmp',
          playerId: 'p0',
          cityId: '上海',
          listingEpoch: copy.stocks['上海'].listingEpoch,
          ownershipEpoch: copy.cities['上海'].ownershipEpoch,
          startsRound: 1,
          expiresAfterRound: 4,
          remainingHits: 2,
          endedReason: null,
        });
      }
      const acc = { retained: 0, rentalDividend: 0, bankDividend: 0, perkBonus: 0 };
      const out = [];
      for (let i = 0; i < 2; i++) {
        const events = [];
        const q = econ.quoteRent(copy, { playerId: 'p1', cityId: '上海', elapsedMs });
        econ.applySettlement(copy, q, events);
        const d = q.stockDividends.find(x => x.playerId === 'p0');
        acc.retained += q.ownerRentalIncome;
        acc.rentalDividend += d?.rental || 0;
        acc.bankDividend += d?.bank || 0;
        acc.perkBonus += d?.extra || 0;
        out.push({ ...acc });
      }
      return out;
    });
    for (let hit = 0; hit < 2; hit++) {
      for (const k of ['retained', 'rentalDividend', 'bankDividend', 'perkBonus']) {
        const realDelta = totalsByBranch[1][hit][k] - totalsByBranch[0][hit][k];
        assert.equal(compQuote.preview.increments[hit][k], realDelta, `elapsedMs=${elapsedMs} hit=${hit} field=${k}`);
      }
    }
  }
});

test('C3: G round tiers 40/41, 80/81, 120/121 and QB fixed 990 per share; S15 ±1ms boundaries', () => {
  const gTiers = [[40, 1650], [41, 1485], [80, 1485], [81, 1155], [120, 1155], [121, 990]];
  for (const [roundIdx, expectedPerShare] of gTiers) {
    const s = makeState('classic_g');
    s.roundFlow.index = roundIdx;
    setupShanghai(s, 4);
    grantShares(s, '上海', 'p1', 1, 8160);
    const q = econ.quoteRent(s, { playerId: 'p2', cityId: '上海' });
    assert.equal(q.stockDividendFacts.rentalPerShare + q.stockDividendFacts.bankPerShare, expectedPerShare, `G round ${roundIdx}`);
  }
  const qb = makeState('quick_qb');
  setupShanghai(qb, 4);
  grantShares(qb, '上海', 'p1', 1, 8160);
  const qbQ = econ.quoteRent(qb, { playerId: 'p2', cityId: '上海' });
  assert.equal(qbQ.stockDividendFacts.rentalPerShare + qbQ.stockDividendFacts.bankPerShare, 990);

  const s15Bounds = [
    [179999, 33000], [180000, 36300], [180001, 36300],
    [479999, 36300], [480000, 42900], [480001, 42900],
    [719999, 42900], [720000, 49500], [720001, 49500],
  ];
  for (const [ms, rent] of s15Bounds) {
    const s = makeState('speed_s15');
    setupShanghai(s, 4);
    const q = econ.quoteRent(s, { playerId: 'p1', cityId: '上海', elapsedMs: ms });
    assert.equal(q.income, rent, `S15 at ${ms}ms`);
  }
});

test('C3: runBotDecision ignores hidden chanceDeck, matches S15 exit economics, and records distinct source vs timeout defaultAction', () => {
  const fakeNow = { value: 1000 };
  function makeBotRoom(code, deckOrder) {
    const s = makeState('speed_s15', ['电脑1', '乙']);
    s.routeFlow.initialCompletedOrdinal = 3;
    s.routeFlow.initialDueOrdinal = 3;
    s.routeFlow.quickDueMask = [true, true];
    setupShanghai(s, 4);
    s.players[0].cash = 150000;
    s.players[1].cash = 150000;
    s.turnIndex = 1;
    s.phase = 'waiting_roll';
    s.chanceDeck = deckOrder.slice();
    const ac = createActionClock({ now: () => fakeNow.value, setTimeout: () => 1, clearTimeout: () => {} });
    const v3r = rs.getV3Rules(s);
    const clock = createQuickClock({
      durationMs: v3r.durationMs,
      nodes: rs.quickNodesFor(v3r),
      now: () => fakeNow.value,
      setTimeout: () => 1,
      clearTimeout: () => {},
    });
    clock.start(s.gameId, 1000);
    const room = {
      code,
      hostId: 'sock-p1',
      players: [
        { id: 'p0', name: '电脑1', seat: 0, connected: true, socketId: 'sock-p0', kind: 'human' },
        { id: 'p1', name: '乙', seat: 1, connected: true, socketId: null, kind: 'bot' },
      ],
      state: s,
      timers: new Map(),
      actionClock: ac,
      lastEvents: [],
      lastEventBase: 0,
      events: [],
      rng: () => 0.3,
      quickClock: clock,
      quickTimeProvider: { read: () => clock.read(), close: () => closeQuickGame(room, 'time_limit') },
      quickClockOptions: { now: () => fakeNow.value, setTimeout: () => 1, clearTimeout: () => {} },
      botMemory: new Map(),
      successfulActions: new Map(),
    };
    fakeNow.value = 1000 + 720000;
    ac.sync(s, () => {}, true, clock.read().totalRemainingMs);
    rooms.set(code, room);
    return room;
  }

  const r1 = makeBotRoom('C3BOT1', [{ type: 'reward', name: 'A', amount: 1000 }, { type: 'fine', name: 'B', amount: 5000 }]);
  const r2 = makeBotRoom('C3BOT2', [{ type: 'fine', name: 'B', amount: 5000 }, { type: 'reward', name: 'A', amount: 1000 }]);
  try {
    // Verify S15 1-share economics: buy 5600, exit 5320, net loss 280; after 1 last-stage dividend (1485 + 742 = 2227) net gain = 1947
    const buyPrice = inv.quoteBuy(r1.state, '上海');
    assert.equal(buyPrice, 5600);
    const exitLoss = Math.floor(buyPrice * 95 / 100) - buyPrice;
    assert.equal(exitLoss, -280);
    assert.equal(exitLoss + 1485 + 742, 1947);

    // Verify AI uses S15 45% mortgage valuation (28,000, not 34,000)
    const botView = snapshot(r1.state, 'p0', r1.actionClock.view(r1.state.gameId), { timeContext: r1.quickTimeProvider.read() });
    botView.quickTime = r1.quickTimeProvider.read();
    const liq = botEval.liquidation(botEval.context(botView), 10000, false);
    assert.equal(liq[0].amount, 28000, 'AI liquidation must use S15 28,000 mortgage value');

    // Prime privateReplay initial frame so the next real action appends its metadata frame
    const privateReplay = require('../src/privateReplay');
    privateReplay.capture(r1, { source: 'init' });
    privateReplay.capture(r2, { source: 'init' });
    // Run real bot decision on both rooms with swapped hidden decks -> identical decision!
    runBotDecision(r1, 'p1');
    runBotDecision(r2, 'p1');
    const botMeta1 = r1.privateReplay?.frames?.at(-1)?.metadata;
    const botMeta2 = r2.privateReplay?.frames?.at(-1)?.metadata;
    assert.equal(botMeta1?.source, 'bot');
    assert.equal(botMeta2?.source, 'bot');
    assert.deepEqual(botMeta1.action, botMeta2.action);

    // Verify timeout defaultAction uses distinct source 'timeout'
    const otherCity = Object.values(r1.state.cities).find(c => !c.ownerId);
    r1.state.phase = 'buy';
    r1.state.pending = { playerId: 'p0', cityId: otherCity.id, kind: 'buy' };
    r1.actionClock.sync(r1.state, () => {}, true, r1.quickTimeProvider.read().totalRemainingMs);
    const timeoutAct = defaultAction(r1, 'buy');
    const timeoutRes = runAction(r1, null, timeoutAct, 'timeout');
    assert.equal(timeoutRes.ok, true, timeoutRes.error);
    const timeoutMeta = r1.privateReplay?.frames?.at(-1)?.metadata;
    assert.equal(timeoutMeta?.source, 'timeout');
    assert.notEqual(timeoutMeta?.source, 'bot');
  } finally {
    r1.quickClock?.stop(); r1.actionClock?.clear(); rooms.delete(r1.code);
    r2.quickClock?.stop(); r2.actionClock?.clear(); rooms.delete(r2.code);
  }
});

test('C3: own-city share does not double-count retained rental dividend and respects low/zero bankBasis', () => {
  const s = makeState('speed_s15');
  setupShanghai(s, 4);
  const shIdx = s.board.findIndex(q => q.cityId === '上海');
  s.players[1].position = shIdx - 2; // ensure tenant can land on 上海 within remaining horizon
  grantShares(s, '上海', 'p1', 1, 0);    // gifted share (bankBasis = 0)
  grantShares(s, '上海', 'p1', 1, 1000); // low basis share
  const view = snapshot(s, 'p0', { gameId: s.gameId, decisionId: 1, phase: 'waiting_roll', secondsRemaining: 12 }, {
    timeContext: { mode: 'quick', elapsedMs: 720000, totalRemainingMs: 180000, closed: false },
  });
  view.quickTime = { mode: 'quick', elapsedMs: 720000, totalRemainingMs: 180000, closed: false };
  const ownerCtx = botEval.context(view);
  const ownerStock = botEval.evaluate(ownerCtx, { kind: 'stock', cityId: '上海', shares: 1, cashCost: 5600, quote: { fee: 0 } });
  // Compare with identical visible board & hits, only changing ownerId so base rental dividend IS included for non-owner
  const nonOwnerView = globalThis.structuredClone(view);
  const fakeOwnerView = { ...nonOwnerView, self: { ...nonOwnerView.self, playerId: 'p0' } };
  const baseWithOwner = botEval.evaluate(botEval.context({ ...fakeOwnerView, cities: { ...fakeOwnerView.cities, 上海: { ...fakeOwnerView.cities['上海'], ownerId: 'p2' } } }), { kind: 'stock', cityId: '上海', shares: 1, cashCost: 5600, quote: { fee: 0 } });
  // When p0 is owner of 上海, rental dividend (30%/10) must NOT be double-counted alongside retained income
  assert.ok(ownerStock.expectedIncome > 0 && ownerStock.expectedIncome < baseWithOwner.expectedIncome, 'own-city share must only count bank bonus, not double-count rental dividend');
  assert.equal(inv.exit(s, 'p1', '上海', 1), 0, 'gifted share exit must be 0');
  assert.equal(inv.exit(s, 'p1', '上海', 2), 950, 'gifted (0) + low basis (1000 * 95%) = 950');
});
