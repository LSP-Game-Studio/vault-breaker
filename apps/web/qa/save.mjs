// 存档：从接单板真接一单（不用调试接口造箱子）、做完、回接单板，刷新页面，账还在。
import { sleep, start } from './lib.mjs';
const q = await start({ width: 1280, height: 720 });
let exit = 0;
try {
  await q.open('mute=1&seed=11');
  let s = await q.state();
  q.check('新档：接单板、$300', s.screen === 'board' && s.cash === 300 && s.jobs === 0);
  await q.click('take-0', 500);
  s = await q.state();
  q.check('从板上接了一单委托', s.screen === 'bench' && s.kind === 'commission' && s.phase === 'sealed');
  await q.key('KeyS', 1700);
  await q.key('Space', 200);
  await q.holdKeyUntil('KeyF', () => window.__game.state().phase !== 'lock');
  await sleep(500);
  for (let i = 0; i < 12; i++) await q.key('Space', 180);
  await q.key('Enter', 900);
  s = await q.state();
  q.check('交活、结算', s.screen === 'settle' && s.settlement.total !== 0, `total=${s.settlement?.total}`);
  await q.key('Enter', 300);
  const cash = (await q.state()).cash;
  await q.page.reload({ waitUntil: 'load' });
  await q.page.waitForFunction(() => window.__ready === true, { timeout: 60000 });
  await sleep(300);
  s = await q.state();
  q.check('刷新之后账还在', s.cash === cash && s.jobs === 1, `cash ${cash} → ${s.cash} jobs=${s.jobs}`);
} catch (e) {
  q.problems.push(String(e?.stack ?? e));
} finally {
  for (const l of q.log) console.log(l);
  if (q.problems.length > 0) {
    exit = 1;
    console.log('问题：\n  ' + q.problems.join('\n  '));
  } else console.log('存档没问题。');
  await q.close();
  process.exit(exit);
}
