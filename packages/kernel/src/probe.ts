// i18n: strings
// 读箱：敲、摇、倾、掂。不是查表——箱里每件东西按自己的重量、摩擦、弹性、松紧在一条轴上滑、撞箱壁，
// 这里把这一小段运动算出来，吐出一串"撞击事件"（什么材质、多重、多快、什么时候、透出来多响）和一条重心偏移的曲线。
// 声音照这些事件现合成，箱子的抖动、仪表上的波形也都从同一串事件来：听到的、看到的是同一件事。
// 读数是证据不是答案：垫了绒布的东西几乎不响，厚壳把声音闷掉一半，假底上压着重物回声就弱，每次的响度还带一点抖动。
import { MAT, SHELL, TUNE } from './content';
import type { Mat } from './content';
import type { Box } from './box';
import { rngLogNormal, rngNext, rngNormal } from './rng';
import type { Rng } from './rng';

export type ProbeAction = 'knockSide' | 'knockBottom' | 'shake' | 'tiltL' | 'tiltR' | 'heft';
export const PROBE_NAME: Readonly<Record<ProbeAction, string>> = { knockSide: '敲箱壁', knockBottom: '敲箱底', shake: '摇一摇', tiltL: '向左倾', tiltR: '向右倾', heft: '掂分量' };

/**
 * impact 硬东西撞箱壁；slosh 液体晃荡；shell 箱壳本身被敲响；cavity 箱底下面的空腔回声；
 * ring 玻璃被敲击带着共鸣；tick 机关的滴答
 */
export type EventKind = 'impact' | 'slosh' | 'shell' | 'cavity' | 'ring' | 'tick' | 'crack';

export interface ProbeEvent {
  /** 从动作开始算的秒 */
  t: number;
  kind: EventKind;
  /** 是什么撞的（箱壳、空腔、滴答没有材质） */
  mat: Mat | null;
  /** 这一下撞上去的那一块多重（千克） */
  mass: number;
  /** 撞上去多快（米 / 秒） */
  speed: number;
  /** 透到箱外有多响（0–1）：已经算过垫料、层数、箱壳 */
  gain: number;
  /** 余音多长（秒） */
  ring: number;
  /** 来自第几层 */
  layer: number;
  /** 偏哪一边（−1 左、1 右） */
  pan: number;
}

export interface Trace {
  action: ProbeAction;
  duration: number;
  events: ProbeEvent[];
  /** 重心往哪边偏了多少：每 0.05 秒一个数（千克·米，左负右正） */
  shift: number[];
  /** 掂出来的总重（千克，带一点误差）；别的动作是 null */
  weight: number | null;
}

export interface ProbeContext {
  /** 用着听诊器：所有动静放大 */
  scope: boolean;
  /** 已经开到第几层（−1 = 还封着）：这一层往上的底板都拿掉了 */
  openLayer: number;
}

const SHIFT_DT = 0.05;
const HALF = 0.1; // 物件最多能滑多远（米）

function emit(out: ProbeEvent[], e: ProbeEvent, amp: number): void {
  const gain = Math.min(1, e.gain * amp);
  if (gain < TUNE.floor) return;
  out.push({ ...e, gain });
}

/**
 * 做一次探查。会给箱子攒震动（摇），不改别的。r 只用来给响度加一点抖动。
 */
