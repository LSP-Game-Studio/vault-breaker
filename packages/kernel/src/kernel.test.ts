import { describe, expect, it } from 'vitest';
import {
  ACT,
  NO_TOOLS,
  RENT_EVERY,
  TUNE,
  balance,
  beginPlate,
  buyUpgrade,
  canClaim,
  cashOut,
  collect,
  createAuction,
  createJob,
  createMeta,
  createRng,
  cutWire,
  dialNear,
  dialTurn,
  doProbe,
  fullValue,
  generateBox,
  hoverWire,
  peel,
  pinPos,
  pinSet,
  playerRaise,
  probe,
  rivalTurn,
  runAuction,
  setHold,
  settle,
  settleVibe,
  startLock,
  tableValue,
  takeOffer,
  tick,
  wireBase,
} from './index';
import type { Box, BoxSpec, Job, Offer, Tools, TrapKind } from './index';

const DT = 1 / 30;

function box(seed: number, spec: Partial<BoxSpec> = {}): Box {
  return generateBox(createRng(seed), { kind: 'commission', act: 1, ...spec });
}

function run(job: Job, seconds: number): void {
  for (let t = 0; t < seconds && job.phase !== 'ended'; t += DT) tick(job, DT);
}

/** 用电钻开锁、掀布、拿光这一层 */
function openAndLoot(job: Job): void {
  if (job.phase === 'sealed') {
    startLock(job);
    setHold(job, 'drill');
    run(job, TUNE.drillSeconds + 0.5);
  }
  peel(job, 0);
  peel(job, 1);
  for (const it of job.box.layers[job.layer]!.items) if (!it.collected) collect(job, it.id);
}

function plate(job: Job, how: 'pry' | 'unscrew'): void {
  beginPlate(job);
  setHold(job, how);
  for (let g = 0; g < 3000 && job.phase === 'plate'; g++) tick(job, DT);
}

function jobWith(traps: (TrapKind | null)[], kind: BoxSpec['kind'] = 'auction', tools: Tools = NO_TOOLS, seed = 7): Job {
  const b = box(seed, { kind, act: 2, layers: traps.length, traps, noDecoy: true });
  return createJob(b, createRng(seed + 1), { tools });
}

describe('箱子', () => {
  it('同一个种子生成同一只箱子', () => {
    expect(JSON.stringify(box(42).layers)).toBe(JSON.stringify(box(42).layers));
  });
  it('往下每一层更值钱（平均）', () => {
    let l0 = 0;
    let l1 = 0;
    for (let s = 1; s <= 300; s++) {
      const b = box(s, { layers: 2, noDecoy: true });
      l0 += b.layers[0]!.items.reduce((a, i) => a + i.base, 0);
      l1 += b.layers[1]!.items.filter((i) => !i.secret).reduce((a, i) => a + i.base, 0);
    }
    expect(l1 / l0).toBeGreaterThan(1.3);
    expect(l1 / l0).toBeLessThan(4);
  });
});

