// 机器人：按人的节奏（探查两秒、掀布一秒、拿一件半秒多……）通过内核的同一套接口做一单活。
// "会读箱的"机器人不偷看箱子里的数：它只拿得到探查吐出来的事件，而且像人的耳朵一样——轻的听不见、听见了也可能认错材质。
// 它把听到的东西压成十几个特征，用事先在几千只箱子上回归出来的权重估"箱里还剩多少钱""下面还有没有一格"。
// 这就是一个"听了几千只箱子的老师傅"的替身：估得准不准，直接说明读箱这件事里有多少真信息。
import {
  MATS,
  NO_TOOLS,
  SHELL,
  balance,
  beginPlate,
  canProbe,
  cashOut,
  collect,
  coverOf,
  createJob,
  createRng,
  currentLayer,
  cutWire,
  dialNear,
  dialTurn,
  doProbe,
  generateBox,
  hoverWire,
  peel,
  pinPos,
  pinSet,
  remainingValue,
  rngNext,
  setHold,
  startLock,
  tableValue,
  tick,
  xray,
} from '@vault/kernel';
import type { BoxSpec, Hold, Job, JobKind, Mat, Phase, ProbeAction, Rng, Tools, Trace } from '@vault/kernel';

export const DT = 0.05;

// ───────────────────────── 耳朵 ─────────────────────────

const CONFUSE: Readonly<Record<Mat, Mat>> = { coin: 'glass', glass: 'coin', bullion: 'cash', cash: 'bullion', liquid: 'liquid' };

/** 特征：1、内容物重量、摇出来的五种材质的"响度平方和"、倾出来的五种、空腔回声、玻璃共鸣、滴答 */
export const N_FEAT = 15;

export interface Ears {
  weight: number | null;
  shake: number[];
  tilt: number[];
  cavity: number;
  ring: number;
  tick: number;
}

export function newEars(): Ears {
  return { weight: null, shake: [0, 0, 0, 0, 0], tilt: [0, 0, 0, 0, 0], cavity: 0, ring: 0, tick: 0 };
}

/** 把一次探查听进去。r：耳朵的随机（听没听见、认没认对） */
export function hear(ears: Ears, trace: Trace, pass: number, r: Rng): void {
  if (trace.weight !== null) ears.weight = trace.weight;
  const into = trace.action === 'shake' ? ears.shake : trace.action === 'tiltL' || trace.action === 'tiltR' ? ears.tilt : null;
  for (const e of trace.events) {
    if (rngNext(r) > Math.min(1, e.gain / 0.12)) continue; // 太轻，没听见
    if (e.kind === 'cavity') ears.cavity = Math.max(ears.cavity, e.gain);
    else if (e.kind === 'tick') ears.tick = 1;
    else if (e.kind === 'ring') ears.ring = Math.max(ears.ring, e.gain / pass);
    else if ((e.kind === 'impact' || e.kind === 'slosh') && e.mat !== null && into !== null) {
      const right = rngNext(r) < 0.55 + 0.45 * Math.min(1, e.gain / 0.35);
      const mat = right ? e.mat : CONFUSE[e.mat];
      // 响度的平方正比于那一块的重量：按箱壳的厚薄折回去
      const g = e.gain / pass;
      into[MATS.indexOf(mat)]! += g * g;
    }
  }
}

export function features(ears: Ears, shellMass: number): number[] {
  const content = ears.weight === null ? 0 : Math.max(0, ears.weight - shellMass);
  return [1, content, ...ears.shake, ...ears.tilt, ears.cavity, ears.ring, ears.tick];
}

// ───────────────────────── 回归 ─────────────────────────

function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let i = c + 1; i < n; i++) if (Math.abs(m[i]![c]!) > Math.abs(m[p]![c]!)) p = i;
    [m[c], m[p]] = [m[p]!, m[c]!];
    const d = m[c]![c]! || 1e-9;
    for (let j = c; j <= n; j++) m[c]![j]! /= d;
    for (let i = 0; i < n; i++) {
      if (i === c) continue;
      const f = m[i]![c]!;
      if (f !== 0) for (let j = c; j <= n; j++) m[i]![j]! -= f * m[c]![j]!;
    }
  }
  return m.map((row) => row[n]!);
}

