// 模拟的各个实验：读箱准不准（A）、盲拍（B）、门外（C）、往下撬（D）、整条经济线（E）。cli.ts 把它们打成表。
import {
  ACT,
  NO_TOOLS,
  SHELL,
  TUNE,
  UPGRADES,
  allBought,
  buyUpgrade,
  canProbe,
  createAuction,
  createJob,
  createMeta,
  createRng,
  doProbe,
  fullValue,
  generateBox,
  nextPrice,
  payAuction,
  rentNow,
  rngInt,
  rngRange,
  runAuction,
  settle,
  takeOffer,
  toolsOf,
} from '@vault/kernel';
import type { BoxSpec, JobKind, Meta, Offer, ProbeAction, Rng, Tools, UpgradeId } from '@vault/kernel';
import { features, hear, modelFor, newEars, playJob, predict } from './bot';
import type { Ears, Policy } from './bot';

function mean(a: readonly number[]): number {
  return a.length === 0 ? 0 : a.reduce((x, y) => x + y, 0) / a.length;
}

function corr(a: readonly number[], b: readonly number[]): number {
  const ma = mean(a);
  const mb = mean(b);
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < a.length; i++) {
    sab += (a[i]! - ma) * (b[i]! - mb);
    saa += (a[i]! - ma) ** 2;
    sbb += (b[i]! - mb) ** 2;
  }
  return sab / Math.sqrt(saa * sbb || 1);
}

function fakeOffer(kind: JobKind, act: number, r: Rng, rich = 1): Offer {
  const ai = act - 1;
  const e = ACT.entry[ai];
  return {
    id: 1,
    kind,
    act,
    title: 't',
    blurb: '',
    fee: kind === 'commission' ? Math.round(rngRange(r, ACT.fee[ai]![0], ACT.fee[ai]![1])) : 0,
    entry: (kind === 'site' || kind === 'black') && e !== undefined && typeof e !== 'number' ? Math.round(rngRange(r, e[0], e[1])) : 0,
    rich,
    seed: rngInt(r, 0x7fffffff) + 1,
  };
}

function rateOf(kind: JobKind, front = 0): number {
  return kind === 'site' ? TUNE.siteSell : kind === 'black' ? TUNE.blackSell[front]! : 1;
}

/** 做一单、结算，返回净赚（已经扣了门道费、成交价、打点费、赔偿） */
function runOne(kind: JobKind, act: number, pol: Policy, r: Rng, tools: Tools = NO_TOOLS): { net: number; busted: boolean; layers: number; seconds: number; timeout: boolean; table: number } {
  const offer = fakeOffer(kind, act, r);
  const box = generateBox(createRng(offer.seed), { kind, act });
  const job = createJob(box, createRng(offer.seed ^ 0x1234567), { tools });
  const played = playJob(job, pol, r, { fee: offer.fee, rate: rateOf(kind) });
  const meta = createMeta(1);
  meta.act = act;
  meta.cash = 1e6;
  const s = settle(meta, offer, job);
  return { net: s.total - offer.entry, busted: job.outcome === 'busted', layers: job.layer + 1, seconds: played.seconds, timeout: job.outcome === 'timeout', table: s.total };
}

// ───────────────────────── A：读箱 ─────────────────────────

export interface ReadRow {
  group: string;
  meanValue: number;
  /** 平均绝对误差 / 平均值 */
  errPrior: number;
  errRead: number;
  corr: number;
  /** "下面还有一格"：猜对的比例（基线 = 永远猜多数） */
  deeperBase: number;
  deeperRead: number;
  /** 只用一个动作时的误差（哪个动作都不单独给出答案） */
  single: Record<string, number>;
}