describe('读箱', () => {
  const only = (mat: 'coin' | 'cash' | 'glass' | 'bullion' | 'liquid', padding = 0): Box => {
    const b = box(3, { layers: 1 });
    b.shell = 'wood';
    b.layers[0]!.padding = padding;
    for (const it of b.layers[0]!.items) {
      it.mat = mat;
      it.mass = mat === 'bullion' ? 3 : 0.5;
      it.pieces = mat === 'coin' ? 4 : 1;
      it.loose = 0.8 * (1 - padding);
      it.fragile = mat === 'glass';
    }
    return b;
  };
  const ctx = { scope: false, openLayer: -1 };
  it('倾斜：纸钞不滑、一点声音没有；金币会撞好几下', () => {
    expect(probe(only('cash'), 'tiltL', ctx, createRng(1)).events.filter((e) => e.kind === 'impact')).toHaveLength(0);
    expect(probe(only('coin'), 'tiltL', ctx, createRng(1)).events.filter((e) => e.kind === 'impact').length).toBeGreaterThan(4);
  });
  it('摇：纸钞也听得见，但比金币闷得多', () => {
    const loud = (b: Box): number => Math.max(0, ...probe(b, 'shake', ctx, createRng(1)).events.map((e) => e.gain));
    expect(loud(only('cash'))).toBeGreaterThan(0.05);
    expect(loud(only('coin'))).toBeGreaterThan(loud(only('cash')) * 1.5);
  });
  it('垫得严实的东西几乎不响；听诊器把动静放大', () => {
    const sum = (b: Box, scope: boolean): number => probe(b, 'shake', { scope, openLayer: -1 }, createRng(1)).events.reduce((a, e) => a + e.gain, 0);
    expect(sum(only('coin', 0.75), false)).toBeLessThan(sum(only('coin'), false) * 0.3);
    expect(sum(only('coin', 0.75), true)).toBeGreaterThan(sum(only('coin', 0.75), false));
  });
  it('金砖倾斜时重心偏得多、而且来得晚', () => {
    const tr = probe(only('bullion'), 'tiltR', ctx, createRng(1));
    const peak = Math.max(...tr.shift);
    expect(peak).toBeGreaterThan(0.1);
    expect(tr.shift.findIndex((x) => x > peak * 0.5) * 0.05).toBeGreaterThan(0.4);
  });
  it('敲箱底：有暗格时回声平均更强，但不是每次都分得清', () => {
    let with1 = 0;
    let without = 0;
    let overlap = 0;
    for (let s = 1; s <= 400; s++) {
      const g = (layers: number): number => probe(box(s, { layers }), 'knockBottom', ctx, createRng(s)).events.find((e) => e.kind === 'cavity')?.gain ?? 0;
      const a = g(2);
      const b = g(1);
      with1 += a;
      without += b;
      if (b >= a) overlap++;
    }
    expect(with1).toBeGreaterThan(without * 2);
    expect(overlap).toBeGreaterThan(8);
  });
  it('掂分量带误差；探查不报材质名字以外的任何"答案"', () => {
    const b = box(9);
    const w1 = probe(b, 'heft', ctx, createRng(1)).weight!;
    const w2 = probe(b, 'heft', ctx, createRng(2)).weight!;
    expect(w1).not.toBe(w2);
    expect(Math.abs(w1 - w2) / w1).toBeLessThan(0.3);
  });
  it('猛摇会把玻璃震裂，裂了只剩三成', () => {
    const b = only('glass');
    const before = b.layers[0]!.items[0]!.value;
    for (const it of b.layers[0]!.items) it.tol = 0.5;
    probe(b, 'shake', ctx, createRng(1));
    expect(settleVibe(b)).toHaveLength(0);
    probe(b, 'shake', ctx, createRng(1));
    expect(settleVibe(b).length).toBeGreaterThan(0);
    expect(b.layers[0]!.items[0]!.value).toBe(Math.round(before * TUNE.crackKeep));
  });
});

describe('开锁', () => {
  it('电钻：按住四秒半钻开，留下"钻过"的记号', () => {
    const job = jobWith([null]);
    startLock(job);
    setHold(job, 'drill');
    run(job, TUNE.drillSeconds - 0.3);
    expect(job.phase).toBe('lock');
    run(job, 0.6);
    expect(job.phase).toBe('loot');
    expect(job.lock.drilled).toBe(true);
    expect(job.stats.loud).toBeGreaterThan(4);
  });
  it('转盘：转到卡位上停一下就落一道，三道全落就开；不留记号', () => {
    const b = box(11, { layers: 1 });
    b.lock = 'dial';
    const job = createJob(b, createRng(5));
    startLock(job);
    for (let g = 0; g < TUNE.dialGates; g++) {
      const d = job.lock.dial;
      dialTurn(job, d.gates[d.index]! - d.angle);
      expect(dialNear(job)).toBe(1);
      run(job, TUNE.dialSettle + 0.1);
    }
    expect(job.phase).toBe('loot');
    expect(job.lock.drilled).toBe(false);
  });
  it('弹子：在缝里按下去才算；按歪了出声', () => {
    const b = box(12, { layers: 1 });
    b.lock = 'pins';
    const job = createJob(b, createRng(5));
    startLock(job);
    for (let g = 0; g < 20000 && Math.abs(pinPos(job, 0)) < 0.8; g++) tick(job, 0.01);
    expect(pinSet(job)).toBe(false);
    expect(job.noise).toBeGreaterThan(0.3);
    for (let g = 0; g < 20000 && Math.abs(pinPos(job, 0)) > 0.1; g++) tick(job, 0.005);
    expect(pinSet(job)).toBe(true);
    expect(job.lock.pins.index).toBe(1);
  });
});

