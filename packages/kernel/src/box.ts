// i18n: strings
// 箱子：外壳 × 锁 × 1–3 层（明格、假底暗格、最底下的核心暗箱）× 每层的物件 × 假底上的机关。
// 模块化拼出来的——玩家学的是"读结构"，不是背某一只箱子。里面每件东西有重量、材质、松紧、怕不怕震：
// 探查（probe.ts）就照这些数算它们怎么动。
import { ACT, ITEM_NAMES, MAT, MATS } from './content';
import type { JobKind, Mat, Shell, TrapKind } from './content';
import { chance, pickOne, pickWeighted, rngInt, rngLogNormal, rngNext, rngRange } from './rng';
import type { Rng } from './rng';

export interface Item {
  id: number;
  name: string;
  mat: Mat;
  /** 千克 */
  mass: number;
  /** 完好时值多少 */
  base: number;
  /** 现在值多少（裂了、染了之后变少） */
  value: number;
  /** 成色：0 普通 1 好货 2 稀世 */
  grade: 0 | 1 | 2;
  /** 0–1：在格子里能滑多远（垫得越严实越小） */
  loose: number;
  pieces: number;
  fragile: boolean;
  /** 震到多少会裂（藏着的数） */
  tol: number;
  cracked: boolean;
  stained: boolean;
  collected: boolean;
  /** 不在清单上的私藏（只出现在暗格里） */
  secret: boolean;
  /** 在托盘里摆在哪（−1..1），画面用 */
  px: number;
  pz: number;
}

export interface Layer {
  index: number;
  items: Item[];
  /** 这一层垫了多少绒布 / 泡棉（0–1）：闷声 */
  padding: number;
  /** 盖在这一层上面那块底板的机关（第 0 层没有） */
  trap: TrapKind | null;
  /** 染料弹的三根线里哪根是火线 */
  liveWire: number;
  /** 另外两根线各有多"像"火线（0–1，听诊时的干扰） */
  wireNoise: readonly [number, number, number];
  /** 诱饵格：空的或只有点破烂，专门骗人往下撬 */
  decoy: boolean;
  opened: boolean;
}

export type LockKind = 'dial' | 'pins';

export interface Box {
  id: number;
  title: string;
  kind: JobKind;
  act: number;
  shell: Shell;
  lock: LockKind;
  layers: Layer[];
  /** 累计受了多少震（电钻、撬棍、猛摇） */
  vibe: number;
}

export interface BoxSpec {
  kind: JobKind;
  act: number;
  /** 值钱的倍数（高价死箱 > 1） */
  rich?: number;
  /** 指定层数；不写按幕抽 */
  layers?: number;
  /** 指定每一层的机关（调试、教学用）；不写按幕抽 */
  traps?: readonly (TrapKind | null)[];
  /** 不要诱饵格（教学用） */
  noDecoy?: boolean;
  title?: string;
}

const TITLES: Readonly<Record<JobKind, readonly string[]>> = {
  commission: ['钟表匠遗留的旧箱', '老旅馆失主寄存匣', '古董书商的密码盒', '律所的遗嘱保险盒', '教堂地窖的旧匣', '银行法拍的机械保险箱'],
  auction: ['查封码头的海关箱', '破产富商的无主夜箱', '流拍的加密金库箱', '旧银行托管保险箱'],
  site: ['查封仓库里的死箱', '豪门地下室的壁箱', '码头集装箱里的铁柜', '停业当铺的后屋柜'],
  black: ['无标装甲黑箱', '财团的暗账防爆箱', '洗钱集团的染料箱', '红狮帮的核心死箱'],
};

let NEXT_BOX = 1;

function gradeOf(r: Rng, depth: number, rich: number): 0 | 1 | 2 {
  const x = rngNext(r) + depth * 0.16 + (rich > 1 ? 0.12 : 0);
  return x > 1.08 ? 2 : x > 0.6 ? 1 : 0;
}

function makeItem(r: Rng, id: number, mat: Mat, tier: number, depth: number, padding: number, rich: number): Item {
  const d = MAT[mat];
  const grade = gradeOf(r, depth, rich);
  const mass = rngRange(r, d.mass[0], d.mass[1]);
  // 值 = 重量 × 每千克的价 × 这一幕 / 这一层的倍数 × 成色 × 一点运气。同样的声音、同样的重量，值多少还有得猜
  const gradeMult = [0.8, 1.25, 2.2][grade]!;
  const base = Math.max(10, Math.round((mass * d.perKg * tier * gradeMult * rngLogNormal(r, 0.18)) / 10) * 10);
  const loose = Math.max(0, Math.min(1, rngRange(r, 0.35, 1) * (1 - padding)));
  return {
    id,
    name: pickOne(r, ITEM_NAMES[mat][grade]!),
    mat,
    mass,
    base,
    value: base,
    grade,
    loose,
    pieces: d.pieces[0] + rngInt(r, d.pieces[1] - d.pieces[0] + 1),
    fragile: d.fragile,
    tol: (0.75 + rngNext(r) * 1.0) * (1 + 2.2 * padding) + depth * 0.5,
    cracked: false,
    stained: false,
    collected: false,
    secret: false,
    px: 0,
    pz: 0,
  };
}

