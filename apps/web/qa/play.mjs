// 整套流程的自检：起 Vite、无头 Chrome 打开游戏，照着真人的操作走（鼠标点界面上的按钮和台面上的东西、键盘按住钻和撬）：
//   A 委托：读箱（探查）→ 静音开转盘锁 → 掀布 → 一件件拿 → 再敲箱底 → 拧开底板 → 交活 → 结算
//   B 夜活：电钻开锁，巡逻来了松手、走了再钻；水银开关稳住；见好就收
//   C 染料弹：一只剪对、一只剪错；死栓卡死后热切割；撬到实心底
//   D 被破门：人在门口还撬
//   E 盲拍：拍下一只、放掉一只
//   F 工坊买东西、暗墙、帮助、频谱仪和 X 光
// 每一步对一下状态（window.__game.state()），关键画面截图到 apps/web/qa/out/。
// 箱子用调试接口指定（cheat.start）：只为了让每种机关每次都出现；操作本身走的是真实的输入。
// 用法：node apps/web/qa/play.mjs [--headed] [--size 1600x900] [--lang zh|en]
import { sleep, start } from './lib.mjs';

const argv = process.argv.slice(2);
const sizeArg = argv.includes('--size') ? argv[argv.indexOf('--size') + 1] : '1600x900';
const langArg = argv.includes('--lang') ? argv[argv.indexOf('--lang') + 1] : '';
const [width, height] = sizeArg.split('x').map(Number);
const q = await start({ width, height, headed: argv.includes('--headed') });
const st = () => q.state();
const phase = async () => (await st()).phase;

/** 用鼠标点台面上的东西：这一层看得见的每一件 */
async function collectAllByMouse() {
  for (let guard = 0; guard < 12; guard++) {
    const items = await q.page.evaluate(() => window.__game.items());
    if (items.length === 0) break;
    await q.clickAt(items[0].x, items[0].y, 260);
  }
}
/** 用鼠标点两块绒布 */
async function peelByMouse() {
  for (const sx of [-0.14, 0.14]) {
    const s = await st();
    const y = [0.155, 0.095, 0.04][s.layer] + 0.07;
    const p = await q.page.evaluate((x, yy) => window.__game.screenOf(x, yy, 0), sx, y);
    await q.clickAt(p.x, p.y, 450);
  }
}
async function drillOpen() {
  await q.key('Space', 200);
  await q.holdKeyUntil('KeyF', () => window.__game.state().phase !== 'lock');
  await sleep(500);
}
async function lootLayer() {
  await q.key('Space', 380);
  for (let i = 0; i < 12; i++) await q.key('Space', 170);
  await sleep(300);
}
/** 按住一个键拆底板，门口有人就松手 */
async function plateWith(code, careful = true) {
  await q.key('KeyX', 200);
  for (let guard = 0; guard < 1500; guard++) {
    const s = await st();
    if (s.phase !== 'plate') break;
    const danger = careful && (s.door === 'approach' || s.door === 'listen');
    if (danger) await q.page.keyboard.up(code);
    else await q.page.keyboard.down(code);
    await sleep(60);
  }
  await q.page.keyboard.up(code);
  await sleep(300);
}

/** 等门外没人了，再叫一趟巡逻来，等到它走到这个阶段 */
async function freshPatrol(until) {
  await q.waitFor(() => window.__game.state().door === 'away');
  await q.cheat('patrol');
  await q.waitFor((u) => window.__game.state().door === u, 30000, until);
}

