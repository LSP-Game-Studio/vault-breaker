// 一单活：台灯下的一只箱子，从封着到收手。实时的——tick(dt) 往前走，手上按着什么（钻、撬、拧、割）由 setHold 说了算。
//   封着 sealed：探查（probe）→ 动锁（startLock）
//   开锁 lock：静音拨（转盘 dialTurn / 弹子 pinSet）或者按住电钻（快、响、震）
//   掏宝 loot：掀两块绒布（peel）→ 一件件拿（collect）→ 见好就收（cashOut）或者往下撬（beginPlate）
//   底板 plate：按住拧（慢、静）或者撬（快、响、震，会触发水银开关和死栓）
//   卡死 jam：死栓落了，花钱热切割（按住 torch）或者收手
//   机关 trap：染料弹（听三根线、剪一根）或者水银开关（稳住水银珠）
// 夜活和黑箱在别人的地盘上：门外有人巡逻（door），到点换班（clock）。巡逻走近有两秒多的脚步声——这时候松手就没事；
// 人停在门口还在响就涨警觉，涨满破门：这一箱拿出来的东西全没了，再赔一笔打点费。工具、存款、收藏永远不丢。
import { t } from '@dream/i18n';
import { ACT, MAT, TUNE } from './content';
import type { JobKind, TrapKind } from './content';
import { itemById } from './box';
import type { Box, Item, Layer } from './box';
import { probe, settleVibe } from './probe';
import type { ProbeAction, Trace } from './probe';
import { rngNext, rngNormal, rngRange } from './rng';
import type { Rng } from './rng';

export class RuleError extends Error {}

export interface Tools {
  scope: boolean;
  lube: boolean;
  carbon: boolean;
  hood: boolean;
  xray: boolean;
}
export const NO_TOOLS: Tools = { scope: false, lube: false, carbon: false, hood: false, xray: false };

export type Phase = 'sealed' | 'lock' | 'loot' | 'plate' | 'jam' | 'trap' | 'ended';
export type Hold = 'none' | 'drill' | 'pry' | 'unscrew' | 'torch';
export type Outcome = 'cashed' | 'busted' | 'timeout';

export interface Door {
  phase: 'away' | 'approach' | 'listen' | 'leave';
  /** 这个阶段已经过了多久 */
  t: number;
  /** 下一趟巡逻还有多久（away 时倒数） */
  nextIn: number;
  /** 这一次在门口听多久 */
  listenFor: number;
  /** 0–1：涨满破门 */
  alert: number;
  /** 出过的岔子垫的底：警觉掉不回这条线以下 */
  floor: number;
  /** 累计吵了多少秒：越吵来得越勤 */
  loud: number;
  /** 第几趟了 */
  visits: number;
}

export type TrapState =
  | { kind: 'dye'; hover: number; pulseIn: number; cut: boolean[] }
  | { kind: 'mercury'; pos: number; vel: number; held: number; input: number; phase: number };

export type JobEvent =
  | { t: 'probe'; trace: Trace }
  | { t: 'dialTick'; near: number }
  | { t: 'gate'; index: number; total: number }
  | { t: 'pinSet'; index: number; total: number }
  | { t: 'pinSlip' }
  | { t: 'lockOpen'; drilled: boolean }
  | { t: 'peel'; layer: number; half: number; empty: boolean }
  | { t: 'collect'; item: Item; streak: number; total: number }
  | { t: 'crack'; ids: number[] }
  | { t: 'solid' }
  | { t: 'jam'; fee: number }
  | { t: 'torchDone' }
  | { t: 'trap'; kind: TrapKind; layer: number }
  | { t: 'pulse'; wire: number; amp: number }
  | { t: 'mercuryTrip' }
  | { t: 'trapSafe'; kind: TrapKind }
  | { t: 'dyeBlast'; layerLoss: number; tableLoss: number }
  | { t: 'layerOpen'; layer: number; pried: boolean }
  | { t: 'steps' }
  | { t: 'listen' }
  | { t: 'leave' }
  | { t: 'heard' }
  | { t: 'end'; outcome: Outcome };

