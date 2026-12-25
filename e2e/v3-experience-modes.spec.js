'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

process.env.V3_CLASSIC_G_ENABLED = '1';
process.env.V3_QUICK_QB_ENABLED = '1';
process.env.V3_SPEED_S15_ENABLED = '1';
process.env.V3_SPEED_S15_ROOMS = '';

const { server } = require('../server');

const OUT_DIR = path.join(__dirname, '..', 'tmp', 'v3-round3', 'experience', '20261225-01');
fs.mkdirSync(OUT_DIR, { recursive: true });

function listen() {
  return new Promise((resolve) => {
    const srv = server.listen(0, '127.0.0.1', () => resolve(srv.address().port));
  });
}

test('U1/U2/U5: two-page real rooms cover classic_g, quick_qb, authorized speed_s15, ready cancel/reset, rules comparison, first-round lock and reconnect', async () => {
  const port = await listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const hostCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const guestCtx = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const host = await hostCtx.newPage();
    const guest = await guestCtx.newPage();
    host.on('dialog', (d) => d.accept().catch(() => {}));
    guest.on('dialog', (d) => d.accept().catch(() => {}));

    await Promise.all([host.goto(baseUrl), guest.goto(baseUrl)]);
    await host.waitForSelector('#nickname');

    // Host creates room with empty S15 allowlist -> S15 must be hidden
    await host.fill('#nickname', '房主甲');
    await host.waitForSelector('#btnCreate:not([disabled])');
    await host.click('#btnCreate');
    await host.waitForSelector('#roomCode:not(:empty)');
    const roomCode = (await host.textContent('#roomCode')).trim();

    const profilesNoAllow = await host.locator('input[name="v3ProfileCard"]').evaluateAll((els) => els.map((e) => e.value));
    assert.deepEqual(profilesNoAllow, ['classic_g', 'quick_qb']);

    // Check onboarding lobby tip does not recommend S15 when unauthorized
    await host.waitForSelector('#v3TipBar:not(.hidden)');
    const lobbyTipText = await host.textContent('#v3TipBar');
    assert.ok(!lobbyTipText.includes('S15'), 'unauthorized room tip must not mention S15');
    await host.screenshot({ path: path.join(OUT_DIR, '01-lobby-unauth-tip-1366x768.png') });

    // Guest joins in 844x390 landscape viewport
    await guest.fill('#nickname', '房客乙');
    await guest.fill('#joinCode', roomCode);
    await guest.waitForSelector('#btnJoin:not([disabled])');
    await guest.click('#btnJoin');
    await guest.waitForSelector('#roomCode:not(:empty)');

    // Classic G: guest confirms ready, then cancels ready, then confirms again
    await host.locator('input[name="v3ProfileCard"][value="classic_g"]').check();
    await guest.waitForSelector('#btnReady:not(.hidden)');
    await guest.click('#btnReady');
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '取消准备');
    await host.waitForSelector('#btnStart:not([disabled])');
    // Cancel ready
    await guest.click('#btnReady');
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '确认准备');
    assert.equal(await host.isDisabled('#btnStart'), true);
    // Confirm again
    await guest.click('#btnReady');
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '取消准备');
    await host.waitForSelector('#btnStart:not([disabled])');

    // Switch to quick_qb -> guest ready resets
    await host.locator('input[name="v3ProfileCard"][value="quick_qb"]').check();
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '确认准备');
    assert.equal(await host.isDisabled('#btnStart'), true);

    // Now authorize this exact roomCode for speed_s15 in the isolated test process
    process.env.V3_SPEED_S15_ROOMS = roomCode;
    // Guest confirms ready on QB first, then host triggers refresh by switching to classic_g -> quick_qb -> speed_s15
    await guest.click('#btnReady');
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '取消准备');
    await host.waitForFunction(() => document.querySelectorAll('input[name="v3ProfileCard"]').length === 2 || true);
    await host.locator('input[name="v3ProfileCard"][value="classic_g"]').check();
    await host.waitForSelector('input[name="v3ProfileCard"][value="speed_s15"]');

    const profilesAllowed = await host.locator('input[name="v3ProfileCard"]').evaluateAll((els) => els.map((e) => e.value));
    assert.deepEqual(profilesAllowed, ['classic_g', 'quick_qb', 'speed_s15']);

    // Check QB vs S15 distinction in mode cards
    const s15CardText = await host.locator('label.mode-card:has(input[value="speed_s15"])').textContent();
    const qbCardText = await host.locator('label.mode-card:has(input[value="quick_qb"])').textContent();
    assert.ok(qbCardText.includes('30 分钟') && qbCardText.includes('固定 10%'));
    assert.ok(s15CardText.includes('15 分钟') && s15CardText.includes('95%'));

    // Select speed_s15 -> guest ready resets again
    await host.locator('input[name="v3ProfileCard"][value="speed_s15"]').check();
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '确认准备');
    assert.equal(await host.isDisabled('#btnStart'), true);
    await host.screenshot({ path: path.join(OUT_DIR, '02-lobby-three-modes-1366x768.png') });
    await guest.screenshot({ path: path.join(OUT_DIR, '02-lobby-guest-s15-844x390.png') });

    // Open rules modal and verify side-by-side comparison table has no conflicting copy
    await host.click('#btnRules');
    await host.waitForSelector('#rulesModal:not(.hidden)');
    const compareText = await host.textContent('.mode-compare-table');
    assert.ok(compareText.includes('经典 G') && compareText.includes('快速 QB（30分）') && compareText.includes('极速试玩 S15（15分）'));
    assert.ok(compareText.includes('固定 10%') && compareText.includes('固定 15%'));
    assert.ok(compareText.includes('普通90%') && compareText.includes('普通95%'));
    await host.screenshot({ path: path.join(OUT_DIR, '03-rules-comparison-1366x768.png') });
    // Escape closes rulesModal without leaving room
    await host.keyboard.press('Escape');
    await host.waitForSelector('#rulesModal', { state: 'hidden' });

    // Guest confirms ready for S15 -> Host starts real S15 game!
    await guest.click('#btnReady');
    await host.waitForSelector('#btnStart:not([disabled])');
    await host.click('#btnStart');
    await host.waitForSelector('#view-game:not(.hidden)');
    await guest.waitForSelector('#view-game:not(.hidden)');

    // Check quickClockBar shows S15 (NOT 30:00!)
    await host.waitForSelector('#quickClockBar:not(.hidden)');
    const clockText = await host.textContent('#quickClockBar');
    assert.ok(clockText.includes('极速试玩 S15'), `expected S15 clock label, got: ${clockText}`);
    assert.ok(!clockText.includes('30:00'), 'S15 must not display 30:00');
    assert.ok(clockText.includes('租金 100%'), `expected 100% rent stage initially, got: ${clockText}`);

    // Check #v3StatusBar displays first-round lock progress accurately
    await host.waitForSelector('#v3StatusBar:not(.hidden)');
    const statusText = await host.textContent('#v3StatusBar');
    assert.ok(statusText.includes('首圈未开市') || statusText.includes('市场已开市'), `unexpected status bar: ${statusText}`);
    assert.ok(statusText.includes('极速试玩 S15'));

    // Dismiss lobby tip if visible on game page
    const skipBtn = host.locator('#v3TipBar [data-tip-action="close"]');
    if (await skipBtn.isVisible()) await skipBtn.click();

    await host.screenshot({ path: path.join(OUT_DIR, '04-s15-game-host-1366x768.png') });
    await guest.screenshot({ path: path.join(OUT_DIR, '04-s15-game-guest-844x390.png') });

    // Reconnect test: guest reloads page, auto-accepts reconnect dialog, returns to S15 game
    await guest.reload();
    await guest.waitForSelector('#view-game:not(.hidden)');
    await guest.waitForSelector('#quickClockBar:not(.hidden)');
    const guestClockAfter = await guest.textContent('#quickClockBar');
    assert.ok(guestClockAfter.includes('极速试玩 S15'), `guest reconnect clock mismatch: ${guestClockAfter}`);
    await guest.screenshot({ path: path.join(OUT_DIR, '05-s15-guest-reconnected-844x390.png') });
  } finally {
    process.env.V3_SPEED_S15_ROOMS = '';
    await browser?.close();
    server.close();
  }
});