describe('掏宝和往下撬', () => {
  it('盖着绒布的拿不了；掀开才拿得走，桌上的总值跟着涨', () => {
    const job = jobWith([null]);
    startLock(job);
    setHold(job, 'drill');
    run(job, 6);
    const it0 = job.box.layers[0]!.items[0]!;
    expect(() => collect(job, it0.id)).toThrow();
    peel(job, 0);
    peel(job, 1);
    collect(job, it0.id);
    expect(tableValue(job)).toBe(it0.value);
  });
  it('实心箱底：撬完才知道白忙', () => {
    const job = jobWith([null]);
    openAndLoot(job);
    plate(job, 'unscrew');
    expect(job.stats.solidPry).toBe(true);
    expect(job.phase).toBe('loot');
  });
  it('没机关的假底：拧开就是下一层', () => {
    const job = jobWith([null, null]);
    openAndLoot(job);
    plate(job, 'unscrew');
    expect(job.layer).toBe(1);
    expect(job.plate).toBeNull();
  });
  it('死栓：钻过锁再拆底板就卡死，热切割要花钱', () => {
    const job = jobWith([null, 'relocker']);
    openAndLoot(job);
    plate(job, 'unscrew');
    expect(job.phase).toBe('jam');
    setHold(job, 'torch');
    run(job, TUNE.torchSeconds + 0.5);
    expect(job.layer).toBe(1);
    expect(job.fees).toBe(ACT.torch[1]);
  });
  it('死栓：没钻过锁、底板也是拧开的，就什么事都没有', () => {
    const b = box(7, { kind: 'auction', act: 2, layers: 2, traps: [null, 'relocker'], noDecoy: true });
    b.lock = 'dial';
    const job = createJob(b, createRng(8));
    startLock(job);
    for (let g = 0; g < TUNE.dialGates; g++) {
      dialTurn(job, job.lock.dial.gates[job.lock.dial.index]! - job.lock.dial.angle);
      run(job, 0.5);
    }
    openAndLoot(job);
    plate(job, 'unscrew');
    expect(job.layer).toBe(1);
  });
  it('水银开关：撬棍一撬就响；拧开之后稳住水银珠就过', () => {
    const a = jobWith([null, 'mercury']);
    openAndLoot(a);
    plate(a, 'pry');
    expect(a.stats.tripped).toBe(1);
    expect(a.layer).toBe(1);
    const b = jobWith([null, 'mercury']);
    openAndLoot(b);
    plate(b, 'unscrew');
    expect(b.phase).toBe('trap');
    for (let g = 0; g < 2000 && b.phase === 'trap' && b.trap?.kind === 'mercury'; g++) {
      balance(b, -Math.sign(b.trap.pos + b.trap.vel * 0.35));
      tick(b, DT);
    }
    expect(b.stats.tripped).toBe(0);
    expect(b.layer).toBe(1);
  });
  it('染料弹：剪对了没事；剪错了这一层和桌上的都折价，隔离罩护住桌上的', () => {
    const a = jobWith([null, 'dye']);
    openAndLoot(a);
    plate(a, 'unscrew');
    expect(a.phase).toBe('trap');
    expect(cutWire(a, a.box.layers[1]!.liveWire)).toBe(true);
    expect(a.stats.blasts).toBe(0);
    const b = jobWith([null, 'dye']);
    openAndLoot(b);
    const before = tableValue(b);
    const below = fullValue(b.box) - before;
    plate(b, 'unscrew');
    expect(cutWire(b, (b.box.layers[1]!.liveWire + 1) % 3)).toBe(false);
    expect(tableValue(b)).toBeLessThan(before);
    expect(b.box.layers[1]!.items.reduce((s, i) => s + i.value, 0)).toBeLessThan(below);
    const c = jobWith([null, 'dye'], 'auction', { ...NO_TOOLS, hood: true });
    openAndLoot(c);
    const keep = tableValue(c);
    plate(c, 'unscrew');
    cutWire(c, (c.box.layers[1]!.liveWire + 1) % 3);
    expect(tableValue(c)).toBe(keep);
  });
  it('染料弹的线：有听诊器时火线一枝独秀，没有时别的线也会跳', () => {
    const job = jobWith([null, 'dye'], 'auction', { ...NO_TOOLS, scope: true });
    const l = job.box.layers[1]!;
    const dead = [0, 1, 2].filter((w) => w !== l.liveWire);
    expect(wireBase(job, l, l.liveWire)).toBeGreaterThan(Math.max(...dead.map((w) => wireBase(job, l, w))) + 0.6);
    openAndLoot(job);
    plate(job, 'unscrew');
    hoverWire(job, 0);
    run(job, 2);
    expect(job.events.filter((e) => e.t === 'pulse').length).toBeGreaterThanOrEqual(2);
  });
});