function listenFresh(spec: BoxSpec, probes: readonly ProbeAction[], r: Rng, tools: Tools): { ears: Ears; truth: number; deeper: boolean; shellMass: number } {
  const box = generateBox(r, spec);
  const job = createJob(box, r, { tools });
  const ears = newEars();
  for (const p of probes) {
    job.busyUntil = 0;
    if (!canProbe(job)) break;
    hear(ears, doProbe(job, p, tools.scope), SHELL[box.shell].pass, r);
  }
  return { ears, truth: fullValue(box), deeper: box.layers.length > 1, shellMass: SHELL[box.shell].mass };
}

export function experimentRead(n: number, seed = 11, tools: Tools = NO_TOOLS): ReadRow[] {
  const groups: [string, BoxSpec][] = [
    ['委托·第一幕', { kind: 'commission', act: 1 }],
    ['盲拍·第二幕', { kind: 'auction', act: 2 }],
    ['夜活·第二幕', { kind: 'site', act: 2 }],
    ['黑箱·第三幕', { kind: 'black', act: 3 }],
  ];
  const all: readonly ProbeAction[] = ['heft', 'shake', 'tiltL', 'knockBottom'];
  const rows: ReadRow[] = [];
  for (const [name, spec] of groups) {
    const r = createRng(seed + name.length * 31);
    const model = modelFor(spec, 0, tools);
    const truth: number[] = [];
    const est: number[] = [];
    let deeperHit = 0;
    let deeperCount = 0;
    for (let i = 0; i < n; i++) {
      const s = listenFresh(spec, all, r, tools);
      const p = predict(model, s.ears, s.shellMass);
      truth.push(s.truth);
      est.push(p.value);
      if (p.deeper > 0.5 === s.deeper) deeperHit++;
      if (s.deeper) deeperCount++;
    }
    const mv = mean(truth);
    const single: Record<string, number> = {};
    for (const one of all) {
      // 只做这一个动作：别的特征全是零，用同一类箱子重新回归一遍
      const xs: number[][] = [];
      const ys: number[] = [];
      const r2 = createRng(seed * 7 + one.length);
      for (let i = 0; i < n; i++) {
        const s = listenFresh(spec, [one], r2, tools);
        xs.push(features(s.ears, s.shellMass));
        ys.push(s.truth);
      }
      // 留一半训练、一半检验
      const half = Math.floor(n / 2);
      const w = fitSimple(xs.slice(0, half), ys.slice(0, half));
      single[one] = mean(xs.slice(half).map((x, i) => Math.abs(Math.max(0, w.reduce((a, c, k) => a + c * x[k]!, 0)) - ys[half + i]!))) / mv;
    }
    rows.push({
      group: name,
      meanValue: mv,
      errPrior: mean(truth.map((t) => Math.abs(t - model.prior))) / mv,
      errRead: mean(truth.map((t, i) => Math.abs(t - est[i]!))) / mv,
      corr: corr(truth, est),
      deeperBase: Math.max(deeperCount, n - deeperCount) / n,
      deeperRead: deeperHit / n,
      single,
    });
  }
  return rows;
}

function fitSimple(xs: number[][], ys: number[]): number[] {
  // 小规模最小二乘（梯度下降不稳，直接正规方程）
  const n = xs[0]!.length;
  const a = Array.from({ length: n }, () => new Array<number>(n + 1).fill(0));
  for (let k = 0; k < xs.length; k++) for (let i = 0; i < n; i++) {
    a[i]![n]! += xs[k]![i]! * ys[k]!;
    for (let j = 0; j < n; j++) a[i]![j]! += xs[k]![i]! * xs[k]![j]!;
  }
  for (let i = 0; i < n; i++) a[i]![i]! += 1e-3 * xs.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(a[i]![c]!) > Math.abs(a[p]![c]!)) p = i;
    [a[c], a[p]] = [a[p]!, a[c]!];
    const d = a[c]![c]! || 1e-9;
    for (let j = c; j <= n; j++) a[c]![j]! /= d;
    for (let i = 0; i < n; i++) if (i !== c) {
      const f = a[i]![c]!;
      if (f !== 0) for (let j = c; j <= n; j++) a[i]![j]! -= f * a[c]![j]!;
    }
  }
  return a.map((row) => row[n]!);
}

