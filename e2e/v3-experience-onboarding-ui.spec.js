'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

process.env.V3_CLASSIC_G_ENABLED = '1';
process.env.V3_QUICK_QB_ENABLED = '1';
process.env.V3_SPEED_S15_ENABLED = '0';

const { server } = require('../server');
const { createGameState } = require('../src/state');
const { snapshot } = require('../src/gameView');

const OUT_DIR = path.join(__dirname, '..', 'tmp', 'v3-round3', 'experience', '20261225-01');
fs.mkdirSync(OUT_DIR, { recursive: true });

function listen() {
  return new Promise((resolve) => {
    const srv = server.listen(0, '127.0.0.1', () => resolve(srv.address().port));
  });
}

function buildControlledState(profileId, mutate) {
  const opts = {
    routeRevision: 'opportunity-routes-v1',
    worldRevision: 'world-news-v2',
    stockInvestmentRevision: 'stock-investment-v2',
    activeManagementRevision: 'active-management-v4',
    managementEconomyRevision: 'management-economy-v1',
    turnExperienceRevision: 'turn-experience-v1',
    quickRevision: profileId === 'classic_g' ? null : 'quick-mode-v1',
    gameMode: profileId === 'classic_g' ? 'normal' : 'quick',
    profileId,
  };
  const s = createGameState(
    'EXP999',
    ['甲·长昵称测试玩家名', '乙·对比测试玩家'],
    2,
    opts
  );
  s.players[0].socketId = 'sock-1';
  s.players[1].socketId = 'sock-2';
  s.gameId = 'exp-' + profileId;
  s.status = 'playing';
  s.firstRoundDone = true;
  s.turnIndex = 0;
  s.turnId = 1;
  s.phase = 'waiting_roll';
  if (profileId === 'speed_s15') {
    s.quick = { status: 'running', elapsedMs: 720000, startedAt: Date.now() - 720000, durationMs: 900000, result: null };
  } else if (profileId === 'quick_qb') {
    s.quick = { status: 'running', elapsedMs: 120000, startedAt: Date.now() - 120000, durationMs: 1800000, result: null };
  }
  s.world.active = { type: 'boom', name: '地区旺季', region: '亚洲', remaining: 2, description: '相关地区城市租金增加30%。' };
  mutate?.(s);
  const view = snapshot(s, 'p0', { decisionId: 10, secondsRemaining: 10, paused: false, untimed: s.phase === 'self_rescue' }, {
    timeContext: s.quick ? { mode: 'quick', elapsedMs: s.quick.elapsedMs } : null,
  });
  if (s.quick) {
    view.quickTime = {
      gameId: s.gameId,
      durationMs: s.quick.durationMs,
      elapsedMs: s.quick.elapsedMs,
      closed: s.quick.status === 'closed',
    };
  }
  return view;
}