describe('门外', () => {
  const site = (): Job => jobWith([null, null], 'site');
  const until = (job: Job, phase: string): void => {
    for (let g = 0; g < 4000 && job.door!.phase !== phase && job.phase !== 'ended'; g++) tick(job, DT);
  };
  it('脚步响了就松手：人在门口听不见动静，警觉不涨', () => {
    const job = site();
    startLock(job);
    setHold(job, 'drill');
    job.lock.progress = -5;
    until(job, 'approach');
    run(job, 0.45);
    setHold(job, 'none');
    until(job, 'leave');
    expect(job.door!.alert).toBe(0);
    expect(job.outcome).toBeNull();
  });
  it('人在门口还在钻：一秒多就被破门，桌上的东西全丢', () => {
    const job = site();
    startLock(job);
    setHold(job, 'drill');
    job.lock.progress = -50;
    until(job, 'listen');
    run(job, 1.6);
    expect(job.outcome).toBe('busted');
  });
  it('岔子是攒着的：一次把人招来、警觉垫到一半，第二次直接破门', () => {
    const job = jobWith([null, 'mercury', 'mercury'], 'black');
    job.clock = 999;
    openAndLoot(job);
    until(job, 'away');
    plate(job, 'pry');
    expect(job.door!.alert).toBeGreaterThanOrEqual(0.5);
    expect(job.outcome).toBeNull();
    until(job, 'away');
    run(job, 20);
    expect(job.door!.alert).toBeGreaterThanOrEqual(0.5);
    peel(job, 0);
    peel(job, 1);
    for (const it of job.box.layers[1]!.items) collect(job, it.id);
    setHold(job, 'none');
    beginPlate(job);
    setHold(job, 'pry');
    for (let g = 0; g < 3000 && job.phase === 'plate'; g++) {
      // 门口有人的时候松手，免得是被听见的
      const d = job.door!;
      setHold(job, d.phase === 'away' || d.phase === 'leave' ? 'pry' : 'none');
      tick(job, DT);
    }
    expect(job.outcome).toBe('busted');
  });
  it('到点换班：带着桌上的东西走，不算失手', () => {
    const job = site();
    openAndLoot(job);
    const v = tableValue(job);
    job.clock = 0.5;
    run(job, 1);
    expect(job.outcome).toBe('timeout');
    expect(tableValue(job)).toBe(v);
  });
  it('自己铺子里没有门外、没有钟', () => {
    const job = jobWith([null], 'commission');
    expect(job.door).toBeNull();
    expect(job.clock).toBeNull();
  });
});

describe('盲拍', () => {
  it('验货只有有限的几次，没拍下来不能开', () => {
    const a = createAuction(createRng(3), box(5, { kind: 'auction', act: 2 }), NO_TOOLS);
    for (let i = 0; i < TUNE.auctionProbes; i++) {
      a.job.busyUntil = 0;
      doProbe(a.job, 'shake', false);
    }
    a.job.busyUntil = 0;
    expect(() => doProbe(a.job, 'shake', false)).toThrow();
    expect(() => startLock(a.job)).toThrow();
  });
  it('对手出到自己的上限就弃；全弃了你领先就是你的', () => {
    const a = createAuction(createRng(3), box(5, { kind: 'auction', act: 2 }), NO_TOOLS);
    for (let g = 0; g < 200 && a.result === null; g++) {
      if (a.leader !== -1) playerRaise(a);
      const e = rivalTurn(a);
      if (e.t === 'raise') expect(e.bid).toBeLessThanOrEqual(a.rivals[e.rival]!.cap);
      if (canClaim(a)) break;
    }
    rivalTurn(a);
    expect(a.result).toBe('won');
    expect(a.price).toBeGreaterThan(Math.min(...a.rivals.map((r) => r.cap)) * 0.9);
  });
  it('出价上限低就拍不到', () => {
    const a = createAuction(createRng(3), box(5, { kind: 'auction', act: 2 }), NO_TOOLS);
    expect(runAuction(a, 1)).not.toBe('won');
  });
});