let exitCode = 0;
try {
  await q.open(`fresh=1&mute=1&seed=7${langArg ? `&lang=${langArg}` : ''}`);
  let s = await st();
  q.check('开在接单板上', s.screen === 'board' && s.cash === 300);
  await q.shot('01-board');

  // ── A 委托 ──
  await q.cheat('start', { kind: 'commission', act: 1, seed: 12, layers: 2, traps: [null, null], lock: 'dial', noDecoy: true, fee: 200 });
  await sleep(500);
  await q.shot('02-sealed');
  for (const [code, name] of [['KeyS', 'heft'], ['KeyE', 'shake'], ['KeyD', 'tiltR'], ['KeyQ', 'knockSide'], ['KeyW', 'knockBottom']]) {
    await q.key(code, name === 'tiltR' ? 800 : 500);
    if (name === 'tiltR' || name === 'shake' || name === 'knockBottom') await q.shot(`03-probe-${name}`);
    await q.waitFor(() => window.__game.find('probe-heft')?.disabled === false);
  }
  s = await st();
  q.check('五次探查都做了，掂出了总重', s.probes === 5 && s.weight > 2, `probes=${s.probes} weight=${s.weight}`);
  await q.click('btn-lock');
  q.check('点"动锁"进了开锁', (await phase()) === 'lock');
  // 转盘：按住 D 转（脚本直接转到卡位上），停一下落位
  for (let g = 0; g < 3; g++) {
    await q.holdKey('KeyD', 180);
    await q.cheat('dialToGate');
    await sleep(700);
    if (g === 0) await q.shot('04-dial');
  }
  s = await st();
  q.check('三道落位，锁静音打开', s.phase === 'loot' && s.layer === 0, `phase=${s.phase}`);
  await sleep(700);
  await q.shot('05-open-covered');
  await peelByMouse();
  await q.shot('06-peeled');
  await collectAllByMouse();
  s = await st();
  q.check('用鼠标把第一层拿空了', s.tableCount >= 2 && s.table > 0, `count=${s.tableCount} table=${s.table}`);
  await q.shot('07-layer1-done');
  await q.key('KeyW', 1500);
  await q.shot('08-reknock');
  await q.key('KeyX', 200);
  q.check('"往下撬"进了拆底板', (await phase()) === 'plate');
  await q.holdKey('KeyG', 1200);
  await q.shot('09-unscrew');
  await q.holdKeyUntil('KeyG', () => window.__game.state().phase !== 'plate', 60000);
  s = await st();
  q.check('拧开底板到了第二层', s.layer === 1 && s.phase === 'loot', `layer=${s.layer} phase=${s.phase}`);
  await sleep(600);
  await q.shot('10-layer2-covered');
  await lootLayer();
  s = await st();
  if (s.secret !== null) {
    await q.shot('11-secret');
    await q.click('btn-declare');
    await lootLayer();
  }
  await q.shot('12-layer2-done');
  await q.click('btn-cash', 900);
  s = await st();
  q.check('交活，出结算', s.screen === 'settle' && s.settlement.total > 200, `total=${s.settlement?.total}`);
  await q.shot('13-settle-commission');
  await q.click('btn-home');
  s = await st();
  q.check('回到接单板，钱到账', s.screen === 'board' && s.cash > 500, `cash=${s.cash}`);

  // ── B 夜活：电钻、巡逻、水银开关 ──
  await q.cheat('setAct', 2);
  await q.cheat('start', { kind: 'site', act: 2, seed: 31, layers: 2, traps: [null, 'mercury'], lock: 'pins', noDecoy: true });
  await q.cheat('clock', 240);
  await sleep(500);
  await q.key('Space', 200);
  await q.page.keyboard.down('KeyF');
  await sleep(900);
  await q.shot('20-drilling');
  await freshPatrol('approach');
  await sleep(350);
  await q.page.keyboard.up('KeyF');
  await sleep(500);
  await q.shot('21-approach');
  await q.waitFor(() => window.__game.state().door === 'listen');
  await sleep(700);
  await q.shot('22-listen');
  await q.waitFor(() => window.__game.state().door === 'away' || window.__game.state().door === 'leave');
  s = await st();
  q.check('脚步响了就松手：没被听见', s.alert === 0 && s.outcome === null, `alert=${s.alert}`);
  await q.holdKeyUntil('KeyF', () => window.__game.state().phase !== 'lock');
  await sleep(600);
  await lootLayer();
  await q.shot('23-site-loot');
  await plateWith('KeyG');
  s = await st();
  q.check('拧开底板，遇到水银开关', s.phase === 'trap' && s.trap === 'mercury', `phase=${s.phase} trap=${s.trap}`);
  await q.shot('24-mercury');
  // 稳住水银珠：照它的位置按 A / D
  for (let guard = 0; guard < 400; guard++) {
    const j = await q.page.evaluate(() => {
      const job = window.__game.job();
      return job.trap && job.trap.kind === 'mercury' ? job.trap.pos + job.trap.vel * 0.35 : null;
    });
    if (j === null) break;
    await q.page.keyboard[j > 0.04 ? 'down' : 'up']('KeyA');
    await q.page.keyboard[j < -0.04 ? 'down' : 'up']('KeyD');
    await sleep(40);
  }
  await q.page.keyboard.up('KeyA');
  await q.page.keyboard.up('KeyD');
  s = await st();
  q.check('稳住了水银珠，开到第二层', s.layer === 1 && s.phase === 'loot', `layer=${s.layer}`);
  await sleep(500);
  await lootLayer();
  const before = (await st()).cash;
  await q.key('Enter', 900);
  s = await st();
  q.check('见好就收：九折销赃到账', s.screen === 'settle' && s.settlement.outcome === 'cashed' && s.cash > before, `total=${s.settlement?.total}`);
  await q.shot('25-settle-site');
  await q.key('Enter', 300);

  // ── C 染料弹：剪对 ──
  await q.cheat('start', { kind: 'auction', act: 2, seed: 44, layers: 2, traps: [null, 'dye'], lock: 'pins', noDecoy: true });
  await sleep(400);
  await drillOpen();
  await lootLayer();
  await plateWith('KeyG', false);
  s = await st();
  q.check('底板下面是染料弹', s.phase === 'trap' && s.trap === 'dye');
  await q.key('Digit1', 1600);
  await q.shot('30-dye-listen');
  await q.key('Digit2', 1400);
  await q.key('Digit3', 1400);
  const live = await q.page.evaluate(() => window.__game.job().box.layers[1].liveWire);
  await q.click(`cut-${live}`, 600);
  s = await st();
  q.check('剪对了：开到第二层', s.layer === 1 && s.phase === 'loot');
  await q.shot('31-dye-safe');
  await q.act('cash');
  await sleep(700);
  await q.key('Enter', 300);
  // 剪错 + 死栓
  await q.cheat('start', { kind: 'auction', act: 2, seed: 45, layers: 3, traps: [null, 'dye', 'relocker'], lock: 'pins', noDecoy: true });
  await sleep(400);
  await drillOpen();
  await lootLayer();
  const table0 = (await st()).table;
  await plateWith('KeyF', false);
  const live2 = await q.page.evaluate(() => window.__game.job().box.layers[1].liveWire);
  await q.key(['KeyZ', 'KeyX', 'KeyC'][(live2 + 1) % 3], 250);
  await q.shot('32-dye-blast');
  s = await st();
  q.check('剪错了：桌上的东西折了价，但照样开到第二层', s.table < table0 && s.layer === 1, `table ${table0} → ${s.table}`);
  await sleep(900);
  await lootLayer();
  await q.shot('33-stained');
  await plateWith('KeyF', false);
  s = await st();
  q.check('钻过锁又撬底板：死栓卡死', s.phase === 'jam');
  await q.shot('34-jam');
  const cash0 = s.cash;
  await q.holdButton('btn-torch', 900);
  await q.shot('35-torch');
  await q.holdKeyUntil('KeyF', () => window.__game.state().phase !== 'jam');
  s = await st();
  q.check('热切割切开了第三层', s.layer === 2);
  await sleep(500);
  await lootLayer();
  await q.shot('36-layer3');
  await q.act('cash');
  await sleep(700);
  s = await st();
  q.check('热切割的钱记在结算里', s.settlement.lines.some((l) => (l.label === '热切割' || l.label === 'Thermal Cut') && l.amount < 0) && s.cash !== cash0);
  await q.key('Enter', 300);

  // 实心底
  await q.cheat('start', { kind: 'commission', act: 1, seed: 3, layers: 1, lock: 'pins', fee: 200 });
  await sleep(300);
  await drillOpen();
  await lootLayer();
  await plateWith('KeyF', false);
  await q.shot('37-solid');
  await q.act('cash');
  await sleep(700);
  s = await st();
  q.check('撬了实心箱底：赔钱', s.settlement.lines.some((l) => l.label.includes('实心') || l.label.includes('Solid Base')));
  await q.key('Enter', 300);

  // ── D 被破门 ──
  await q.cheat('cash', 5000);
  const cashBefore = (await st()).cash;
  await q.cheat('start', { kind: 'black', act: 3, seed: 9, layers: 2, traps: [null, null], lock: 'pins', noDecoy: true });
  await q.cheat('clock', 240);
  await sleep(400);
  await drillOpen();
  await lootLayer();
  await q.key('KeyX', 200);
  await freshPatrol('listen');
  await q.page.keyboard.down('KeyF');
  await sleep(450);
  await q.shot('40-heard');
  await q.waitFor(() => window.__game.state().outcome === 'busted' || window.__game.state().phase !== 'plate', 15000);
  await q.page.keyboard.up('KeyF');
  s = await st();
  q.check('人在门口还撬：被破门', s.outcome === 'busted', `outcome=${s.outcome} alert=${s.alert}`);
  await sleep(500);
  await q.shot('41-bust');
  await q.waitFor(() => window.__game.state().screen === 'settle');
  s = await st();
  q.check('破门只丢这一箱和打点费', s.settlement.outcome === 'busted' && s.cash === cashBefore - 1400, `cash ${cashBefore} → ${s.cash}`);
  await q.shot('42-settle-bust');
  await q.key('Enter', 300);

  // ── E 盲拍 ──
  await q.cheat('cash', 60000);
  await q.cheat('setAct', 2);
  // 做一单让板子刷新成第二幕的
  await q.cheat('start', { kind: 'commission', act: 1, seed: 2, layers: 1, lock: 'pins' });
  await sleep(200);
  await drillOpen();
  await q.act('cash');
  await sleep(700);
  await q.key('Enter', 400);
  const idx = await q.page.evaluate(() => window.__game.meta().offers.findIndex((o) => o.kind === 'auction'));
  q.check('第二幕的板上有盲拍', idx >= 0);
  await q.shot('50-board-act2');
  await q.click(`take-${idx}`, 600);
  await q.key('KeyE', 2200);
  await q.key('KeyW', 1500);
  await q.shot('51-auction-inspect');
  s = await st();
  q.check('验货次数在扣；没拍下不能开锁', s.probesLeft === 2 && (await q.act('lock')) === false, `left=${s.probesLeft}`);
  for (let guard = 0; guard < 120; guard++) {
    s = await st();
    if (s.auction !== 'open') break;
    if (s.leader !== -1) await q.key('KeyB', 250);
    else await sleep(250);
    if (guard === 3) await q.shot('52-auction-bidding');
  }
  s = await st();
  q.check('一路加价拍下来了，钱付了', s.auction === 'won' && s.probesLeft === null, `auction=${s.auction}`);
  await sleep(500);
  await q.shot('53-auction-won');
  await drillOpen();
  await lootLayer();
  await q.act('cash');
  await sleep(700);
  await q.shot('54-settle-auction');
  await q.key('Enter', 400);
  const idx2 = await q.page.evaluate(() => window.__game.meta().offers.findIndex((o) => o.kind === 'auction'));
  await q.click(`take-${idx2}`, 500);
  const cash1 = (await st()).cash;
  await q.click('btn-pass', 500);
  s = await st();
  q.check('放掉一只：没花钱', s.screen === 'settle' && s.cash === cash1);
  await q.key('Enter', 300);

  // ── F 工坊、暗墙、帮助 ──
  await q.click('btn-shop', 300);
  await q.shot('60-shop');
  const c0 = (await st()).cash;
  await q.click('buy-scope', 300);
  s = await st();
  q.check('买了听诊器', s.cash === c0 - 900 && (await q.page.evaluate(() => window.__game.meta().up.scope)) === 1);
  await q.click('buy-spectrum', 300);
  await q.key('Escape', 300);
  await q.click('btn-wall', 300);
  await q.shot('61-wall');
  await q.key('Escape', 300);
  await q.key('KeyH', 300);
  await q.shot('62-help');
  await q.key('Escape', 300);
  // 带着频谱仪和 X 光看一只箱子
  await q.cheat('give', 'xray');
  await q.cheat('start', { kind: 'black', act: 3, seed: 77, layers: 3, traps: [null, 'dye', 'mercury'], noDecoy: true });
  await q.cheat('clock', 240);
  await sleep(300);
  await q.key('KeyE', 900);
  await q.key('Tab', 300);
  await q.shot('63-spectrum-xray');
  s = await st();
  q.check('带着 X 光和频谱仪进了黑箱', s.kind === 'black' && s.probes === 1);
} catch (e) {
  exitCode = 1;
  q.problems.push(String(e?.stack ?? e));
  try {
    await q.shot('99-failure');
    console.log('失败时的状态：', JSON.stringify(await st()).slice(0, 900));
  } catch {
    // 页面已经没了
  }
} finally {
  for (const l of q.log) console.log(l);
  if (q.problems.length > 0) {
    exitCode = 1;
    console.log('\n问题：');
    for (const p of q.problems) console.log('  ' + p);
  } else console.log(`\n全部通过（${width}×${height}）。截图 ${q.shots.length} 张在 apps/web/qa/out/`);
  await q.close();
  process.exit(exitCode);
}