function fit(xs: number[][], ys: number[], ridge = 1e-3): number[] {
  const n = xs[0]!.length;
  const a = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b = new Array<number>(n).fill(0);
  for (let k = 0; k < xs.length; k++) {
    const x = xs[k]!;
    for (let i = 0; i < n; i++) {
      b[i]! += x[i]! * ys[k]!;
      for (let j = 0; j < n; j++) a[i]![j]! += x[i]! * x[j]!;
    }
  }
  for (let i = 0; i < n; i++) a[i]![i]! += ridge * xs.length;
  return solve(a, b);
}

function dot(w: readonly number[], x: readonly number[]): number {
  let s = 0;
  for (let i = 0; i < w.length; i++) s += w[i]! * x[i]!;
  return s;
}

export interface Model {
  /** 预测"还没拿出来的东西值多少" */
  value: number[];
  /** 预测"下面还有没有一格"（0–1） */
  deeper: number[];
  /** 这一类箱子平均值多少（不读箱的人只知道这个） */
  prior: number;
  priorDeeper: number;
}

const SEALED_PROBES: readonly ProbeAction[] = ['heft', 'shake', 'tiltL', 'knockBottom'];
const REREAD_PROBES: readonly ProbeAction[] = ['heft', 'shake', 'knockBottom'];

/** 把箱子开到第 stage 层并拿空（stage 0 = 还封着），返回这时候"下面的"真值 */
function stageBox(job: Job, stage: number): boolean {
  const b = job.box;
  if (stage === 0) return true;
  if (b.layers.length < stage) return false;
  for (let k = 0; k < stage; k++) {
    b.layers[k]!.opened = true;
    for (const it of b.layers[k]!.items) it.collected = true;
  }
  job.layer = stage - 1;
  job.phase = 'loot';
  return true;
}

function listen(job: Job, probes: readonly ProbeAction[], r: Rng, scope: boolean): Ears {
  const ears = newEars();
  const pass = SHELL[job.box.shell].pass;
  for (const p of probes) {
    job.busyUntil = 0;
    hear(ears, doProbe(job, p, scope), pass, r);
  }
  job.busyUntil = 0;
  job.events.length = 0;
  return ears;
}

const MODELS = new Map<string, Model>();

/** 一类箱子（哪种活、第几幕、是不是高价箱）在某个阶段的估价模型；现训现用，按键缓存 */
export function modelFor(spec: BoxSpec, stage: number, tools: Tools = NO_TOOLS, samples = 1400): Model {
  const key = `${spec.kind}|${spec.act}|${spec.rich ?? 1}|${stage}|${tools.scope ? 1 : 0}`;
  let m = MODELS.get(key);
  if (m !== undefined) return m;
  const r = createRng(0xc0ffee + stage * 97 + spec.act * 13 + spec.kind.length);
  const xs: number[][] = [];
  const yv: number[] = [];
  const yd: number[] = [];
  let guard = 0;
  while (xs.length < samples && guard++ < samples * 20) {
    const box = generateBox(r, spec);
    const job = createJob(box, r, { tools });
    if (!stageBox(job, stage)) continue;
    const ears = listen(job, stage === 0 ? SEALED_PROBES : REREAD_PROBES, r, tools.scope);
    xs.push(features(ears, SHELL[box.shell].mass));
    yv.push(remainingValue(box));
    yd.push(box.layers.length > Math.max(1, stage) ? 1 : 0);
  }
  m = { value: fit(xs, yv), deeper: fit(xs, yd), prior: yv.reduce((a, b) => a + b, 0) / yv.length, priorDeeper: yd.reduce((a, b) => a + b, 0) / yd.length };
  MODELS.set(key, m);
  return m;
}

export function predict(m: Model, ears: Ears, shellMass: number): { value: number; deeper: number } {
  const x = features(ears, shellMass);
  return { value: Math.max(0, dot(m.value, x)), deeper: Math.max(0, Math.min(1, dot(m.deeper, x))) };
}

// ───────────────────────── 手 ─────────────────────────

export interface Policy {
  /** 往下撬的规矩：只拿第一层 / 撬到底 / 读了再定 */
  depth: 'stop1' | 'bottom' | 'read';
  /** 门外来人：脚步一响就松手 / 不管 / 全程只用静音工具 */
  door: 'react' | 'hold' | 'quiet';
  /** 开箱前读不读（读了才有估价） */
  read: boolean;
}

export interface Played {
  job: Job;
  /** 开箱前估的值（没读是 null） */
  estimate: number | null;
  seconds: number;
}

function spec(job: Job, rich: number): BoxSpec {
  return { kind: job.kind, act: job.box.act, rich };
}