export interface Job {
  kind: JobKind;
  box: Box;
  tools: Tools;
  r: Rng;
  time: number;
  /** 手上的动作（探查）做到什么时候 */
  busyUntil: number;
  phase: Phase;
  /** 开到第几层了（−1 = 还封着） */
  layer: number;
  hold: Hold;
  lock: {
    progress: number;
    drilled: boolean;
    dial: { angle: number; gates: number[]; index: number; still: number; lastStep: number };
    pins: { phase: number[]; speed: number[]; set: boolean[]; index: number };
  };
  plate: { progress: number; pried: boolean } | null;
  torch: number;
  trap: TrapState | null;
  /** 每一层两块绒布掀了没有 */
  covers: boolean[][];
  /** 拿出来放在桌上的（物件 id，按先后） */
  table: number[];
  /** 连着拿了几件（音调往上走） */
  streak: number;
  noise: number;
  /** 警报 / 爆炸还要响到什么时候 */
  blareUntil: number;
  door: Door | null;
  /** 还能待多少秒；不限时是 null */
  clock: number | null;
  /** 盲拍验货：还能探查几次；不限是 null */
  probesLeft: number | null;
  /** 委托里私藏的东西怎么处理：没列出来的按上交算 */
  skimmed: number[];
  /** 这一单另外花掉的钱（热切割） */
  fees: number;
  events: JobEvent[];
  outcome: Outcome | null;
  stats: { probes: number; loud: number; slips: number; cracked: number; stained: number; solidPry: boolean; tripped: number; blasts: number; quietSeconds: number };
}

export interface JobOptions {
  tools?: Tools;
  /** 盲拍验货阶段：只许探查这么多次 */
  probes?: number;
}

export function createJob(box: Box, r: Rng, o: JobOptions = {}): Job {
  const act = box.act;
  const onSite = box.kind === 'site' || box.kind === 'black';
  const gap = TUNE.patrolGap[act >= 3 ? 1 : 0];
  const clockRange = TUNE.siteClock[act >= 3 ? 1 : 0];
  const gates: number[] = [];
  for (let i = 0; i < TUNE.dialGates; i++) gates.push(Math.floor(rngRange(r, 20, 340)));
  const nPins = box.shell === 'armored' ? 5 : 4;
  return {
    kind: box.kind,
    box,
    tools: o.tools ?? NO_TOOLS,
    r,
    time: 0,
    busyUntil: 0,
    phase: 'sealed',
    layer: -1,
    hold: 'none',
    lock: {
      progress: 0,
      drilled: false,
      dial: { angle: Math.floor(rngRange(r, 0, 360)), gates, index: 0, still: 0, lastStep: 0 },
      pins: { phase: Array.from({ length: nPins }, () => rngRange(r, 0, 6.28)), speed: Array.from({ length: nPins }, (_, i) => 2.4 + i * 0.35 + rngNext(r) * 0.5), set: new Array<boolean>(nPins).fill(false), index: 0 },
    },
    plate: null,
    torch: 0,
    trap: null,
    covers: box.layers.map(() => [true, true]),
    table: [],
    streak: 0,
    noise: 0,
    blareUntil: 0,
    door: onSite ? { phase: 'away', t: 0, nextIn: rngRange(r, gap[0] * 0.5, gap[1] * 0.8), listenFor: TUNE.listenSeconds, alert: 0, floor: 0, loud: 0, visits: 0 } : null,
    clock: onSite ? rngRange(r, clockRange[0], clockRange[1]) : null,
    probesLeft: o.probes ?? null,
    skimmed: [],
    fees: 0,
    events: [],
    outcome: null,
    stats: { probes: 0, loud: 0, slips: 0, cracked: 0, stained: 0, solidPry: false, tripped: 0, blasts: 0, quietSeconds: 0 },
  };
}

// ───────────────────────── 查询 ─────────────────────────

