// pnpm sim [每格多少单] [--only A|B|C|D|E]：把验收表 A–E 打出来（docs/设计.md 里的数就是从这里抄的）。
import { NO_TOOLS, totalSink } from '@vault/kernel';
import { campaign, experimentAuction, experimentPolicy, experimentRead } from './play';
import type { Policy } from './bot';

const args = process.argv.slice(2);
const n = Number(args.find((a) => /^\d+$/.test(a)) ?? 1500);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1]!.toUpperCase() : '';
const want = (x: string): boolean => only === '' || only.includes(x);
const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const money = (x: number): string => `$${Math.round(x)}`;

if (want('A')) {
  console.log(`\n== A 读箱：开箱前估"箱里一共值多少"（每类 ${n} 只；误差 = 平均绝对误差 / 平均值）==`);
  console.log('类别            平均值   不读(按均价)  读四下   相关系数 | 下面还有一格：基线 → 读 | 只用一个动作：掂 / 摇 / 倾 / 敲底');
  for (const r of experimentRead(n)) {
    console.log(`${r.group.padEnd(10)} ${money(r.meanValue).padStart(8)}   ${pct(r.errPrior).padStart(7)}     ${pct(r.errRead).padStart(6)}    ${r.corr.toFixed(2)}   |   ${pct(r.deeperBase)} → ${pct(r.deeperRead)}     |  ${pct(r.single.heft!)} / ${pct(r.single.shake!)} / ${pct(r.single.tiltL!)} / ${pct(r.single.knockBottom!)}`);
  }
  console.log('带着听诊器（动静放大一倍）：读四下的误差 / 下面还有一格');
  for (const r of experimentRead(n, 11, { ...NO_TOOLS, scope: true })) console.log(`${r.group.padEnd(10)} ${pct(r.errRead).padStart(6)}   /   ${pct(r.deeperRead)}`);
}

if (want('B')) {
  console.log(`\n== B 盲拍（第二幕，${n} 场；拍下之后都由同一个会开箱的机器人去开）==`);
  console.log('出价的规矩                      拍下率   成交价/真值   每场净赚   每次拍下净赚   拍下后亏钱的比例');
  for (const r of experimentAuction(n)) {
    console.log(`${r.bidder.padEnd(22)} ${pct(r.winRate).padStart(7)}    ${r.priceRatio.toFixed(2)}      ${money(r.perLot).padStart(8)}    ${money(r.perWin).padStart(8)}        ${pct(r.lossShare)}`);
  }
}

const READ: Policy = { depth: 'read', door: 'react', read: true };
if (want('C')) {
  console.log(`\n== C 门外（每格 ${n} 单；都是"读了再定"撬不撬）==`);
  console.log('类别        对门外的态度            被破门   每单净赚   开到几层   用时(秒)   拖到换班');
  for (const [g, kind, act] of [['夜活·第二幕', 'site', 2], ['黑箱·第三幕', 'black', 3]] as const) {
    for (const [name, door] of [['脚步一响就松手', 'react'], ['不管，照钻照撬', 'hold'], ['全程只用静音工具', 'quiet']] as const) {
      const r = experimentPolicy(g, kind, act, name, { ...READ, door }, n);
      console.log(`${g.padEnd(8)} ${name.padEnd(14)} ${pct(r.bust).padStart(8)}  ${money(r.net).padStart(8)}     ${r.layers.toFixed(2)}      ${r.seconds.toFixed(0).padStart(4)}      ${pct(r.timeout)}`);
    }
  }
}

if (want('D')) {
  console.log(`\n== D 往下撬（每格 ${n} 单；门外一律"脚步一响就松手"）==`);
  console.log('类别        规矩            每单净赚   开到几层   被破门');
  for (const [g, kind, act] of [['委托·第一幕', 'commission', 1], ['盲拍箱·第二幕', 'auction', 2], ['夜活·第二幕', 'site', 2], ['黑箱·第三幕', 'black', 3]] as const) {
    for (const [name, depth] of [['只拿第一层', 'stop1'], ['一路撬到底', 'bottom'], ['读了再定', 'read']] as const) {
      const r = experimentPolicy(g, kind, act, name, { depth, door: 'react', read: depth === 'read' }, n);
      console.log(`${g.padEnd(9)} ${name.padEnd(8)} ${money(r.net).padStart(10)}     ${r.layers.toFixed(2)}     ${pct(r.bust)}`);
    }
  }
}

if (want('E')) {
  console.log(`\n== E 整条线（会读、会反应的机器人；全部升级一共 ${money(totalSink())}）==`);
  for (const seed of [1, 2, 3]) {
    const c = campaign(seed);
    console.log(`种子 ${seed}：第二幕在第 ${c.act2At} 单，第三幕在第 ${c.act3At} 单，全部买齐在第 ${c.allAt} 单（${c.hours.toFixed(1)} 小时的手上功夫），被破门 ${c.busts} 次，暗墙 ${c.wall} 件`);
    console.log('  买：' + c.bought.map((b) => `${b.id}${b.level > 1 ? b.level : ''}@${b.job}`).join('  '));
    console.log('  存款：' + c.curve.map((p) => `${p.job}:${money(p.cash)}`).join('  '));
    console.log('  各类活：' + Object.entries(c.byKind).map(([k, v]) => `${k} ${v.n} 单，单均 ${money(v.net / v.n)}`).join('；'));
  }
}