function wcagContrast(fg, bg) {
  const parse = (str) => {
    const m = str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const l1 = lum(parse(fg));
  const l2 = lum(parse(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('U1-U4: controlled client checks for cash impact, S15 stock exit 5320, G/QB exit 7344, gift shares, self-rescue, tie game-over, onboarding, contrast, 667x375/844x390/200%, portrait gate, mute and reduced-motion', async () => {
  const port = await listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    // Attach lightweight hook before navigation to capture socket.on('gameState')
    await page.addInitScript(() => {
      const orig = window.io;
      let captured = null;
      Object.defineProperty(window, 'io', {
        configurable: true,
        get: () => captured,
        set: (fn) => {
          if (typeof fn !== 'function') { captured = fn; return; }
          captured = function (...args) {
            const s = fn.apply(this, args);
            const handlers = [];
            const origOn = s.on.bind(s);
            s.on = function (event, cb) {
              if (event === 'gameState') handlers.push(cb);
              return origOn(event, cb);
            };
            window.TycoonTestSocket = (state) => {
              for (const h of handlers) h(state);
            };
            return s;
          };
        },
      });
      if (orig) window.io = orig;
    });

    await page.goto(baseUrl);
    await page.waitForSelector('#btnGuide');

    // Helper: push a snapshot through the app's existing gameState listener
    async function renderView(view) {
      await page.evaluate((v) => {
        const ev = window.TycoonTestSocket;
        if (!ev) throw new Error('TycoonTestSocket hook missing');
        ev(v);
      }, view);
    }

    // 1. First-round lock with p1 passed and p2 offline not eliminated
    const lockedView = buildControlledState('speed_s15', (s) => {
      s.firstRoundDone = false;
      s.players[0].lapDone = true;
      s.players[1].lapDone = false;
      s.players[1].connected = false;
      s.players[1].alive = true;
    });
    await renderView(lockedView);
    await page.waitForSelector('#v3StatusBar:not(.hidden)');
    const lockText = await page.textContent('#v3StatusBar');
    assert.ok(lockText.includes('你已过线'), `expected meDone message, got: ${lockText}`);
    assert.ok(lockText.includes('离线未淘汰，仍计入'), `expected offline note, got: ${lockText}`);
    assert.ok(!lockText.includes('市场已开市'), 'must NOT claim market open when p2 not done');

    // Verify S15 news bar explains regional rent news is replaced
    const newsText = await page.textContent('#newsBar');
    assert.ok(newsText.includes('替代地区租金新闻'), `expected S15 news replacement note, got: ${newsText}`);
    await page.screenshot({ path: path.join(OUT_DIR, '10-s15-first-round-lock-1366x768.png') });

    // 2. U1 buy Shanghai (20000) with 153000 -> shows 133000 and cancel consequence
    const buyView = buildControlledState('speed_s15', (s) => {
      s.players[0].cash = 153000;
      s.phase = 'buy';
      s.pending = { type: 'buy', playerId: 'p0', cityId: '上海' };
    });
    await renderView(buyView);
    await page.waitForSelector('#modal:not(.hidden)');
    const buyBody = await page.textContent('#modalBody');
    assert.ok(buyBody.includes('￥153,000') && buyBody.includes('￥133,000'), `buy cash math missing: ${buyBody}`);
    assert.ok(buyBody.includes('资金缺口') && buyBody.includes('进入拍卖'), `buy gap/consequence missing: ${buyBody}`);
    await page.screenshot({ path: path.join(OUT_DIR, '11-buy-shanghai-cash-impact-1366x768.png') });

    // Check onboarding tip for buy_city: toggle example, does not alter cash
    await page.waitForSelector('#v3TipBar:not(.hidden)');
    await page.click('#v3TipBar [data-tip-action="toggle"]');
    await page.waitForSelector('.v3-tip-example');
    const buyBodyAfterTip = await page.textContent('#modalBody');
    assert.ok(buyBodyAfterTip.includes('￥133,000'), 'tip toggle must not change game cash');

    // 3. U1 S15 full Shanghai stock exit 5320 + gift share zero exit + dividend split
    const s15StockView = buildControlledState('speed_s15', (s) => {
      const sh = s.cities['上海'];
      sh.ownerId = 'p1';
      sh.houseLevel = 4;
      const st = s.stocks['上海'];
      st.price = 5600;
      st.units[0] = { unitId: 0, holderId: 'p0', bankBasis: 5600, paidCost: 5600, acquiredSeq: 1 };
      st.holders = { p0: 1 };
      s.players[0].stocks = { 上海: 1 };
      s.players[0].stockLedger = { 上海: { rentalDividends: 1485, bankBonuses: 742, opportunityBonuses: 0, systemBuyCost: 5600 } };
      // Also give p0 a gift share in 东京 (zero basis, zero exit)
      const tk = s.cities['东京'];
      tk.ownerId = 'p1';
      s.stocks['东京'].units[0] = { unitId: 0, holderId: 'p0', bankBasis: 0, paidCost: 0, acquiredSeq: 2 };
      s.stocks['东京'].holders = { p0: 1 };
      s.players[0].stocks['东京'] = 1;
      s.players[0].stockLedger['东京'] = { rentalDividends: 200, bankBonuses: 100 };
    });
    await renderView(s15StockView);
    await page.click('#btnStock');
    await page.waitForSelector('#stockModal:not(.hidden)');
    const stockText = await page.textContent('#stockList');
    assert.ok(stockText.includes('普通回购 95%：￥5,320'), `expected S15 Shanghai exit 5320, got snippet`);
    assert.ok(stockText.includes('清算按 50%'), 'must distinguish liquidation rate');
    assert.ok(stockText.includes('赠股/零退出，不显示收益率'), 'gift share must show zero exit with no fake %');
    assert.ok(!stockText.includes('银行40%'), 'must NOT hardcode legacy 40% bank pool');
    await page.screenshot({ path: path.join(OUT_DIR, '12-s15-stock-5320-gift-1366x768.png') });

    // Open asset overview to verify dividend breakdown (rental vs bank vs opportunity)
    await page.click('#btnStockAssets');
    await page.waitForSelector('#modal:not(.hidden)');
    const assetsText = await page.textContent('#modalBody');
    assert.ok(assetsText.includes('实际租金分红') && assetsText.includes('银行追加补贴') && assetsText.includes('机遇奖励'));
    assert.ok(assetsText.includes('￥1,485') && assetsText.includes('￥742'));
    await page.screenshot({ path: path.join(OUT_DIR, '13-s15-assets-dividend-split-1366x768.png') });

    // 4. QB Shanghai exit 7344 check
    const qbStockView = buildControlledState('quick_qb', (s) => {
      const sh = s.cities['上海'];
      sh.ownerId = 'p1';
      sh.houseLevel = 4;
      s.stocks['上海'].units[0] = { unitId: 0, holderId: 'p0', bankBasis: 8160, paidCost: 8160, acquiredSeq: 1 };
      s.stocks['上海'].holders = { p0: 1 };
      s.players[0].stocks = { 上海: 1 };
      s.players[0].stockLedger = { 上海: { rentalDividends: 660, bankBonuses: 330 } };
    });
    await renderView(qbStockView);
    await page.click('#btnStock');
    await page.waitForSelector('#stockModal:not(.hidden)');
    const qbStockText = await page.textContent('#stockList');
    assert.ok(qbStockText.includes('普通回购 90%：￥7,344'), 'expected QB Shanghai exit 7344');
    await page.click('#btnStockSkip');

    // 5. Self-rescue: gap first, untimed (NO 0s / 25s auto liquidation), S15 45% mortgage = 28000 on full Shanghai!
    const rescueView = buildControlledState('speed_s15', (s) => {
      s.phase = 'self_rescue';
      s.players[0].cash = -12000;
      s.players[0].cities = ['上海'];
      s.cities['上海'].ownerId = 'p0';
      s.cities['上海'].houseLevel = 4;
      s.pending = { type: 'self_rescue', playerId: 'p0', due: 12000, reason: '租金支付不足' };
    });
    await renderView(rescueView);
    await page.waitForSelector('#modal:not(.hidden)');
    const rescueText = await page.textContent('#modalBody');
    assert.ok(rescueText.includes('当前资金缺口（优先）') && rescueText.includes('￥12,000'));
    assert.ok(rescueText.includes('抵押 +￥28,000'), `expected S15 Shanghai mortgage 28000, got: ${rescueText}`);
    assert.ok(rescueText.includes('无独立倒计时'));
    assert.ok(!/25秒|0秒/.test(rescueText), 'self-rescue must not show 0s or 25s timer wording');
    await page.screenshot({ path: path.join(OUT_DIR, '14-s15-self-rescue-1366x768.png') });

    // 6. Tied game over in S15 (must show 15 分钟, NOT 30 分钟, both winners listed, mortgage principal & interest checkable)
    const tieView = buildControlledState('speed_s15', (s) => {
      s.phase = 'game_over';
      s.quick.status = 'closed';
      s.quick.elapsedMs = 900000;
      const summary = {
        cash: 150000, propertyValue: 56000, airportValue: 0, stockValue: 0, retainedPending: 0,
        grossAssets: 206000, mortgagePrincipal: 28000, mortgageInterest: 1400, netAssets: 176600,
      };
      s.quick.result = {
        reason: 'time_limit',
        elapsedMs: 900000,
        winnerIds: ['p0', 'p1'],
        ranking: [
          { playerId: 'p0', rank: 1, alive: true, netAssets: 176600, summary },
          { playerId: 'p1', rank: 1, alive: true, netAssets: 176600, summary },
        ],
        cancelled: [],
        clearedCityIds: [],
      };
    });
    await renderView(tieView);
    await page.waitForSelector('#modal:not(.hidden)');
    const tieText = await page.textContent('#modalBody');
    assert.ok(tieText.includes('15分钟到时封盘') && !tieText.includes('30分钟到时封盘'), `S15 end duration wrong: ${tieText}`);
    assert.ok(tieText.includes('并列第一（2位共同获胜）'));
    assert.ok(tieText.includes('甲·长昵称测试玩家名') && tieText.includes('乙·对比测试玩家'));
    assert.ok(tieText.includes('￥28,000') && tieText.includes('￥1,400'));
    await page.screenshot({ path: path.join(OUT_DIR, '15-s15-tie-gameover-1366x768.png') });

    // Early win (normal before deadline)
    const earlyWinView = buildControlledState('speed_s15', (s) => {
      s.phase = 'game_over';
      s.quick.status = 'closed';
      s.quick.elapsedMs = 300000;
      const summary = {
        cash: 180000, propertyValue: 0, airportValue: 0, stockValue: 0, retainedPending: 0,
        grossAssets: 180000, mortgagePrincipal: 0, mortgageInterest: 0, netAssets: 180000,
      };
      s.quick.result = {
        reason: 'normal',
        elapsedMs: 300000,
        winnerIds: ['p0'],
        ranking: [
          { playerId: 'p0', rank: 1, alive: true, netAssets: 180000, summary },
          { playerId: 'p1', rank: 2, alive: false, netAssets: 0, summary: { ...summary, cash: 0, grossAssets: 0, netAssets: 0 } },
        ],
        cancelled: [],
        clearedCityIds: [],
      };
    });
    await renderView(earlyWinView);
    const earlyText = await page.textContent('#modalBody');
    assert.ok(earlyText.includes('提前胜出'));

    // 7. WCAG contrast check on light backgrounds (Shanghai tile, status bar, modal kv)
    const cleanView = buildControlledState('speed_s15', (s) => {
      s.gameId = 'exp-clean-after-end';
      s.firstRoundDone = false;
      s.players[0].lapDone = true;
      s.players[1].lapDone = false;
      s.players[1].connected = false;
      s.players[1].alive = true;
    });
    await renderView(cleanView);
    await page.waitForSelector('#modal', { state: 'hidden' });
    const contrastReport = await page.evaluate(() => {
      const shTile = [...document.querySelectorAll('#board .sq')].find((el) => el.textContent.includes('上海'));
      const shName = shTile?.querySelector('.nm');
      const statusBar = document.getElementById('v3StatusBar');
      const pick = (el) => {
        if (!el) return null;
        const cs = window.getComputedStyle(el);
        let bg = cs.backgroundColor;
        let cur = el;
        while ((!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') && cur.parentElement) {
          cur = cur.parentElement;
          bg = window.getComputedStyle(cur).backgroundColor;
        }
        return { fg: cs.color, bg };
      };
      return { shName: pick(shName), statusBar: pick(statusBar) };
    });
    const shRatio = wcagContrast(contrastReport.shName.fg, contrastReport.shName.bg);
    const statusRatio = wcagContrast(contrastReport.statusBar.fg, contrastReport.statusBar.bg);
    assert.ok(shRatio >= 4.5, `Shanghai text contrast ${shRatio.toFixed(2)} < 4.5`);
    assert.ok(statusRatio >= 4.5, `status bar contrast ${statusRatio.toFixed(2)} < 4.5`);
    console.log(`WCAG contrast measured: Shanghai=${shRatio.toFixed(2)}:1 (${contrastReport.shName.fg} on ${contrastReport.shName.bg}), StatusBar=${statusRatio.toFixed(2)}:1 (${contrastReport.statusBar.fg} on ${contrastReport.statusBar.bg})`);

    // 8. Mute & duplicate stage sound suppression check
    await page.click('#btnSound');
    await page.waitForSelector('#soundPanel[open]');
    await page.click('#muteAll');
    await page.click('#soundPanel button.primary');
    const audioCheck = await page.evaluate(() => {
      const before = window.TycoonSound.getStats().played.length;
      window.TycoonSound.play('turn');
      window.TycoonSound.playStageEvent('exp-audio', 's15_rent_110', 'turn');
      window.TycoonSound.playStageEvent('exp-audio', 's15_rent_110', 'turn');
      const afterStats = window.TycoonSound.getStats();
      return { before, after: afterStats.played.length, muted: afterStats.muted, suppressed: afterStats.suppressed };
    });
    assert.equal(audioCheck.muted, true);
    assert.equal(audioCheck.after, audioCheck.before, 'muted audio must not play any new cue');
    assert.ok(audioCheck.suppressed.some((e) => e.reason === 'muted'));
    assert.ok(audioCheck.suppressed.some((e) => e.reason === 'duplicate'));

    // 9. Onboarding skip -> reload -> persist -> reopen & reset
    await page.click('#btnGuide');
    await page.waitForSelector('#rulesModal:not(.hidden)');
    await page.click('[data-guide-topic="stock_holding"]');
    await page.waitForSelector('#v3TipBar:not(.hidden)');
    assert.ok((await page.textContent('#v3TipBar')).includes('￥5,320'));
    await page.click('#v3TipBar [data-tip-action="skip-all"]');
    const prefsAfterSkip = await page.evaluate(() => window.V3Experience.getPrefsSnapshot());
    assert.equal(prefsAfterSkip.skipped, true);
    await page.click('#btnGuide');
    await page.click('#btnGuideReset');
    const prefsAfterReset = await page.evaluate(() => window.V3Experience.getPrefsSnapshot());
    assert.equal(prefsAfterReset.skipped, false);
    await page.keyboard.press('Escape');

    // 10. Multi-viewport checks: 667x375, 844x390, portrait gate 390x844 -> rotate back, and 200% zoom (683x384)
    for (const vp of [
      { width: 667, height: 375, name: '16-phone-667x375' },
      { width: 844, height: 390, name: '17-phone-844x390' },
      { width: 683, height: 384, name: '18-zoom200-683x384' },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await renderView(rescueView);
      await page.waitForSelector('#modal:not(.hidden)');
      const layout = await page.evaluate(() => {
        const modal = document.querySelector('#modal .modal');
        const mh = modal?.querySelector('.mh')?.getBoundingClientRect();
        const body = document.getElementById('modalBody');
        const br = body?.getBoundingClientRect();
        if (body) body.scrollTop = body.scrollHeight;
        return {
          hasTitle: Boolean(mh && mh.height > 0),
          bodyScrolls: body ? body.scrollHeight >= body.clientHeight : false,
          scrolledToBottom: body ? Math.abs(body.scrollHeight - body.clientHeight - body.scrollTop) <= 4 : false,
          titleBottom: mh?.bottom ?? 0,
          bodyTop: br?.top ?? 0,
        };
      });
      assert.ok(layout.hasTitle, `${vp.name}: modal title missing`);
      assert.ok(layout.bodyTop >= layout.titleBottom - 2, `${vp.name}: title overlaps modal body`);
      assert.ok(layout.scrolledToBottom, `${vp.name}: modal body cannot scroll to bottom`);
      await page.screenshot({ path: path.join(OUT_DIR, `${vp.name}.png`) });
    }

    // Portrait orientation check on phone context (hasTouch + mobile)
    const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const phonePage = await phoneCtx.newPage();
    await phonePage.goto(baseUrl);
    await phonePage.waitForSelector('#btnCreate');
    await phonePage.screenshot({ path: path.join(OUT_DIR, '19-portrait-390x844.png') });
    await phonePage.setViewportSize({ width: 844, height: 390 });
    await phonePage.screenshot({ path: path.join(OUT_DIR, '20-rotated-844x390.png') });
    await phoneCtx.close();

    // Unavailable localStorage safety test
    const noStorageCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await noStorageCtx.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', {
        get() { throw new Error('SecurityError: storage disabled'); },
      });
    });
    const nsPage = await noStorageCtx.newPage();
    await nsPage.goto(baseUrl);
    await nsPage.waitForSelector('#btnGuide');
    const storageFlag = await nsPage.evaluate(() => window.V3Experience.getPrefsSnapshot().storageAvailable);
    assert.equal(storageFlag, false, 'should degrade cleanly when localStorage throws');
    await noStorageCtx.close();
  } finally {
    await browser?.close();
    server.close();
  }
});