// ───────────────────────── B：盲拍 ─────────────────────────

export interface AuctionRow {
  bidder: string;
  winRate: number;
  /** 成交价 / 箱子完好时的真值 */
  priceRatio: number;
  perLot: number;
  perWin: number;
  lossShare: number;
}

export function experimentAuction(n: number, seed = 23, act = 2): AuctionRow[] {
  const spec: BoxSpec = { kind: 'auction', act };
  const model = modelFor(spec, 0);
  const bidders: [string, (est: number, cavity: number) => number][] = [
    ['读了再出价（估价的六成）', (est) => est * 0.6],
    ['不读，按均价的六成', () => model.prior * 0.6],
    ['跟到所有人弃权', () => 1e9],
    ['敲一下箱底，有回声就跟到底', (_e, cav) => (cav > 0.08 ? 1e9 : 0)],
  ];
  const rows: AuctionRow[] = [];
  for (const [name, maxBid] of bidders) {
    const r = createRng(seed);
    let wins = 0;
    let profit = 0;
    let losses = 0;
    let ratio = 0;
    for (let i = 0; i < n; i++) {
      const offer = fakeOffer('auction', act, r);
      const box = generateBox(createRng(offer.seed), spec);
      const a = createAuction(createRng(offer.seed ^ 0x77), box, NO_TOOLS);
      const ears = newEars();
      const pass = SHELL[box.shell].pass;
      const probes: readonly ProbeAction[] = name.startsWith('敲') ? ['knockBottom'] : name.startsWith('读') ? ['heft', 'shake', 'tiltL', 'knockBottom'] : [];
      for (const p of probes) {
        a.job.busyUntil = 0;
        hear(ears, doProbe(a.job, p, false), pass, r);
      }
      a.job.busyUntil = 0;
      a.job.events.length = 0;
      const est = predict(model, ears, SHELL[box.shell].mass).value;
      if (runAuction(a, maxBid(est, ears.cavity)) !== 'won') continue;
      wins++;
      ratio += a.price / Math.max(1, fullValue(box));
      playJob(a.job, { depth: 'read', door: 'react', read: false }, r, { rate: 1 });
      const meta = createMeta(1);
      meta.act = act;
      meta.cash = 1e6;
      const net = settle(meta, offer, a.job, a.price).total - a.price;
      profit += net;
      if (net < 0) losses++;
    }
    rows.push({ bidder: name, winRate: wins / n, priceRatio: ratio / Math.max(1, wins), perLot: profit / n, perWin: profit / Math.max(1, wins), lossShare: losses / Math.max(1, wins) });
  }
  return rows;
}

// ───────────────────────── C、D：门外和深度 ─────────────────────────

export interface PolicyRow {
  group: string;
  policy: string;
  net: number;
  bust: number;
  layers: number;
  seconds: number;
  timeout: number;
}

export function experimentPolicy(group: string, kind: JobKind, act: number, policy: string, pol: Policy, n: number, seed = 5): PolicyRow {
  const r = createRng(seed);
  let net = 0;
  let bust = 0;
  let layers = 0;
  let seconds = 0;
  let timeout = 0;
  for (let i = 0; i < n; i++) {
    const x = runOne(kind, act, pol, r);
    net += x.net;
    if (x.busted) bust++;
    if (x.timeout) timeout++;
    layers += x.layers;
    seconds += x.seconds;
  }
  return { group, policy, net: net / n, bust: bust / n, layers: layers / n, seconds: seconds / n, timeout: timeout / n };
}

// ───────────────────────── E：整条线 ─────────────────────────

export interface Campaign {
  jobs: number;
  hours: number;
  act2At: number;
  act3At: number;
  bought: { id: UpgradeId; level: number; job: number }[];
  allAt: number;
  curve: { job: number; cash: number; earned: number; act: number }[];
  busts: number;
  wall: number;
  byKind: Record<string, { n: number; net: number }>;
}

