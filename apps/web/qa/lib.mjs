// 自检脚本共用的那一套：起 Vite、无头 Chrome（开着 WebGPU）打开游戏，给一组"照着真人操作"的小函数。
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { createServer } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
export const appRoot = resolve(here, '..');
export const outDir = join(here, 'out');

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH');
  return found;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function start({ width = 1600, height = 900, headed = false } = {}) {
  mkdirSync(outDir, { recursive: true });
  const server = await createServer({ root: appRoot, logLevel: 'error', server: { port: 0, host: '127.0.0.1' } });
  await server.listen();
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  const browser = await puppeteer.launch({
    executablePath: findBrowser(),
    headless: !headed,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--use-angle=d3d11', '--disable-gpu-sandbox', '--autoplay-policy=no-user-gesture-required', `--window-size=${width},${height}`],
    defaultViewport: { width, height, deviceScaleFactor: 1 },
  });
  const log = [];
  const problems = [];
  const shots = [];
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`[console.error] ${m.text()}`);
  });
  page.on('pageerror', (e) => problems.push(`[pageerror] ${e.message}`));

  const q = {
    page,
    base,
    log,
    problems,
    shots,
    async open(query = 'fresh=1&mute=1&seed=7') {
      await page.goto(`${base}/?${query}`, { waitUntil: 'load' });
      await page.waitForFunction(() => window.__ready === true || typeof window.__error === 'string', { timeout: 60000 });
      const err = await page.evaluate(() => window.__error ?? null);
      if (err) throw new Error(`游戏没起来：${err}`);
      await sleep(300);
    },
    state: () => page.evaluate(() => window.__game.state()),
    cheat: (fn, ...args) => page.evaluate((f, a) => window.__game.cheat[f](...a), fn, args),
    act: (name, arg) => page.evaluate((n, a) => window.__game.act(n, a), name, arg),
    async shot(name) {
      const file = join(outDir, `${name}.png`);
      await page.screenshot({ path: file });
      shots.push(file);
    },
    /** 用真的鼠标点界面上带 id 的控件 */
    async click(id, wait = 150) {
      const p = await page.evaluate((i) => window.__game.find(i), id);
      if (!p) throw new Error(`界面上没有 ${id}`);
      if (p.disabled) throw new Error(`${id} 是灰的`);
      await page.mouse.click(p.x + p.width / 2, p.y + p.height / 2);
      await sleep(wait);
    },
    /** 按住界面上的一个按钮若干毫秒（钻、撬、拧） */
    async holdButton(id, ms) {
      const p = await page.evaluate((i) => window.__game.find(i), id);
      if (!p) throw new Error(`界面上没有 ${id}`);
      await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
      await page.mouse.down();
      await sleep(ms);
      await page.mouse.up();
      await sleep(80);
    },
    async key(code, wait = 150) {
      await page.keyboard.press(code);
      await sleep(wait);
    },
    async holdKey(code, ms) {
      await page.keyboard.down(code);
      await sleep(ms);
      await page.keyboard.up(code);
      await sleep(60);
    },
    /** 按住一个键，直到状态满足条件（或者超时） */
    async holdKeyUntil(code, pred, timeout = 30000) {
      await page.keyboard.down(code);
      try {
        await page.waitForFunction(pred, { timeout, polling: 50 });
      } finally {
        await page.keyboard.up(code);
      }
      await sleep(80);
    },
    async clickAt(x, y, wait = 150) {
      await page.mouse.click(x, y);
      await sleep(wait);
    },
    waitFor: (pred, timeout = 30000, arg) => page.waitForFunction(pred, { timeout, polling: 50 }, arg),
    check(what, ok, detail = '') {
      log.push(`${ok ? '✓' : '✗'} ${what}${detail ? `  (${detail})` : ''}`);
      if (!ok) problems.push(what + (detail ? `: ${detail}` : ''));
    },
    async close() {
      await browser.close();
      await server.close();
    },
  };
  return q;
}