export function busy(job: Job): boolean {
  return job.time < job.busyUntil;
}

export function tableValue(job: Job): number {
  let v = 0;
  for (const id of job.table) v += itemById(job.box, id)!.value;
  return v;
}

export function currentLayer(job: Job): Layer | null {
  return job.layer >= 0 ? (job.box.layers[job.layer] ?? null) : null;
}

/** 这件东西上面的绒布掀了没有（掀了才看得见、拿得走） */
export function uncovered(job: Job, it: Item): boolean {
  const l = job.box.layers.find((x) => x.items.includes(it));
  if (l === undefined || l.index !== job.layer) return false;
  return !job.covers[l.index]![coverOf(it)]!;
}

export function coverOf(it: Item): number {
  return it.px < 0 || (it.px === 0 && it.id % 2 === 0) ? 0 : 1;
}

export function canProbe(job: Job): boolean {
  return (job.phase === 'sealed' || job.phase === 'loot') && !busy(job) && (job.probesLeft === null || job.probesLeft > 0);
}

/** 这一层还有没拿的（看得见的）东西 */
export function leftInLayer(job: Job): number {
  const l = currentLayer(job);
  if (l === null) return 0;
  return l.items.filter((it) => !it.collected).length;
}

/** 染料弹三根线各自的"跳动"有多强（不带抖动的底数）：听诊器让火线一枝独秀 */
export function wireBase(job: Job, layer: Layer, wire: number): number {
  if (wire === layer.liveWire) return job.tools.scope ? 1 : 0.8;
  const n = layer.wireNoise[wire]!;
  return job.tools.scope ? 0.1 + 0.2 * n : 0.25 + 0.5 * n;
}

/** X 光看到的：有几层、每块底板上是什么机关、火线是哪根 */
export function xray(job: Job): { layers: number; traps: (TrapKind | null)[]; live: number[]; counts: number[] } {
  const b = job.box;
  return { layers: b.layers.length, traps: b.layers.map((l) => l.trap), live: b.layers.map((l) => (l.trap === 'dye' ? l.liveWire : -1)), counts: b.layers.map((l) => l.items.filter((i) => !i.collected).length) };
}

// ───────────────────────── 操作 ─────────────────────────

function need(cond: boolean, why: string): void {
  if (!cond) throw new RuleError(why);
}

function bump(job: Job, level: number): void {
  if (level > job.noise) job.noise = level;
}

export function doProbe(job: Job, action: ProbeAction, withScope: boolean): Trace {
  need(job.phase === 'sealed' || job.phase === 'loot', t('现在没法探查'));
  need(!busy(job), t('手上的动作还没做完'));
  need(job.probesLeft === null || job.probesLeft > 0, t('验货的次数用完了'));
  const trace = probe(job.box, action, { scope: withScope && job.tools.scope, openLayer: job.layer }, job.r);
  job.busyUntil = job.time + trace.duration;
  job.stats.probes++;
  if (job.probesLeft !== null) job.probesLeft--;
  // 敲和摇在安静的屋子里也是有声音的
  bump(job, action === 'shake' ? 0.26 : action === 'knockSide' || action === 'knockBottom' ? 0.2 : 0.06);
  job.events.push({ t: 'probe', trace });
  cracks(job);
  return trace;
}

function cracks(job: Job): void {
  const ids = settleVibe(job.box);
  if (ids.length > 0) {
    job.stats.cracked += ids.length;
    job.events.push({ t: 'crack', ids });
  }
}

export function startLock(job: Job): void {
  need(job.phase === 'sealed', t('锁已经在动了'));
  need(!busy(job), t('手上的动作还没做完'));
  need(job.probesLeft === null, t('还没拍下来，不能开'));
  job.phase = 'lock';
}

export function setHold(job: Job, hold: Hold): void {
  if (job.phase === 'ended') return;
  if (hold === 'none') {
    job.hold = 'none';
    return;
  }
  if (hold === 'drill') need(job.phase === 'lock', t('电钻只能钻锁'));
  else if (hold === 'pry' || hold === 'unscrew') need(job.phase === 'plate', t('现在没有底板可拆'));
  else need(job.phase === 'jam', t('没有卡死的死栓'));
  job.hold = hold;
}