describe('结算', () => {
  const offer = (kind: Offer['kind'], act = 1): Offer => ({ id: 1, kind, act, title: '测试箱', blurb: '', fee: 200, entry: kind === 'site' ? 200 : 0, rich: 1, seed: 5 });
  it('委托：手工费 + 完好的小费；暗格里的东西上交有酬谢', () => {
    const m = createMeta(1);
    const job = jobWith([null, null], 'commission');
    openAndLoot(job);
    plate(job, 'unscrew');
    openAndLoot(job);
    cashOut(job);
    const deep = job.box.layers[1]!.items.reduce((s, i) => s + i.value, 0);
    const s = settle(m, offer('commission'), job);
    expect(s.total).toBe(200 + 80 + Math.round(deep * TUNE.finder));
    expect(s.rep).toBeGreaterThan(0);
  });
  it('委托：把实心箱底撬坏了要赔、没小费', () => {
    const m = createMeta(1);
    const job = jobWith([null], 'commission');
    openAndLoot(job);
    plate(job, 'unscrew');
    cashOut(job);
    const s = settle(m, offer('commission'), job);
    expect(s.total).toBe(200 - 100);
    expect(s.rep).toBeLessThan(0);
  });
  it('夜活被破门：只赔打点费，存款之外什么都不丢', () => {
    const m = createMeta(1);
    m.act = 2;
    m.cash = 5000;
    m.up.scope = 1;
    m.wall.push({ name: 'x', mat: 'coin', value: 1, secret: false, source: '' });
    const job = jobWith([null], 'site');
    openAndLoot(job);
    job.door!.alert = 1;
    job.door!.phase = 'listen';
    tick(job, DT);
    expect(job.outcome).toBe('busted');
    const s = settle(m, offer('site', 2), job);
    expect(s.total).toBe(-ACT.bail[1]!);
    expect(m.cash).toBe(5000 - ACT.bail[1]!);
    expect(m.up.scope).toBe(1);
    expect(m.wall).toHaveLength(1);
  });
  it('每五单收一次房租；付不起记成欠账，欠着不能买东西', () => {
    const m = createMeta(1);
    m.cash = 0;
    for (let i = 0; i < RENT_EVERY; i++) settle(m, offer('auction'), null);
    expect(m.arrears).toBeGreaterThan(0);
    m.cash = 99999;
    expect(buyUpgrade(m, 'scope').ok).toBe(false);
  });
  it('稀世货带出来自动上墙，同时照样卖钱', () => {
    const m = createMeta(1);
    m.act = 2;
    const job = jobWith([null], 'auction');
    job.box.layers[0]!.items[0]!.grade = 2;
    openAndLoot(job);
    cashOut(job);
    const v = tableValue(job);
    const s = settle(m, offer('auction', 2), job);
    expect(s.pieces).toHaveLength(1);
    expect(s.total).toBe(v);
  });
  it('升级：钱够、幕到了才买得了', () => {
    const m = createMeta(1);
    m.cash = 100000;
    expect(buyUpgrade(m, 'xray').ok).toBe(false);
    expect(buyUpgrade(m, 'scope').ok).toBe(true);
    expect(m.cash).toBe(100000 - 900);
  });
  it('接单：夜活先付门道费；盲拍给的是一场拍卖', () => {
    const m = createMeta(4);
    m.act = 2;
    m.cash = 2000;
    m.offers = [{ ...offer('site', 2), id: 77 }, { ...offer('auction', 2), id: 78 }];
    const a = takeOffer(m, 77);
    expect(a.ok && a.job.door !== null).toBe(true);
    expect(m.cash).toBe(1800);
    const b = takeOffer(m, 78);
    expect(b.ok && b.auction !== null).toBe(true);
  });
});