function danger(job: Job): boolean {
  const d = job.door;
  return d !== null && ((d.phase === 'approach' && d.t > 0.45) || d.phase === 'listen');
}

function step(job: Job): void {
  tick(job, DT);
}

function wait(job: Job, seconds: number): void {
  for (let t = 0; t < seconds && job.phase !== 'ended'; t += DT) step(job);
}

/** 等门外的人走开（只有"会反应"的才等） */
function waitClear(job: Job, pol: Policy): void {
  if (pol.door !== 'react') return;
  for (let g = 0; g < 400 && danger(job) && job.phase !== 'ended'; g++) step(job);
}

function holdWhile(job: Job, hold: Hold, pol: Policy, going: () => boolean): void {
  const loud = hold === 'drill' || hold === 'pry' || hold === 'torch';
  for (let g = 0; g < 4000 && job.phase !== 'ended' && going(); g++) {
    const stop = loud && pol.door === 'react' && danger(job);
    setHold(job, stop ? 'none' : hold);
    step(job);
  }
  if (job.phase !== 'ended') setHold(job, 'none');
}

function probeSeq(job: Job, probes: readonly ProbeAction[], pol: Policy, r: Rng): Ears {
  const ears = newEars();
  const pass = SHELL[job.box.shell].pass;
  for (const p of probes) {
    waitClear(job, pol);
    if (!canProbe(job)) break;
    const tr = doProbe(job, p, true);
    hear(ears, tr, pass, r);
    wait(job, tr.duration + 0.3);
  }
  return ears;
}

function pickLock(job: Job, r: Rng): void {
  if (job.box.lock === 'dial') {
    const d = job.lock.dial;
    for (let g = 0; g < 12 && job.phase === 'lock'; g++) {
      wait(job, 2.6 + rngNext(r) * 2.2);
      if (job.phase !== 'lock') break;
      // 转到这一道卡位上（人是听着滴答找的；这里直接转过去，再等它落位）
      const target = d.gates[d.index]!;
      dialTurn(job, target - d.angle + (rngNext(r) - 0.5) * 6);
      for (let k = 0; k < 20 && dialNear(job) >= 1 && job.lock.dial.index === g && job.phase === 'lock'; k++) step(job);
    }
  } else {
    const p = job.lock.pins;
    for (let g = 0; g < 2000 && job.phase === 'lock'; g++) {
      step(job);
      const pos = pinPos(job, p.index);
      const win = job.tools.lube ? 0.36 : 0.26;
      // 手没那么准：缝里按下去十次有九次按得上；偶尔还会早按
      if (Math.abs(pos) < win * 0.7 && rngNext(r) < 0.5) {
        pinSet(job);
        wait(job, 0.5);
      } else if (rngNext(r) < 0.004) {
        pinSet(job);
        wait(job, 0.6);
      }
    }
  }
}

function lootLayer(job: Job, pol: Policy): void {
  const l = currentLayer(job);
  if (l === null) return;
  for (const half of [0, 1]) {
    if (job.phase !== 'loot') return;
    wait(job, 0.9);
    if (job.phase !== 'loot') return;
    peel(job, half);
    for (const it of l.items) {
      if (it.collected || coverOf(it) !== half) continue;
      wait(job, 0.65);
      if (job.phase !== 'loot') return;
      collect(job, it.id);
    }
  }
  void pol;
}

function mercury(job: Job, r: Rng): void {
  let input = 0;
  let lag = 0;
  for (let g = 0; g < 600 && job.phase === 'trap' && job.trap?.kind === 'mercury'; g++) {
    lag -= DT;
    if (lag <= 0) {
      lag = 0.14;
      const tr = job.trap;
      const want = -(tr.pos + tr.vel * 0.35);
      input = Math.abs(want) < 0.05 ? 0 : Math.sign(want);
      if (rngNext(r) < 0.04) input = -input; // 手滑
    }
    balance(job, input);
    step(job);
  }
}