/** 转转盘（度，正的顺时针） */
export function dialTurn(job: Job, delta: number): void {
  if (job.phase !== 'lock' || job.box.lock !== 'dial' || delta === 0) return;
  const d = job.lock.dial;
  d.angle = (((d.angle + delta) % 360) + 360) % 360;
  d.still = 0;
  const step = Math.floor(d.angle / 12);
  if (step !== d.lastStep) {
    d.lastStep = step;
    job.events.push({ t: 'dialTick', near: dialNear(job) });
  }
}

/** 转盘离当前这一道卡位有多近（0–1，1 = 正在卡位里） */
export function dialNear(job: Job): number {
  const d = job.lock.dial;
  const target = d.gates[d.index];
  if (target === undefined) return 0;
  let diff = Math.abs(d.angle - target);
  if (diff > 180) diff = 360 - diff;
  const tol = job.tools.lube ? TUNE.dialTolLube : TUNE.dialTol;
  return diff <= tol ? 1 : Math.max(0, 1 - (diff - tol) / 50);
}

/** 弹子锁：现在按下去（当前这颗弹子在不在缝里） */
export function pinSet(job: Job): boolean {
  if (job.phase !== 'lock' || job.box.lock !== 'pins') return false;
  const p = job.lock.pins;
  if (p.index >= p.set.length) return false;
  const pos = Math.sin(p.phase[p.index]!);
  const win = job.tools.lube ? TUNE.pinWindowLube : TUNE.pinWindow;
  if (Math.abs(pos) <= win) {
    p.set[p.index] = true;
    p.index++;
    job.events.push({ t: 'pinSet', index: p.index, total: p.set.length });
    if (p.index >= p.set.length) openLock(job, false);
    return true;
  }
  job.stats.slips++;
  bump(job, 0.42);
  job.events.push({ t: 'pinSlip' });
  return false;
}

/** 当前这颗弹子的位置（−1..1；0 附近是缝） */
export function pinPos(job: Job, index: number): number {
  return Math.sin(job.lock.pins.phase[index] ?? 0);
}

function openLock(job: Job, drilled: boolean): void {
  job.lock.drilled = drilled;
  job.lock.progress = 1;
  job.hold = 'none';
  job.layer = 0;
  job.box.layers[0]!.opened = true;
  job.phase = 'loot';
  job.events.push({ t: 'lockOpen', drilled });
  job.events.push({ t: 'layerOpen', layer: 0, pried: false });
}

/** 掀绒布：half 0 左、1 右 */
export function peel(job: Job, half: number): void {
  need(job.phase === 'loot', t('现在没有绒布可掀'));
  const c = job.covers[job.layer]!;
  if (!c[half]) return;
  c[half] = false;
  const l = currentLayer(job)!;
  job.events.push({ t: 'peel', layer: job.layer, half, empty: l.items.filter((it) => coverOf(it) === half).length === 0 });
}

export function collect(job: Job, itemId: number): Item {
  need(job.phase === 'loot', t('现在拿不了'));
  const it = itemById(job.box, itemId);
  need(it !== null && !it.collected, t('没有这件东西'));
  need(uncovered(job, it!), t('还盖着呢'));
  it!.collected = true;
  job.table.push(itemId);
  job.streak++;
  job.events.push({ t: 'collect', item: it!, streak: job.streak, total: tableValue(job) });
  return it!;
}

/** 委托里的私藏：私吞（不调就是上交） */
export function skim(job: Job, itemId: number): void {
  if (!job.skimmed.includes(itemId)) job.skimmed.push(itemId);
}

/** 往下撬：开始拆这一层的底板。下面有没有东西，拆开才知道 */
export function beginPlate(job: Job): void {
  need(job.phase === 'loot', t('现在不能拆底板'));
  need(!busy(job), t('手上的动作还没做完'));
  job.phase = 'plate';
  job.plate = { progress: 0, pried: false };
  job.streak = 0;
}