const BUY_ORDER: readonly UpgradeId[] = ['scope', 'lube', 'cabinet', 'carbon', 'ticket', 'spectrum', 'cabinet', 'hood', 'front', 'xray', 'cabinet', 'front'];

export function campaign(seed: number, maxJobs = 900): Campaign {
  const m: Meta = createMeta(seed);
  const r = createRng(seed ^ 0xabcdef);
  const out: Campaign = { jobs: 0, hours: 0, act2At: -1, act3At: -1, bought: [], allAt: -1, curve: [], busts: 0, wall: 0, byKind: {} };
  let seconds = 0;
  let next = 0;
  const pol: Policy = { depth: 'read', door: 'react', read: true };
  while (m.jobs < maxJobs && !allBought(m)) {
    // 挑一单：付得起的里面轮着来（黑箱、夜活、盲拍优先于委托）
    const order: JobKind[] = m.act === 1 ? ['commission'] : m.act === 2 ? ['site', 'auction', 'commission'] : ['black', 'site', 'auction', 'commission'];
    const want = order[m.jobs % order.length]!;
    const offer = m.offers.find((o) => o.kind === want && o.entry <= m.cash && (o.rich === 1 || m.cash > 20000)) ?? m.offers.find((o) => o.entry <= m.cash && o.rich === 1) ?? m.offers[0]!;
    let net = 0;
    const taken = takeOffer(m, offer.id);
    if (!taken.ok) throw new Error(taken.why);
    const rate = rateOf(offer.kind, m.up.front) * (1 + 0.04 * m.up.cabinet);
    if (taken.auction !== null) {
      const a = taken.auction;
      const box = a.job.box;
      const ears = newEars();
      for (const p of ['heft', 'shake', 'tiltL', 'knockBottom'] as const) {
        a.job.busyUntil = 0;
        hear(ears, doProbe(a.job, p, true), SHELL[box.shell].pass, r);
      }
      a.job.busyUntil = 0;
      a.job.events.length = 0;
      seconds += 25;
      const est = predict(modelFor({ kind: 'auction', act: offer.act, rich: offer.rich }, 0, toolsOf(m)), ears, SHELL[box.shell].mass).value;
      const res = runAuction(a, Math.min(est * 0.6, m.cash * 0.7));
      if (res === 'won' && payAuction(m, a)) {
        seconds += playJob(a.job, pol, r, { rich: offer.rich, rate, preRead: est }).seconds;
        net = settle(m, offer, a.job, a.price).total - a.price;
      } else settle(m, offer, null);
    } else {
      seconds += playJob(taken.job, pol, r, { fee: offer.fee, rate }).seconds;
      net = settle(m, offer, taken.job).total - offer.entry;
    }
    seconds += 20; // 接单、看结算、逛铺子
    const k = (out.byKind[offer.kind] ??= { n: 0, net: 0 });
    k.n++;
    k.net += net;
    if (out.act2At < 0 && m.act >= 2) out.act2At = m.jobs;
    if (out.act3At < 0 && m.act >= 3) out.act3At = m.jobs;
    // 买东西：按顺序，留两期房租的底
    for (let guard = 0; guard < 4 && next < BUY_ORDER.length; guard++) {
      const id = BUY_ORDER[next]!;
      const price = nextPrice(m, id);
      if (price === null) {
        next++;
        continue;
      }
      const def = UPGRADES.find((u) => u.id === id)!;
      if (m.act < def.act || m.cash < price + rentNow(m) * 2) break;
      const b = buyUpgrade(m, id);
      if (!b.ok) break;
      out.bought.push({ id, level: b.level, job: m.jobs });
      next++;
    }
    if (m.jobs % 20 === 0) out.curve.push({ job: m.jobs, cash: Math.round(m.cash), earned: Math.round(m.earned), act: m.act });
  }
  out.jobs = m.jobs;
  out.hours = seconds / 3600;
  out.allAt = allBought(m) ? m.jobs : -1;
  out.busts = m.stats.busts;
  out.wall = m.wall.length;
  return out;
}
