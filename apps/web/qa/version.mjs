// 版本号的自检（引擎的 tools/buildinfo）：页面上有 window.__BUILD__、角上有版本角标、点一下复制的是完整的版本号、
// 点它不会点到游戏里的东西、?bare=1 时角标不显示；/build.json 取得到，和页面里的是同一版。
// 接单板和一单开着的黑活（?bench=3）各截一张图（看角标压没压到界面），截图在 apps/web/qa/out/。
// 用法：node apps/web/qa/version.mjs [--headed]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { appRoot, sleep, start } from './lib.mjs';

const round = JSON.parse(readFileSync(join(appRoot, '..', '..', 'package.json'), 'utf8')).round;
const q = await start({ headed: process.argv.includes('--headed') });
const { page } = q;
let failed = false;

const badge = () =>
  page.evaluate(() => {
    const el = document.querySelector('[data-build-badge]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const cx = r.x + r.width / 2;
    const cy = r.y + r.height / 2;
    return { text: el.textContent, id: el.dataset.buildBadge, x: r.x, y: r.y, w: r.width, h: r.height, onTop: document.elementFromPoint(cx, cy) === el };
  });
/** 点角标前后对一下的状态：哪一屏、弹窗、钱、这一单走到哪 */
const snapshot = async () => {
  const s = await q.state();
  return JSON.stringify([s.screen, s.modal, s.cash, s.phase, s.layer, s.tableCount, s.probes, s.covers]);
};
/** 用真的鼠标点角标，返回剪贴板里的东西 */
async function clickBadge(bd) {
  await page.mouse.click(bd.x + bd.w / 2, bd.y + bd.h / 2);
  await sleep(300);
  return page.evaluate(() => navigator.clipboard.readText().catch((e) => `读不了剪贴板：${e.message}`));
}

try {
  await page.browser().defaultBrowserContext().overridePermissions(q.base, ['clipboard-read', 'clipboard-write']);
  await q.open('fresh=1&mute=1&seed=7');
  const b = await page.evaluate(() => window.__BUILD__ ?? null);
  q.check(`window.__BUILD__ 在，轮次是 package.json 里的 ${round}`, b !== null && b.round === round, JSON.stringify(b));
  const json = await page.evaluate(async () => {
    const r = await fetch(`build.json?t=${Date.now()}`, { cache: 'no-store' });
    return r.ok ? r.json() : null;
  });
  q.check('/build.json 取得到，和页面里的是同一版', json !== null && json.id === b.id, json?.id);
  let bd = await badge();
  q.check('角上有版本角标，显示的是版本号', bd !== null && bd.text === b.label && bd.id === b.id, bd?.text);
  q.check('角标在最上面（点得到）', bd?.onTop === true);
  await q.shot('version-board');

  // 接单板：点角标
  let before = await snapshot();
  let clip = await clickBadge(bd);
  q.check('点角标，剪贴板里是完整的版本号', clip === b.id, clip);
  q.check('角标上显示「已复制」', ((await badge())?.text ?? '').includes('已复制'));
  let after = await snapshot();
  q.check('接单板上点角标没有点到游戏里的东西', after === before, `${before} → ${after}`);

  // 一单开着的黑活：再点一次
  await q.open('fresh=1&mute=1&seed=7&bench=3');
  bd = await badge();
  await q.shot('version-bench');
  before = await snapshot();
  q.check('黑活开着（?bench=3）', JSON.parse(before)[0] === 'bench', before);
  clip = await clickBadge(bd);
  q.check('工作台上点角标也复制了版本号', clip === b.id && ((await badge())?.text ?? '').includes('已复制'), clip);
  after = await snapshot();
  q.check('工作台上点角标没有点到游戏里的东西', after === before, `${before} → ${after}`);

  await q.open('fresh=1&mute=1&seed=7&bare=1');
  q.check('?bare=1：角标不显示，window.__BUILD__ 照样在', (await badge()) === null && (await page.evaluate(() => window.__BUILD__?.id)) === b.id);
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  for (const l of q.log) console.log(l);
  for (const p of q.problems) console.log(p);
  failed ||= q.log.some((l) => l.startsWith('✗')) || q.problems.length > 0;
  await q.close();
}
console.log(failed ? '\n没通过' : '\n通过');
process.exit(failed ? 1 : 0);