/** 不拆了，回到掏宝（底板还没拆开时） */
export function cancelPlate(job: Job): void {
  if (job.phase !== 'plate') return;
  job.hold = 'none';
  job.phase = 'loot';
}

function plateDone(job: Job): void {
  const pried = job.plate!.pried;
  job.hold = 'none';
  const below = job.box.layers[job.layer + 1];
  if (below === undefined) {
    // 实心的：白忙一场，还把人家的箱子拆坏了
    job.stats.solidPry = true;
    job.phase = 'loot';
    job.plate = null;
    job.events.push({ t: 'solid' });
    // 撬棍在实心底上打滑，砸出好大一声
    if (pried) summon(job, 1.0, 0.5);
    return;
  }
  if (below.trap === 'relocker' && (job.lock.drilled || pried)) {
    job.phase = 'jam';
    job.torch = 0;
    job.events.push({ t: 'jam', fee: ACT.torch[job.box.act - 1]! });
    return;
  }
  afterPlate(job, below, pried);
}

function afterPlate(job: Job, below: Layer, pried: boolean): void {
  if (below.trap === 'mercury') {
    if (pried) {
      mercuryTrip(job);
      openLayer(job, below, pried);
    } else {
      job.phase = 'trap';
      job.trap = { kind: 'mercury', pos: (rngNext(job.r) < 0.5 ? -1 : 1) * 0.2, vel: 0, held: 0, input: 0, phase: rngRange(job.r, 0, 6.28) };
      job.events.push({ t: 'trap', kind: 'mercury', layer: below.index });
    }
    return;
  }
  if (below.trap === 'dye') {
    job.phase = 'trap';
    job.trap = { kind: 'dye', hover: -1, pulseIn: 0.2, cut: [false, false, false] };
    job.events.push({ t: 'trap', kind: 'dye', layer: below.index });
    return;
  }
  openLayer(job, below, pried);
}

function openLayer(job: Job, l: Layer, pried: boolean): void {
  job.layer = l.index;
  l.opened = true;
  job.plate = null;
  job.trap = null;
  job.phase = 'loot';
  job.events.push({ t: 'layerOpen', layer: l.index, pried });
}

function summon(job: Job, seconds: number, alert: number): void {
  job.blareUntil = job.time + seconds;
  const d = job.door;
  if (d === null) return;
  // 岔子是攒着的：第一次把人招来，警觉涨一半；还没消下去又出一次，门直接被撞开
  d.alert += alert;
  d.floor += alert;
  if (d.alert >= 1) {
    d.alert = 1;
    end(job, 'busted');
    return;
  }
  if (d.phase === 'away') {
    d.phase = 'approach';
    d.t = 0;
    d.listenFor = TUNE.listenSeconds + 1;
    d.visits++;
    job.events.push({ t: 'steps' });
  }
}

function mercuryTrip(job: Job): void {
  job.stats.tripped++;
  job.events.push({ t: 'mercuryTrip' });
  summon(job, 1.6, 0.5);
}

/** 水银开关：往哪边扶（−1 / 0 / 1） */
export function balance(job: Job, input: number): void {
  if (job.trap?.kind === 'mercury') job.trap.input = Math.max(-1, Math.min(1, input));
}

/** 染料弹：听诊器搭在第几根线上（−1 = 拿开） */
export function hoverWire(job: Job, wire: number): void {
  if (job.trap?.kind === 'dye') job.trap.hover = wire;
}

