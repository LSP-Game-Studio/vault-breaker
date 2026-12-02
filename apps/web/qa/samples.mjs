// 生成的音效接没接上：开着声音打开游戏，做一单，看读进来几条、放过几次。
import { sleep, start } from './lib.mjs';
const q = await start({ width: 1280, height: 720 });
let exit = 0;
try {
  await q.open('fresh=1&seed=7');
  await q.cheat('start', { kind: 'site', act: 2, seed: 31, layers: 1, lock: 'pins' });
  await q.key('KeyE', 600);
  await q.waitFor(() => (window.__sound?.loaded.length ?? 0) > 0, 20000);
  const loaded = await q.page.evaluate(() => window.__sound.loaded);
  await q.key('Space', 200);
  await q.holdKeyUntil('KeyF', () => window.__game.state().phase !== 'lock');
  await sleep(400);
  for (let i = 0; i < 8; i++) await q.key('Space', 200);
  await q.cheat('patrol');
  await sleep(2500);
  const played = await q.page.evaluate(() => window.__sound.samplesPlayed);
  console.log(`读进来 ${loaded.length} 个名字：${loaded.join(' ')}`);
  console.log(`放过 ${played} 次生成的音效`);
  if (loaded.length < 10 || played < 3) exit = 1;
  if (q.problems.length > 0) {
    console.log(q.problems.join('\n'));
    exit = 1;
  }
} catch (e) {
  console.error(e);
  exit = 1;
} finally {
  await q.close();
  process.exit(exit);
}
