'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const OUT_DIR = path.join(__dirname, '..', 'tmp', 'v3-repair', '20261225-01');
fs.mkdirSync(OUT_DIR, { recursive: true });

const net = require('node:net');

function getFreePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(envExtra = {}) {
  const port = await getFreePort();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: path.join(__dirname, '..'),
      env: { ...process.env, PORT: String(port), ...envExtra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('server start timeout: ' + out)); }, 10000);
    child.stdout.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes(String(port)) || /已启动|listening|localhost/i.test(out)) {
        clearTimeout(timer);
        resolve({ child, port });
      }
    });
    child.stderr.on('data', (chunk) => { out += chunk.toString(); });
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('server exited ' + code + ': ' + out)); });
  });
}

test('R07: two-page Chromium lobby renders V3 profiles, resets ready on switch, and starts QB game', async () => {
  const { child, port } = await startServer({
    V3_CLASSIC_G_ENABLED: '1',
    V3_QUICK_QB_ENABLED: '1',
    V3_SPEED_S15_ENABLED: '1',
    // Empty allowlist: S15 must NOT appear in lobby
  });
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const hostCtx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const guestCtx = await browser.newContext({ viewport: { width: 844, height: 390 } });
    const host = await hostCtx.newPage();
    const guest = await guestCtx.newPage();

    const baseUrl = `http://127.0.0.1:${port}`;
    await Promise.all([host.goto(baseUrl), guest.goto(baseUrl)]);
    await host.waitForSelector('#nickname');

    // Host creates room
    await host.fill('#nickname', '房主V3');
    await host.waitForSelector('#btnCreate:not([disabled])');
    await host.click('#btnCreate');
    await host.waitForSelector('#roomCode:not(:empty)');
    const roomCode = (await host.textContent('#roomCode')).trim();

    // Verify S15 does NOT appear when allowlist is empty
    const profileValues = await host.locator('input[name="v3ProfileCard"]').evaluateAll(els => els.map(e => e.value));
    assert.deepEqual(profileValues, ['classic_g', 'quick_qb']);

    // Guest joins room in 844x390 landscape viewport
    await guest.fill('#nickname', '房客V3');
    await guest.fill('#joinCode', roomCode);
    await guest.click('#btnJoin');
    await guest.waitForSelector('#roomCode:not(:empty)');

    // Host selects classic_g -> guest must see ready button
    await host.locator('input[name="v3ProfileCard"][value="classic_g"]').check();
    await guest.waitForSelector('#btnReady:not(.hidden)');
    assert.equal(await guest.textContent('#btnReady'), '确认准备');
    await guest.click('#btnReady');
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '取消准备');
    await host.waitForSelector('#btnStart:not([disabled])');

    // Host switches to quick_qb -> guest ready MUST reset!
    await host.locator('input[name="v3ProfileCard"][value="quick_qb"]').check();
    await guest.waitForFunction(() => document.querySelector('#btnReady')?.textContent === '确认准备');
    assert.equal(await host.isDisabled('#btnStart'), true);

    await host.screenshot({ path: path.join(OUT_DIR, 'r07-host-lobby-1366x768.png') });
    await guest.screenshot({ path: path.join(OUT_DIR, 'r07-guest-lobby-844x390.png') });

    // Guest confirms ready for quick_qb -> Host starts game
    await guest.click('#btnReady');
    await host.waitForSelector('#btnStart:not([disabled])');
    await host.click('#btnStart');
    await host.waitForSelector('#view-game:not(.hidden)');
    await guest.waitForSelector('#view-game:not(.hidden)');

    await host.screenshot({ path: path.join(OUT_DIR, 'r07-host-game-1366x768.png') });
    await guest.screenshot({ path: path.join(OUT_DIR, 'r07-guest-game-844x390.png') });
  } finally {
    await browser?.close();
    child.kill();
  }
});