export function cutWire(job: Job, wire: number): boolean {
  need(job.phase === 'trap' && job.trap?.kind === 'dye', t('没有线可剪'));
  const below = job.box.layers[job.layer + 1]!;
  const pried = job.plate?.pried ?? false;
  if (wire === below.liveWire) {
    job.events.push({ t: 'trapSafe', kind: 'dye' });
    openLayer(job, below, pried);
    return true;
  }
  // 炸了：这一层染一片，桌上已经拿出来的也溅到（有隔离罩减半、溅不到桌上）
  const hood = job.tools.hood;
  let layerLoss = 0;
  for (const it of below.items) {
    const f = (it.mat === 'cash' ? TUNE.dyeLayerLoss.cash : TUNE.dyeLayerLoss.other) * (hood ? 0.5 : 1);
    const lost = Math.round(it.value * f);
    it.value -= lost;
    it.stained = true;
    layerLoss += lost;
    job.stats.stained++;
  }
  let tableLoss = 0;
  if (!hood) {
    for (const id of job.table) {
      const it = itemById(job.box, id)!;
      const lost = Math.round(it.value * TUNE.dyeTableLoss);
      it.value -= lost;
      it.stained = true;
      tableLoss += lost;
      job.stats.stained++;
    }
  }
  job.stats.blasts++;
  job.events.push({ t: 'dyeBlast', layerLoss, tableLoss });
  summon(job, 1.2, 0.5);
  openLayer(job, below, pried);
  return false;
}

/** 见好就收：带着桌上的东西结束这一单 */
export function cashOut(job: Job): void {
  if (job.phase === 'ended') return;
  end(job, 'cashed');
}

function end(job: Job, outcome: Outcome): void {
  job.phase = 'ended';
  job.hold = 'none';
  job.outcome = outcome;
  job.events.push({ t: 'end', outcome });
}

// ───────────────────────── 时间 ─────────────────────────