const TRAP_WEIGHTS: readonly (readonly [TrapKind | null, number])[][] = [
  [[null, 0.72], ['mercury', 0.14], ['relocker', 0.14], ['dye', 0]],
  [[null, 0.3], ['dye', 0.32], ['mercury', 0.2], ['relocker', 0.18]],
  [[null, 0.08], ['dye', 0.46], ['mercury', 0.24], ['relocker', 0.22]],
];

function layout(items: Item[]): void {
  const n = items.length;
  const cols = n <= 3 ? n : Math.ceil(n / 2);
  items.forEach((it, i) => {
    const rowN = i < cols ? cols : n - cols;
    const c = i < cols ? i : i - cols;
    it.px = rowN <= 1 ? 0 : (c / (rowN - 1)) * 2 - 1;
    it.pz = n <= 3 ? 0 : i < cols ? -0.5 : 0.5;
  });
}

export function generateBox(r: Rng, spec: BoxSpec): Box {
  const act = spec.act;
  const ai = act - 1;
  const rich = spec.rich ?? 1;
  const kind = spec.kind;
  const shell: Shell = kind === 'black' ? 'armored' : kind === 'commission' ? (act === 1 ? (chance(r, 0.7) ? 'wood' : 'steel') : 'steel') : rich > 1 ? 'armored' : chance(r, 0.25) ? 'wood' : 'steel';
  // 层数：第一幕多半一两层，越往后越深
  const layerWeights = kind === 'black' ? [0.05, 0.4, 0.55] : act === 1 ? [0.5, 0.42, 0.08] : [0.22, 0.48, 0.3];
  const nLayers = spec.layers ?? pickWeighted(r, layerWeights) + 1;
  const tier = ACT.tier[ai]! * rich;
  const primary = pickOne(r, MATS);
  let nextId = 1;
  const layers: Layer[] = [];
  for (let k = 0; k < nLayers; k++) {
    const padding = pickOne(r, [0, 0, 0, 0.35, 0.35, 0.75]);
    // 诱饵格：只在暗格里出现；最底下那层更常是真货
    const decoy = k > 0 && spec.noDecoy !== true && chance(r, k === nLayers - 1 ? 0.2 : 0.3);
    let trap: TrapKind | null = null;
    if (k > 0) {
      if (spec.traps !== undefined) trap = spec.traps[k] ?? null;
      else {
        const w = TRAP_WEIGHTS[ai]!;
        trap = w[pickWeighted(r, w.map((x) => x[1]))]![0];
        // 诱饵格十有八九带着机关——它就是拿来罚贪心的
        if (decoy && trap === null && chance(r, 0.7)) trap = act === 1 ? 'mercury' : pickOne(r, ['dye', 'mercury'] as const);
      }
    }
    const items: Item[] = [];
    const count = decoy ? (chance(r, 0.5) ? 0 : 1) : k === 0 ? 2 + rngInt(r, 3) : 2 + rngInt(r, 2);
    for (let i = 0; i < count; i++) {
      const mat = chance(r, 0.55) ? primary : pickOne(r, MATS);
      const it = makeItem(r, nextId++, mat, tier * Math.pow(ACT.layerMult, k) * (decoy ? 0.12 : 1), k, padding, rich);
      items.push(it);
    }
    // 暗格里偶尔有一件不在清单上的私藏
    if (k > 0 && !decoy && act >= 1 && chance(r, k === nLayers - 1 ? 0.45 : 0.15)) {
      const it = makeItem(r, nextId++, pickOne(r, ['glass', 'coin', 'bullion'] as const), tier * Math.pow(ACT.layerMult, k) * 1.5, k + 1, padding, rich);
      it.secret = true;
      items.push(it);
    }
    layout(items);
    const live = rngInt(r, 3);
    layers.push({
      index: k,
      items,
      padding,
      trap,
      liveWire: live,
      wireNoise: [rngNext(r), rngNext(r), rngNext(r)],
      decoy,
      opened: false,
    });
  }
  return {
    id: NEXT_BOX++,
    title: spec.title ?? pickOne(r, TITLES[kind]),
    kind,
    act,
    shell,
    lock: shell === 'armored' ? 'pins' : chance(r, 0.5) ? 'dial' : 'pins',
    layers,
    vibe: 0,
  };
}

/** 箱里还没拿出来的东西现在一共值多少 */
export function remainingValue(box: Box, fromLayer = 0): number {
  let v = 0;
  for (const l of box.layers) if (l.index >= fromLayer) for (const it of l.items) if (!it.collected) v += it.value;
  return v;
}

/** 一开始完好时一共值多少 */
export function fullValue(box: Box): number {
  let v = 0;
  for (const l of box.layers) for (const it of l.items) v += it.base;
  return v;
}

/** 箱子连里面的东西一共多重（千克） */
export function totalMass(box: Box, shellMass: number): number {
  let m = shellMass;
  for (const l of box.layers) for (const it of l.items) if (!it.collected) m += it.mass;
  return m;
}

export function itemById(box: Box, id: number): Item | null {
  for (const l of box.layers) for (const it of l.items) if (it.id === id) return it;
  return null;
}