export function probe(box: Box, action: ProbeAction, ctx: ProbeContext, r: Rng): Trace {
  const shell = SHELL[box.shell];
  const amp = ctx.scope ? 2.1 : 1;
  const events: ProbeEvent[] = [];
  const duration = TUNE.probeSeconds[action];
  const shift = new Array<number>(Math.ceil(duration / SHIFT_DT)).fill(0);
  let weight: number | null = null;
  // 每一层的声音往外透要过几道：上面每多一块没拿掉的底板、每多一层垫料，都再闷一道
  const passOf = (layer: number, padding: number): number => {
    const plates = Math.max(0, layer - Math.max(0, ctx.openLayer));
    return shell.pass * Math.pow(TUNE.layerPass, plates) * (1 - 0.8 * padding);
  };
  const jitter = (): number => rngLogNormal(r, 0.12);
  let contentMass = 0;
  for (const l of box.layers) for (const it of l.items) if (!it.collected) contentMass += it.mass;

  if (action === 'heft') {
    weight = (shell.mass + contentMass) * (1 + rngNormal(r) * 0.04);
  }

  if (action === 'tiltL' || action === 'tiltR') {
    const dir = action === 'tiltL' ? -1 : 1;
    const TAN = 0.38;
    const RAMP = 0.5;
    for (const l of box.layers) {
      const pass = passOf(l.index, l.padding);
      for (const it of l.items) {
        if (it.collected) continue;
        const d = MAT[it.mat];
        if (it.mat === 'liquid') {
          // 液体：跟着斜过去晃一下，放平时再回一下；重心来回荡
          const g = 0.5 * Math.sqrt(it.mass) * d.loud * pass;
          emit(events, { t: 0.32, kind: 'slosh', mat: 'liquid', mass: it.mass, speed: 0.5, gain: g * jitter(), ring: d.ring, layer: l.index, pan: dir * 0.6 }, amp);
          emit(events, { t: 1.42, kind: 'slosh', mat: 'liquid', mass: it.mass, speed: 0.35, gain: g * 0.7 * jitter(), ring: d.ring, layer: l.index, pan: -dir * 0.4 }, amp);
          for (let i = 0; i < shift.length; i++) {
            const t = i * SHIFT_DT;
            shift[i]! += dir * it.mass * 0.03 * Math.sin(Math.min(t, 1.9) * 5.2) * Math.exp(-t * 0.9);
          }
          continue;
        }
        const mu = d.fric * (1 + 0.5 * l.padding);
        const travel = it.loose * HALF;
        if (mu >= TAN * 0.95 || travel < 0.004) continue; // 斜成这样也不滑（纸钞、塞紧的东西）：一点声音没有
        const a = 9.8 * (0.355 - 0.654 * mu);
        const t0 = RAMP * (mu / TAN);
        const pieceMass = it.mass / it.pieces;
        for (let p = 0; p < it.pieces; p++) {
          const dp = travel * (0.75 + 0.5 * rngNext(r));
          const tt = Math.sqrt((2 * dp) / a);
          let v = a * tt;
          let t = t0 + tt;
          // 撞上箱壁，弹回来再撞，越来越轻
          for (let b = 0; b < 4 && v > 0.07; b++) {
            emit(events, { t, kind: 'impact', mat: it.mat, mass: pieceMass, speed: v, gain: 1.6 * d.loud * Math.sqrt(pieceMass) * v * pass * jitter(), ring: d.ring, layer: l.index, pan: dir * 0.8 }, amp);
            v *= d.rest;
            t += 0.04 + (2 * v) / Math.max(0.5, a);
          }
          // 重心：这一块从 t0 起滑到头
          for (let i = 0; i < shift.length; i++) {
            const tm = i * SHIFT_DT;
            const x = tm <= t0 ? 0 : Math.min(dp, 0.5 * a * (tm - t0) * (tm - t0));
            const back = tm > 1.4 ? Math.max(0, 1 - (tm - 1.4) / 0.4) : 1;
            shift[i]! += dir * pieceMass * x * back;
          }
        }
      }
      // 水银开关 / 染料弹：一小滴东西跟着滚（听起来就像箱里有一点液体）
      if (l.trap !== null && !l.opened && (l.trap === 'mercury' || l.trap === 'dye')) {
        const m = l.trap === 'dye' ? 0.25 : 0.03;
        const pass0 = shell.pass * Math.pow(TUNE.layerPass, Math.max(0, l.index - 1 - Math.max(0, ctx.openLayer)));
        emit(events, { t: 0.3, kind: 'slosh', mat: 'liquid', mass: m, speed: 0.4, gain: 0.5 * Math.sqrt(m) * MAT.liquid.loud * pass0 * jitter(), ring: 0.2, layer: l.index, pan: dir * 0.5 }, amp);
      }
    }
  }

  if (action === 'shake') {
    box.vibe += TUNE.shakeVibe;
    for (const l of box.layers) {
      const pass = passOf(l.index, l.padding);
      for (const it of l.items) {
        if (it.collected) continue;
        const d = MAT[it.mat];
        if (it.mat === 'liquid') {
          const g = 0.6 * Math.sqrt(it.mass) * d.loud * pass;
          for (let c = 0; c < 3; c++) emit(events, { t: 0.2 + c * 0.5, kind: 'slosh', mat: 'liquid', mass: it.mass, speed: 0.7, gain: g * jitter(), ring: d.ring, layer: l.index, pan: c % 2 === 0 ? -0.5 : 0.5 }, amp);
          continue;
        }
        const travel = it.loose * HALF;
        if (travel < 0.003) continue;
        const a = Math.max(2, 14 - d.fric * 9.8);
        const pieceMass = it.mass / it.pieces;
        for (let p = 0; p < it.pieces; p++) {
          const dp = travel * (0.75 + 0.5 * rngNext(r));
          const v = Math.min(1.2, Math.sqrt(2 * a * dp));
          // 来回三趟，每半趟撞一边
          for (let h = 0; h < 6; h++) {
            if (it.pieces > 2 && (h + p) % 2 === 1) continue; // 小块多的不必每块每趟都记
            const t = 0.12 + h * 0.25 + rngNext(r) * 0.07;
            emit(events, { t, kind: 'impact', mat: it.mat, mass: pieceMass, speed: v, gain: 1.6 * d.loud * Math.sqrt(pieceMass) * v * pass * jitter(), ring: d.ring, layer: l.index, pan: h % 2 === 0 ? -0.8 : 0.8 }, amp);
          }
        }
      }
      if (l.trap !== null && !l.opened && (l.trap === 'mercury' || l.trap === 'dye')) {
        const m = l.trap === 'dye' ? 0.25 : 0.03;
        const pass0 = shell.pass * Math.pow(TUNE.layerPass, Math.max(0, l.index - 1 - Math.max(0, ctx.openLayer)));
        for (let c = 0; c < 2; c++) emit(events, { t: 0.25 + c * 0.55, kind: 'slosh', mat: 'liquid', mass: m, speed: 0.6, gain: 0.6 * Math.sqrt(m) * MAT.liquid.loud * pass0 * jitter(), ring: 0.2, layer: l.index, pan: 0 }, amp);
      }
    }
  }

  if (action === 'knockSide' || action === 'knockBottom') {
    // 箱壳自己的一声：装得越满，余音越短
    const fill = Math.min(1, contentMass / 8);
    emit(events, { t: 0, kind: 'shell', mat: null, mass: shell.mass, speed: 1, gain: (action === 'knockSide' ? 0.8 : 0.65) / amp, ring: shell.ring * (1 - 0.6 * fill), layer: -1, pan: 0 }, amp);
    if (action === 'knockSide') {
      for (const l of box.layers) {
        const pass = passOf(l.index, l.padding);
        for (const it of l.items) {
          // 玻璃跟着共鸣：敲一下箱壁，里面"叮"地应一声
          if (it.collected || it.mat !== 'glass' || it.cracked) continue;
          emit(events, { t: 0.05, kind: 'ring', mat: 'glass', mass: it.mass, speed: 0.2, gain: 0.34 * Math.sqrt(it.mass) * pass * jitter(), ring: MAT.glass.ring, layer: l.index, pan: 0 }, amp);
        }
        // 死栓里有一片玻璃：也会应一声，很轻
        if (l.trap === 'relocker' && !l.opened) emit(events, { t: 0.06, kind: 'ring', mat: 'glass', mass: 0.05, speed: 0.2, gain: 0.075 * shell.pass * jitter(), ring: 0.4, layer: l.index, pan: 0 }, amp);
      }
    } else {
      // 敲箱底：下面要是还有一格，空腔会回一声。上面压得越重、下面装得越满，回声越弱；没有暗格时偶尔也会有一点似是而非的杂音
      const cur = Math.max(0, ctx.openLayer);
      const below = box.layers[cur + 1];
      let loadAbove = 0;
      for (const it of box.layers[cur]!.items) if (!it.collected) loadAbove += it.mass;
      const shellFactor = box.shell === 'wood' ? 1 : box.shell === 'steel' ? 0.85 : 0.62;
      let g: number;
      if (below !== undefined && !below.opened) {
        let massBelow = 0;
        for (const l of box.layers) if (l.index > cur) for (const it of l.items) massBelow += it.mass;
        g = (0.5 - 0.3 * Math.min(1, massBelow / 5)) * (1 - 0.55 * Math.min(1, loadAbove / 6)) * shellFactor + rngNormal(r) * 0.1;
      } else g = Math.abs(rngNormal(r)) * 0.1;
      emit(events, { t: 0.07, kind: 'cavity', mat: null, mass: 0, speed: 0, gain: Math.max(0, g), ring: 0.5, layer: cur + 1, pan: 0 }, amp);
    }
  }

  // 染料弹的定时器：一直在滴答，很轻，基本要靠听诊器
  for (const l of box.layers) {
    if (l.trap !== 'dye' || l.opened) continue;
    const pass0 = shell.pass * Math.pow(TUNE.layerPass, Math.max(0, l.index - 1 - Math.max(0, ctx.openLayer)));
    for (let t = 0.2; t < duration; t += 0.5) emit(events, { t, kind: 'tick', mat: null, mass: 0, speed: 0, gain: 0.05 * pass0, ring: 0.02, layer: l.index, pan: 0 }, amp);
  }

  events.sort((a, b) => a.t - b.t);
  return { action, duration, events, shift, weight };
}

/** 摇、钻、撬之后：哪些易碎品被震裂了。裂了的值只剩三成，返回这一次新裂的 */
export function settleVibe(box: Box): number[] {
  const out: number[] = [];
  for (const l of box.layers) {
    for (const it of l.items) {
      if (!it.fragile || it.cracked || it.collected) continue;
      if (box.vibe > it.tol) {
        it.cracked = true;
        it.value = Math.round(it.value * TUNE.crackKeep);
        out.push(it.id);
      }
    }
  }
  return out;
}