export function tick(job: Job, dt: number): void {
  if (job.phase === 'ended') return;
  job.time += dt;
  const tools = job.tools;
  let source = job.time < job.blareUntil ? 1 : 0;

  if (job.phase === 'lock') {
    if (job.hold === 'drill') {
      const secs = tools.carbon ? TUNE.drillSecondsCarbon : TUNE.drillSeconds;
      job.lock.progress += dt / secs;
      job.box.vibe += (tools.carbon ? TUNE.drillVibeCarbon : TUNE.drillVibe) * dt;
      source = Math.max(source, tools.carbon ? 0.7 : 0.9);
      cracks(job);
      if (job.lock.progress >= 1) openLock(job, true);
    } else if (job.box.lock === 'dial') {
      const d = job.lock.dial;
      d.still += dt;
      if (d.index < d.gates.length && dialNear(job) >= 1 && d.still >= TUNE.dialSettle) {
        d.index++;
        d.still = 0;
        job.events.push({ t: 'gate', index: d.index, total: d.gates.length });
        if (d.index >= d.gates.length) openLock(job, false);
      }
      job.stats.quietSeconds += dt;
    } else {
      const p = job.lock.pins;
      for (let i = 0; i < p.phase.length; i++) if (!p.set[i]) p.phase[i]! += p.speed[i]! * dt;
      job.stats.quietSeconds += dt;
    }
  } else if (job.phase === 'plate' && job.plate !== null) {
    if (job.hold === 'pry') {
      job.plate.pried = true;
      job.plate.progress += dt / TUNE.prySeconds;
      job.box.vibe += (TUNE.pryVibe / TUNE.prySeconds) * dt;
      source = Math.max(source, 1);
      cracks(job);
    } else if (job.hold === 'unscrew') {
      job.plate.progress += dt / (tools.lube ? TUNE.unscrewSecondsLube : TUNE.unscrewSeconds);
      job.stats.quietSeconds += dt;
    }
    if (job.plate.progress >= 1) plateDone(job);
  } else if (job.phase === 'jam') {
    if (job.hold === 'torch') {
      if (job.torch === 0) job.fees += ACT.torch[job.box.act - 1]!;
      job.torch += dt / TUNE.torchSeconds;
      source = Math.max(source, 0.85);
      if (job.torch >= 1) {
        job.hold = 'none';
        job.events.push({ t: 'torchDone' });
        const below = job.box.layers[job.layer + 1]!;
        // 死栓切掉了：这块底板上没有别的机关
        openLayer(job, below, job.plate?.pried ?? false);
      }
    }
  } else if (job.phase === 'trap' && job.trap !== null) {
    const tr = job.trap;
    if (tr.kind === 'mercury') {
      tr.phase += dt * 2.3;
      const drift = Math.sin(tr.phase) * 1.0 + Math.sin(tr.phase * 2.7 + 1) * 0.5;
      tr.vel += (drift + tr.input * 2.6) * dt;
      tr.vel *= Math.pow(0.25, dt);
      tr.pos += tr.vel * dt;
      if (Math.abs(tr.pos) <= 0.3) tr.held += dt;
      else tr.held = Math.max(0, tr.held - dt * 0.8);
      const below = job.box.layers[job.layer + 1]!;
      if (Math.abs(tr.pos) >= 1) {
        mercuryTrip(job);
        openLayer(job, below, false);
      } else if (tr.held >= TUNE.mercuryHold) {
        job.events.push({ t: 'trapSafe', kind: 'mercury' });
        openLayer(job, below, false);
      }
    } else if (tr.hover >= 0) {
      tr.pulseIn -= dt;
      if (tr.pulseIn <= 0) {
        tr.pulseIn = 0.62;
        const below = job.box.layers[job.layer + 1]!;
        const amp = Math.max(0.02, wireBase(job, below, tr.hover) + rngNormal(job.r) * (tools.scope ? 0.05 : 0.17));
        job.events.push({ t: 'pulse', wire: tr.hover, amp });
      }
    }
  }
  if ((job.phase as Phase) === 'ended') return;

  // 噪音：有声源立刻顶上去，没了很快掉回来
  if (source > 0) job.stats.loud += dt;
  job.noise = Math.max(source, job.noise * Math.exp(-dt / TUNE.noiseFall));
  if (job.noise < 0.005) job.noise = 0;

  const d = job.door;
  if (d !== null) {
    if (source > 0.5) d.loud += dt;
    d.t += dt;
    const heard = job.noise > TUNE.hearLine;
    if (d.phase === 'away') {
      d.nextIn -= dt * (1 + d.loud / TUNE.heatSeconds);
      d.alert = Math.max(d.floor, d.alert - TUNE.alertFall * dt);
      if (d.nextIn <= 0) {
        d.phase = 'approach';
        d.t = 0;
        d.listenFor = TUNE.listenSeconds;
        d.visits++;
        job.events.push({ t: 'steps' });
      }
    } else if (d.phase === 'approach') {
      if (d.t >= TUNE.approachSeconds) {
        d.phase = 'listen';
        d.t = 0;
        job.events.push({ t: 'listen' });
      }
    } else if (d.phase === 'listen') {
      if (heard) {
        if (d.alert < 1) {
          const before = d.alert;
          d.alert += TUNE.alertRise * dt;
          if (before === 0 || Math.floor(before * 4) !== Math.floor(d.alert * 4)) job.events.push({ t: 'heard' });
        }
        d.listenFor = Math.min(6, d.listenFor + dt * 0.7);
      }
      if (d.alert >= 1) {
        end(job, 'busted');
        return;
      }
      if (d.t >= d.listenFor) {
        d.phase = 'leave';
        d.t = 0;
        job.events.push({ t: 'leave' });
      }
    } else if (d.t >= TUNE.leaveSeconds) {
      const gap = TUNE.patrolGap[job.box.act >= 3 ? 1 : 0];
      d.phase = 'away';
      d.t = 0;
      d.nextIn = rngRange(job.r, gap[0], gap[1]);
    }
  }

  if (job.clock !== null) {
    job.clock -= dt;
    if (job.clock <= 0) {
      job.clock = 0;
      end(job, 'timeout');
    }
  }
}

/** 这一层往下撬的理由还在不在：材质、层数都不泄露，只给界面一个"下面有没有可拆的底板"的入口 */
export function describeMat(mat: keyof typeof MAT): string {
  return t(MAT[mat].name);
}