function dye(job: Job, r: Rng, pulses: number, pol: Policy): void {
  if (job.tools.xray) {
    wait(job, 1.2);
    waitClear(job, pol);
    if (job.phase === 'trap') cutWire(job, xray(job).live[job.layer + 1]!);
    return;
  }
  const mean = [0, 0, 0];
  for (let w = 0; w < 3 && job.phase === 'trap'; w++) {
    hoverWire(job, w);
    let n = 0;
    let sum = 0;
    const before = job.events.length;
    for (let g = 0; g < 400 && n < pulses && job.phase === 'trap'; g++) {
      step(job);
      const got = job.events.slice(before).filter((e) => e.t === 'pulse' && e.wire === w) as { amp: number }[];
      n = got.length;
      sum = got.reduce((x, e) => x + e.amp, 0);
    }
    mean[w] = n > 0 ? sum / n : 0;
  }
  void r;
  if (job.phase !== 'trap') return;
  hoverWire(job, -1);
  wait(job, 0.5);
  // 门口有人的时候不剪：万一剪错，那一声正好被听见
  waitClear(job, pol);
  if (job.phase !== 'trap') return;
  cutWire(job, mean.indexOf(Math.max(...mean)));
}

export interface PlayOptions {
  rich?: number;
  /** 委托的手工费（读了再定的机器人算撬错的代价要用） */
  fee?: number;
  /** 出手能卖几成（夜活九折、黑货更低） */
  rate?: number;
  /** 开箱前已经读过了（盲拍验货时读的）：不再读一遍 */
  preRead?: number | null;
}

/** 把一单活从头做到尾 */
export function playJob(job: Job, pol: Policy, r: Rng, o: PlayOptions = {}): Played {
  const rich = o.rich ?? 1;
  const home = job.door === null;
  const quiet = home || pol.door === 'quiet';
  const shellMass = SHELL[job.box.shell].mass;
  let estimate: number | null = o.preRead ?? null;
  if (pol.read && estimate === null && job.phase === 'sealed') {
    const ears = probeSeq(job, SEALED_PROBES, pol, r);
    estimate = predict(modelFor(spec(job, rich), 0, job.tools), ears, shellMass).value;
  }
  if (job.phase === 'sealed') {
    waitClear(job, pol);
    startLock(job);
    if (quiet) pickLock(job, r);
    else holdWhile(job, 'drill', pol, () => job.phase === 'lock');
  }
  for (let depth = 0; depth < 4 && job.phase === 'loot'; depth++) {
    lootLayer(job, pol);
    if (job.phase !== 'loot') break;
    if (pol.depth === 'stop1') break;
    let torchOk = true;
    let unsure = false;
    if (pol.depth === 'read') {
      const ears = probeSeq(job, REREAD_PROBES, pol, r);
      if (job.phase !== 'loot') break;
      const p = predict(modelFor(spec(job, rich), job.layer + 1, job.tools), ears, shellMass);
      const table = tableValue(job);
      const rate = o.rate ?? 1;
      let go: boolean;
      if (job.kind === 'commission') {
        // 赚：暗格里东西的酬谢；赔：撬错了实心底要赔钱丢小费
        go = 0.12 * p.value > (1 - p.deeper) * 0.9 * (o.fee ?? 200) + 15;
      } else {
        // 赚：下面的东西；赔：桌上的东西押在染料弹和（现场的）破门上，现场还得有时间
        const stake = table * 0.05;
        go = p.value * rate * p.deeper > stake + (home ? 30 : 60);
        unsure = p.deeper < 0.7;
        if (!home && job.clock !== null && job.clock < (quiet ? 26 : 14)) go = false;
      }
      torchOk = p.value * rate > 2.2 * (job.box.act === 1 ? 120 : job.box.act === 2 ? 360 : 900);
      if (!go) break;
    }
    waitClear(job, pol);
    if (job.phase !== 'loot') break;
    // 已经出过一次岔子（警觉过半）：读箱的人下一块底板改用拧的，时间不够就不撬了
    // 下面有没有东西拿不准的时候也用拧的：撬棍砸在实心底上那一声太要命
    const careful = pol.depth === 'read' && job.door !== null && (job.door.alert >= 0.4 || unsure);
    if (careful && job.clock !== null && job.clock < 40) break;
    beginPlate(job);
    holdWhile(job, quiet || careful ? 'unscrew' : 'pry', pol, () => job.phase === 'plate');
    const ph = (): Phase => job.phase;
    if (ph() === 'jam') {
      if (!torchOk) break;
      holdWhile(job, 'torch', pol, () => job.phase === 'jam');
    }
    waitClear(job, pol);
    if (ph() === 'trap' && job.trap?.kind === 'mercury') mercury(job, r);
    if (ph() === 'trap' && job.trap?.kind === 'dye') dye(job, r, home ? 3 : 2, pol);
    if (job.stats.solidPry) break;
  }
  if (job.phase !== 'ended') cashOut(job);
  return { job, estimate, seconds: job.time };
}

export type { JobKind };
