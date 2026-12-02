// 声音：全部现合成（WebAudio），没有素材也能跑；有生成的音效时（useSamples）给"不带信息"的那几样垫一层真实的质感。
// 读箱的声音是从内核的撞击事件来的：一次探查吐出一串事件（什么材质、多重、多快、透出来多响、余音多长），
// scheduleTrace 把每个事件合成一个音——金币是一串又高又脆的金属碎响，纸钞是一下很闷的"噗"，玻璃是带长余音的"叮"，
// 金砖是一声低而短的闷撞，液体是一阵晃荡；箱壳被敲响、底下的空腔回一声、机关在滴答。
// 这个函数不认"箱里是什么"，只认事件：听到的就是内核算出来的那一段运动。它也能在 OfflineAudioContext 里跑——
// 声音分不分得清的验收（apps/web/qa/audio.mjs）量的就是这里合成出来的东西。
import type { Mat, ProbeEvent, Shell, Trace } from '@vault/kernel';

type AC = BaseAudioContext;

const NOISE = new WeakMap<AC, AudioBuffer>();
function noiseBuffer(ac: AC): AudioBuffer {
  let b = NOISE.get(ac);
  if (b === undefined) {
    b = ac.createBuffer(1, Math.floor(ac.sampleRate * 1.5), ac.sampleRate);
    const d = b.getChannelData(0);
    let s = 0x2545f491;
    for (let i = 0; i < d.length; i++) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      d[i] = ((s >>> 0) / 4294967296) * 2 - 1;
    }
    NOISE.set(ac, b);
  }
  return b;
}

function env(ac: AC, out: AudioNode, when: number, peak: number, attack: number, decay: number): GainNode {
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), when + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, when + attack + decay);
  g.connect(out);
  return g;
}

function tone(ac: AC, out: AudioNode, when: number, f0: number, f1: number, peak: number, attack: number, decay: number, type: OscillatorType = 'sine'): void {
  const o = ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, when);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), when + attack + decay);
  o.connect(env(ac, out, when, peak, attack, decay));
  o.start(when);
  o.stop(when + attack + decay + 0.05);
}

function noise(ac: AC, out: AudioNode, when: number, type: BiquadFilterType, f0: number, f1: number, q: number, peak: number, attack: number, decay: number): void {
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer(ac);
  src.loop = true;
  const f = ac.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, when);
  if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), when + attack + decay);
  src.connect(f);
  f.connect(env(ac, out, when, peak, attack, decay));
  src.start(when, (when * 7.13) % 1.2);
  src.stop(when + attack + decay + 0.05);
}

/** 一点随机，但只跟这个事件有关（离线渲染和实时放出来的是同一个音） */
function wobble(e: ProbeEvent, k: number): number {
  const x = Math.sin((e.t * 127.1 + e.mass * 311.7 + e.speed * 74.7 + k * 19.19) * 43758.5453);
  return x - Math.floor(x);
}

/** 一个撞击事件 → 一个音。pan −1..1；shell 是箱壳（箱壳被敲响的那一声随它变） */
export function playEvent(ac: AC, out: AudioNode, e: ProbeEvent, when: number, shell: Shell): void {
  const a = Math.min(1, e.gain);
  let dest: AudioNode = out;
  if ('createStereoPanner' in ac && e.pan !== 0) {
    const p = ac.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, e.pan * 0.7));
    p.connect(out);
    dest = p;
  }
  const w = wobble(e, 1);
  if (e.kind === 'shell') {
    if (shell === 'wood') {
      noise(ac, dest, when, 'bandpass', 760, 520, 2.5, a * 0.9, 0.002, 0.05 + e.ring * 0.5);
      tone(ac, dest, when, 210, 150, a * 0.5, 0.002, 0.06 + e.ring * 0.6);
    } else if (shell === 'steel') {
      for (const [f, k] of [[540, 1], [1330, 0.55], [2170, 0.3]] as const) tone(ac, dest, when, f, f * 0.995, a * 0.4 * k, 0.001, 0.05 + e.ring * 1.2 * k);
      noise(ac, dest, when, 'highpass', 2600, 2600, 0.7, a * 0.3, 0.001, 0.02);
    } else {
      tone(ac, dest, when, 250, 190, a * 0.7, 0.002, 0.05 + e.ring * 0.7);
      tone(ac, dest, when, 640, 600, a * 0.25, 0.001, 0.04 + e.ring * 0.4);
      noise(ac, dest, when, 'lowpass', 900, 500, 0.7, a * 0.4, 0.002, 0.03);
    }
    return;
  }
  if (e.kind === 'cavity') {
    // 空腔：敲击之后拖着一条低而长的尾巴
    tone(ac, dest, when, 132, 118, a * 1.1, 0.02, 0.35 + e.ring * 0.5);
    noise(ac, dest, when, 'bandpass', 260, 200, 5, a * 0.5, 0.015, 0.3);
    return;
  }
  if (e.kind === 'tick') {
    tone(ac, dest, when, 2300, 2300, a * 1.6, 0.0005, 0.012, 'square');
    return;
  }
  if (e.kind === 'crack') {
    noise(ac, dest, when, 'highpass', 3800, 6000, 0.8, 0.6, 0.001, 0.12);
    for (let i = 0; i < 4; i++) tone(ac, dest, when + i * 0.018, 3200 + i * 870, 3000 + i * 800, 0.22, 0.001, 0.2);
    return;
  }
  const mat: Mat = e.mat ?? 'coin';
  if (e.kind === 'ring' || mat === 'glass') {
    // 玻璃：几个不成倍数的纯音，余音长
    const base = 1750 * Math.pow(0.4 / Math.max(0.05, e.mass), 0.18) * (0.94 + w * 0.12);
    for (const [k, amp] of [[1, 1], [1.62, 0.55], [2.41, 0.32]] as const) tone(ac, dest, when, base * k, base * k * 0.999, a * 0.42 * amp, 0.001, (e.kind === 'ring' ? 0.5 : 0.3) + e.ring * 0.7 * (1 / k));
    if (e.kind !== 'ring') noise(ac, dest, when, 'highpass', 5000, 5000, 0.7, a * 0.25, 0.0008, 0.012);
    return;
  }
  if (e.kind === 'slosh' || mat === 'liquid') {
    // 液体：一阵慢起慢落的晃荡，带两个往上跑的小泡
    noise(ac, dest, when, 'bandpass', 380, 760, 1.6, a * 2.6, 0.09, 0.3);
    noise(ac, dest, when + 0.12, 'bandpass', 520, 320, 2.2, a * 1.6, 0.08, 0.26);
    tone(ac, dest, when + 0.06 + w * 0.05, 420, 760, a * 0.8, 0.02, 0.07);
    tone(ac, dest, when + 0.2 + w * 0.05, 520, 900, a * 0.6, 0.02, 0.06);
    return;
  }
  if (mat === 'coin') {
    // 金币：又高又脆的金属碎响，越小的越尖
    const base = 4300 * Math.pow(0.2 / Math.max(0.03, e.mass), 0.2) * (0.9 + w * 0.2);
    tone(ac, dest, when, base, base * 0.998, a * 0.5, 0.0006, 0.05 + e.ring * 0.5);
    tone(ac, dest, when, base * 1.47, base * 1.47, a * 0.3, 0.0006, 0.04 + e.ring * 0.3);
    tone(ac, dest, when, base * 2.09, base * 2.09, a * 0.16, 0.0006, 0.03);
    noise(ac, dest, when, 'highpass', 6500, 6500, 0.7, a * 0.35, 0.0006, 0.018);
    return;
  }
  if (mat === 'cash') {
    // 纸钞：一下很闷的"噗"，没有余音
    noise(ac, dest, when, 'lowpass', 520, 260, 0.6, a * 2.0, 0.006, 0.07);
    tone(ac, dest, when, 150, 95, a * 0.6, 0.006, 0.05);
    // 纸的沙沙：中频的一小撮，和金砖那种纯低频的闷撞分开
    noise(ac, dest, when + 0.004, 'bandpass', 1500, 1100, 0.9, a * 1.3, 0.004, 0.05);
    return;
  }
  // 金砖：低而短的一声闷撞，前面带一点硬
  tone(ac, dest, when, 96, 58, a * 1.0, 0.003, 0.16);
  tone(ac, dest, when, 190, 120, a * 0.35, 0.002, 0.07);
  noise(ac, dest, when, 'lowpass', 420, 180, 0.7, a * 0.6, 0.002, 0.045);
}

/** 把一次探查的全部事件排上时间线 */
export function scheduleTrace(ac: AC, out: AudioNode, trace: Trace, when: number, shell: Shell): void {
  // 太密的时候（一袋金币摇起来几十下）只排最响的那些：听感一样，省得爆音
  const ev = trace.events.length > 48 ? [...trace.events].sort((a, b) => b.gain - a.gain).slice(0, 48) : trace.events;
  for (const e of ev) playEvent(ac, out, e, when + e.t, shell);
}

export interface Sound {
  unlock(): void;
  toggleMute(): boolean;
  trace(trace: Trace, shell: Shell): void;
  one(e: ProbeEvent, shell: Shell): void;
  dialTick(near: number): void;
  gate(): void;
  pinSet(): void;
  pinSlip(): void;
  lockOpen(): void;
  /** 一直响着的工具声：按住才有 */
  setLoop(kind: 'none' | 'drill' | 'pry' | 'unscrew' | 'torch', carbon: boolean): void;
  peel(): void;
  pickup(mat: Mat, streak: number, grade: number): void;
  bigFind(): void;
  plateOff(): void;
  solid(): void;
  pulse(amp: number): void;
  cut(ok: boolean): void;
  blast(): void;
  alarm(): void;
  step(pan: number, near: number): void;
  heartbeat(): void;
  heard(): void;
  bust(): void;
  cash(amount: number): void;
  click(): void;
  deny(): void;
  gavel(): void;
  bid(mine: boolean): void;
  safe(): void;
  /** 环境声：0 铺子里的雨、2 / 3 现场的低鸣 */
  ambience(mood: number): void;
}

export class NullSound implements Sound {
  unlock(): void {}
  toggleMute(): boolean {
    return true;
  }
  trace(): void {}
  one(): void {}
  dialTick(): void {}
  gate(): void {}
  pinSet(): void {}
  pinSlip(): void {}
  lockOpen(): void {}
  setLoop(): void {}
  peel(): void {}
  pickup(): void {}
  bigFind(): void {}
  plateOff(): void {}
  solid(): void {}
  pulse(): void {}
  cut(): void {}
  blast(): void {}
  alarm(): void {}
  step(): void {}
  heartbeat(): void {}
  heard(): void {}
  bust(): void {}
  cash(): void {}
  click(): void {}
  deny(): void {}
  gavel(): void {}
  bid(): void {}
  safe(): void {}
  ambience(): void {}
}

/** 一条读进来的生成音效：响度拉平到同一个峰值、跳过开头的空白 */
interface Clip {
  buf: AudioBuffer;
  gain: number;
  offset: number;
}

function peakOf(buf: AudioBuffer): number {
  let peak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]!));
  }
  return peak;
}

function trimmed(buf: AudioBuffer): Clip {
  const peak = peakOf(buf);
  const d = buf.getChannelData(0);
  let first = 0;
  while (first < d.length && Math.abs(d[first]!) < peak * 0.06) first++;
  return { buf, gain: Math.min(6, 0.6 / Math.max(1e-4, peak)), offset: Math.max(0, first / buf.sampleRate - 0.005) };
}

/** 环境声做成无缝循环：把开头的两秒叠到结尾上（等功率），首尾按采样接上 */
function seamless(ac: AC, buf: AudioBuffer): Clip {
  const sr = buf.sampleRate;
  const xf = Math.min(Math.floor(sr * 2), Math.floor(buf.length / 4));
  const n = buf.length - xf;
  const out = ac.createBuffer(buf.numberOfChannels, n, sr);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const x = buf.getChannelData(c);
    const y = out.getChannelData(c);
    for (let i = 0; i < n; i++) y[i] = x[i + xf]!;
    for (let j = 0; j < xf; j++) {
      const t = j / xf;
      y[n - xf + j] = x[buf.length - xf + j]! * Math.cos((t * Math.PI) / 2) + x[j]! * Math.sin((t * Math.PI) / 2);
    }
  }
  return { buf: out, gain: Math.min(8, 0.6 / Math.max(1e-4, peakOf(out))), offset: 0 };
}

/** 生成的音效清单：名字 → 几个可以轮着放的文件 */
export type SampleManifest = Record<string, string[]>;

/** 捡东西的音阶：连着拿音越来越高（五声音阶，不会难听） */
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];

export class SynthSound implements Sound {
  private ac: AudioContext | null = null;
  private master: GainNode | null = null;
  private muted = false;
  private loop: { kind: string; stop: () => void } | null = null;
  private amb: { mood: number; stop: () => void } | null = null;
  private wantMood = -1;
  private readonly samples = new Map<string, Clip[]>();
  private pending: { manifest: SampleManifest; urlOf: (file: string) => string | null } | null = null;
  /** 调试：一共放过几次生成的音效 */
  samplesPlayed = 0;

  /** 调试：读进来了哪些生成的音效 */
  get loaded(): string[] {
    return [...this.samples.keys()];
  }

  private ctx(): AudioContext | null {
    return this.ac;
  }

  unlock(): void {
    if (this.ac === null) {
      try {
        this.ac = new AudioContext();
        this.master = this.ac.createGain();
        this.master.gain.value = this.muted ? 0 : 0.8;
        const comp = this.ac.createDynamicsCompressor();
        comp.threshold.value = -14;
        comp.ratio.value = 5;
        this.master.connect(comp);
        comp.connect(this.ac.destination);
        if (this.pending !== null) void this.load(this.pending.manifest, this.pending.urlOf);
        if (this.wantMood >= 0) this.ambience(this.wantMood);
      } catch {
        this.ac = null;
      }
    } else if (this.ac.state === 'suspended') void this.ac.resume();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.master !== null) this.master.gain.value = this.muted ? 0 : 0.8;
    return this.muted;
  }

  /** 用生成的音效（assets/audio/manifest.json）。还没解锁声音时先记着，解锁后再读 */
  useSamples(manifest: SampleManifest, urlOf: (file: string) => string | null): void {
    this.pending = { manifest, urlOf };
    if (this.ac !== null) void this.load(manifest, urlOf);
  }

  private async load(manifest: SampleManifest, urlOf: (file: string) => string | null): Promise<void> {
    const ac = this.ac;
    if (ac === null) return;
    this.pending = null;
    for (const [name, files] of Object.entries(manifest)) {
      const list: Clip[] = [];
      for (const f of files) {
        const url = urlOf(f);
        if (url === null) continue;
        try {
          const buf = await ac.decodeAudioData(await (await fetch(url)).arrayBuffer());
          list.push(name.startsWith('amb_') ? seamless(ac, buf) : trimmed(buf));
        } catch {
          // 读不了就当没有这一条：照旧现合成
        }
      }
      if (list.length > 0) this.samples.set(name, list);
    }
    if (this.amb !== null) {
      const mood = this.amb.mood;
      this.amb.stop();
      this.amb = null;
      this.ambience(mood);
    }
  }

  /** 放一条生成的音效；没有就返回 false（调用方现合成） */
  private sample(name: string, gain: number, rate = 1, when = 0): boolean {
    const ac = this.ac;
    const list = this.samples.get(name);
    if (ac === null || this.master === null || list === undefined) return false;
    const clip = list[Math.floor(Math.random() * list.length)]!;
    const src = ac.createBufferSource();
    src.buffer = clip.buf;
    src.playbackRate.value = rate;
    const g = ac.createGain();
    g.gain.value = gain * clip.gain;
    src.connect(g);
    g.connect(this.master);
    src.start(ac.currentTime + when, clip.offset);
    this.samplesPlayed++;
    return true;
  }

  private t(): number {
    return (this.ac?.currentTime ?? 0) + 0.01;
  }

  trace(trace: Trace, shell: Shell): void {
    const ac = this.ctx();
    if (ac === null || this.master === null) return;
    scheduleTrace(ac, this.master, trace, this.t(), shell);
  }

  one(e: ProbeEvent, shell: Shell): void {
    const ac = this.ctx();
    if (ac === null || this.master === null) return;
    playEvent(ac, this.master, e, this.t(), shell);
  }

  private tone(f0: number, f1: number, peak: number, attack: number, decay: number, type: OscillatorType = 'sine', delay = 0): void {
    if (this.ac !== null && this.master !== null) tone(this.ac, this.master, this.t() + delay, f0, f1, peak, attack, decay, type);
  }

  private noise(type: BiquadFilterType, f0: number, f1: number, q: number, peak: number, attack: number, decay: number, delay = 0): void {
    if (this.ac !== null && this.master !== null) noise(this.ac, this.master, this.t() + delay, type, f0, f1, q, peak, attack, decay);
  }

  dialTick(near: number): void {
    // 越靠近卡位，这一声越亮、越实
    this.tone(1500 + near * 1500, 1400 + near * 1500, 0.1 + near * 0.16, 0.0006, 0.012 + near * 0.02, 'triangle');
    this.noise('highpass', 3000, 3000, 0.7, 0.05 + near * 0.05, 0.0005, 0.008);
  }

  gate(): void {
    this.tone(320, 180, 0.4, 0.002, 0.12);
    this.tone(1900, 1900, 0.2, 0.001, 0.09, 'triangle', 0.02);
    this.noise('lowpass', 700, 300, 0.7, 0.3, 0.002, 0.06);
  }

  pinSet(): void {
    this.tone(2400, 2300, 0.22, 0.0008, 0.05, 'triangle');
    this.tone(480, 300, 0.25, 0.001, 0.07);
  }

  pinSlip(): void {
    this.noise('bandpass', 1800, 900, 3, 0.4, 0.001, 0.07);
    this.tone(210, 150, 0.2, 0.001, 0.06, 'square');
  }

  lockOpen(): void {
    if (this.sample('lock_open', 0.7)) return;
    this.tone(180, 90, 0.6, 0.004, 0.22);
    this.noise('lowpass', 900, 250, 0.8, 0.5, 0.003, 0.14);
    this.tone(1250, 1250, 0.18, 0.001, 0.3, 'triangle', 0.09);
    this.tone(1870, 1870, 0.12, 0.001, 0.35, 'triangle', 0.14);
  }

  setLoop(kind: 'none' | 'drill' | 'pry' | 'unscrew' | 'torch', carbon: boolean): void {
    if (this.loop !== null && this.loop.kind === kind) return;
    this.loop?.stop();
    this.loop = null;
    const ac = this.ac;
    if (ac === null || this.master === null || kind === 'none') return;
    const out = ac.createGain();
    out.gain.value = 0.0001;
    out.gain.linearRampToValueAtTime(kind === 'unscrew' ? 0.12 : carbon ? 0.2 : 0.34, ac.currentTime + 0.06);
    out.connect(this.master);
    const nodes: (OscillatorNode | AudioBufferSourceNode)[] = [];
    const osc = (type: OscillatorType, f: number, g: number): OscillatorNode => {
      const o = ac.createOscillator();
      o.type = type;
      o.frequency.value = f;
      const gg = ac.createGain();
      gg.gain.value = g;
      o.connect(gg);
      gg.connect(out);
      o.start();
      nodes.push(o);
      return o;
    };
    const nz = (type: BiquadFilterType, f: number, q: number, g: number): BiquadFilterNode => {
      const s = ac.createBufferSource();
      s.buffer = noiseBuffer(ac);
      s.loop = true;
      const fl = ac.createBiquadFilter();
      fl.type = type;
      fl.frequency.value = f;
      fl.Q.value = q;
      const gg = ac.createGain();
      gg.gain.value = g;
      s.connect(fl);
      fl.connect(gg);
      gg.connect(out);
      s.start();
      nodes.push(s);
      return fl;
    };
    if (kind === 'drill') {
      const o = osc('sawtooth', carbon ? 310 : 190, 0.5);
      const l = ac.createOscillator();
      l.frequency.value = 23;
      const lg = ac.createGain();
      lg.gain.value = 18;
      l.connect(lg);
      lg.connect(o.frequency);
      l.start();
      nodes.push(l);
      osc('square', carbon ? 620 : 380, 0.12);
      nz('bandpass', carbon ? 3400 : 2300, 1.2, carbon ? 0.4 : 0.9);
    } else if (kind === 'pry') {
      osc('sawtooth', 62, 0.5);
      const f = nz('bandpass', 700, 6, 1.4);
      f.frequency.setValueAtTime(500, ac.currentTime);
      f.frequency.linearRampToValueAtTime(1500, ac.currentTime + 3.5);
      nz('lowpass', 220, 0.7, 0.8);
    } else if (kind === 'torch') {
      nz('highpass', 4200, 0.7, 0.8);
      nz('bandpass', 900, 0.8, 0.7);
      osc('sawtooth', 96, 0.18);
    } else {
      // 拧螺丝：很轻的、一下一下的摩擦
      const f = nz('bandpass', 1400, 4, 1.0);
      const l = ac.createOscillator();
      l.frequency.value = 3.2;
      const lg = ac.createGain();
      lg.gain.value = 600;
      l.connect(lg);
      lg.connect(f.frequency);
      l.start();
      nodes.push(l);
    }
    this.loop = {
      kind,
      stop: () => {
        out.gain.cancelScheduledValues(ac.currentTime);
        out.gain.setTargetAtTime(0.0001, ac.currentTime, 0.03);
        for (const n of nodes) n.stop(ac.currentTime + 0.2);
      },
    };
  }

  peel(): void {
    if (this.sample('cloth', 0.6, 0.9 + Math.random() * 0.25)) return;
    this.noise('bandpass', 900, 2600, 0.8, 0.5, 0.05, 0.22);
    this.noise('lowpass', 500, 200, 0.7, 0.3, 0.02, 0.16, 0.05);
  }

  pickup(mat: Mat, streak: number, grade: number): void {
    const ac = this.ac;
    if (ac === null || this.master === null) return;
    // 材质本身的一声（和箱里听到的是同一套合成）
    const e: ProbeEvent = { t: streak * 0.37, kind: mat === 'liquid' ? 'slosh' : 'impact', mat, mass: 0.3 + grade * 0.1, speed: 0.6, gain: mat === 'cash' ? 0.5 : 0.75, ring: mat === 'glass' ? 0.5 : 0.12, layer: 0, pan: 0.3 };
    playEvent(ac, this.master, e, this.t(), 'wood');
    this.sample(`pick_${mat}`, 0.45, 0.95 + Math.random() * 0.1);
    // 往上走的一个音：连着拿越来越高
    const n = SCALE[Math.min(SCALE.length - 1, streak - 1)]!;
    const f = 523.25 * Math.pow(2, n / 12);
    this.tone(f, f, 0.16, 0.004, 0.22, 'triangle', 0.03);
    this.tone(f * 2, f * 2, 0.07, 0.004, 0.3, 'sine', 0.03);
    if (grade >= 1) this.tone(f * 3, f * 3, 0.05, 0.004, 0.4, 'sine', 0.06);
  }

  bigFind(): void {
    this.sample('big_find', 0.7);
    for (const [i, n] of [0, 4, 7, 12, 16].entries()) {
      const f = 392 * Math.pow(2, n / 12);
      this.tone(f, f, 0.2, 0.01, 0.9 - i * 0.08, 'triangle', i * 0.07);
      this.tone(f * 2, f * 2, 0.08, 0.01, 1.1, 'sine', i * 0.07);
    }
    this.noise('highpass', 7000, 9000, 0.7, 0.12, 0.2, 0.8);
  }

  plateOff(): void {
    this.noise('lowpass', 800, 200, 0.8, 0.6, 0.003, 0.16);
    this.tone(140, 70, 0.5, 0.003, 0.2);
    this.tone(880, 860, 0.1, 0.002, 0.25, 'triangle', 0.05);
  }

  solid(): void {
    this.tone(110, 60, 0.9, 0.002, 0.3);
    this.noise('lowpass', 1200, 200, 0.8, 0.9, 0.002, 0.25);
    this.tone(700, 680, 0.2, 0.001, 0.4, 'square', 0.02);
  }

  pulse(amp: number): void {
    // 线里的脉动：越强的越像心跳
    this.tone(70, 52, 0.25 + amp * 0.9, 0.012, 0.14);
    this.tone(140, 110, amp * 0.35, 0.008, 0.08);
  }

  cut(ok: boolean): void {
    this.noise('highpass', 4000, 4000, 0.7, 0.4, 0.0008, 0.03);
    this.tone(1200, 600, 0.25, 0.001, 0.05, 'square');
    if (ok) this.safe();
  }

  safe(): void {
    this.tone(660, 660, 0.18, 0.005, 0.2, 'triangle', 0.08);
    this.tone(990, 990, 0.14, 0.005, 0.3, 'triangle', 0.18);
  }

  blast(): void {
    this.noise('lowpass', 2400, 120, 0.7, 1.6, 0.004, 0.9);
    this.tone(120, 34, 1.3, 0.004, 0.7);
    this.noise('bandpass', 1800, 400, 1.2, 0.7, 0.01, 0.5, 0.05);
    this.noise('highpass', 5000, 2000, 0.7, 0.35, 0.02, 0.6, 0.02);
  }

  alarm(): void {
    for (let i = 0; i < 6; i++) this.tone(i % 2 === 0 ? 1480 : 1180, i % 2 === 0 ? 1480 : 1180, 0.3, 0.005, 0.2, 'square', i * 0.24);
  }

  step(pan: number, near: number): void {
    const ac = this.ac;
    if (ac === null || this.master === null) return;
    if (this.sample('step', 0.3 + near * 0.9, 0.9 + Math.random() * 0.2)) return;
    const p = ac.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    p.connect(this.master);
    const when = this.t();
    // 隔着门的脚步：闷、低，越近越响
    noise(ac, p, when, 'lowpass', 300 + near * 260, 140, 0.7, 0.35 + near * 0.75, 0.006, 0.11);
    tone(ac, p, when, 82, 56, 0.25 + near * 0.5, 0.004, 0.1);
  }

  heartbeat(): void {
    this.tone(62, 44, 0.8, 0.01, 0.13);
    this.tone(58, 40, 0.6, 0.01, 0.15, 'sine', 0.19);
  }

  heard(): void {
    this.tone(196, 185, 0.3, 0.01, 0.35, 'sawtooth');
    this.tone(207, 196, 0.25, 0.01, 0.35, 'sawtooth');
  }

  bust(): void {
    this.noise('lowpass', 1600, 90, 0.7, 1.8, 0.003, 0.7);
    this.tone(90, 30, 1.4, 0.003, 0.6);
    this.tone(110, 82, 0.4, 0.02, 1.4, 'sawtooth', 0.2);
    this.tone(116.5, 87, 0.4, 0.02, 1.4, 'sawtooth', 0.2);
  }

  cash(amount: number): void {
    if (this.sample('cash', 0.6)) return;
    const n = Math.max(2, Math.min(9, Math.floor(Math.log10(Math.max(10, amount)) * 2)));
    for (let i = 0; i < n; i++) {
      const f = 1900 + ((i * 331) % 900);
      this.tone(f, f, 0.12, 0.001, 0.12, 'triangle', i * 0.045);
      this.tone(f * 1.5, f * 1.5, 0.06, 0.001, 0.1, 'sine', i * 0.045);
    }
    this.tone(1318, 1318, 0.14, 0.004, 0.5, 'triangle', n * 0.045);
  }

  click(): void {
    this.tone(880, 700, 0.1, 0.001, 0.03, 'triangle');
  }

  deny(): void {
    this.tone(180, 140, 0.2, 0.003, 0.12, 'square');
  }

  gavel(): void {
    this.noise('lowpass', 1400, 300, 0.8, 0.9, 0.001, 0.09);
    this.tone(240, 150, 0.6, 0.001, 0.12);
  }

  bid(mine: boolean): void {
    const f = mine ? 784 : 523;
    this.tone(f, f, 0.16, 0.003, 0.14, 'triangle');
    this.tone(f * 1.5, f * 1.5, 0.08, 0.003, 0.16, 'triangle', 0.05);
  }

  ambience(mood: number): void {
    this.wantMood = mood;
    const ac = this.ac;
    if (ac === null || this.master === null) return;
    if (this.amb !== null && this.amb.mood === mood) return;
    this.amb?.stop();
    this.amb = null;
    const out = ac.createGain();
    out.gain.value = 0.0001;
    out.gain.linearRampToValueAtTime(1, ac.currentTime + 1.5);
    out.connect(this.master);
    const nodes: AudioScheduledSourceNode[] = [];
    const list = this.samples.get(mood === 0 ? 'amb_rain' : 'amb_site');
    if (list !== undefined) {
      const s = ac.createBufferSource();
      s.buffer = list[0]!.buf;
      s.loop = true;
      const g = ac.createGain();
      g.gain.value = 0.16 * list[0]!.gain;
      s.connect(g);
      g.connect(out);
      s.start();
      nodes.push(s);
    } else {
      const s = ac.createBufferSource();
      s.buffer = noiseBuffer(ac);
      s.loop = true;
      const f = ac.createBiquadFilter();
      const g = ac.createGain();
      if (mood === 0) {
        // 窗外的雨
        f.type = 'bandpass';
        f.frequency.value = 2400;
        f.Q.value = 0.4;
        g.gain.value = 0.035;
      } else {
        // 空屋子的低鸣
        f.type = 'lowpass';
        f.frequency.value = 160;
        g.gain.value = 0.12;
        const o = ac.createOscillator();
        o.frequency.value = mood === 3 ? 49 : 55;
        const og = ac.createGain();
        og.gain.value = 0.035;
        o.connect(og);
        og.connect(out);
        o.start();
        nodes.push(o);
      }
      s.connect(f);
      f.connect(g);
      g.connect(out);
      s.start();
      nodes.push(s);
    }
    this.amb = {
      mood,
      stop: () => {
        out.gain.cancelScheduledValues(ac.currentTime);
        out.gain.setTargetAtTime(0.0001, ac.currentTime, 0.3);
        for (const n of nodes) n.stop(ac.currentTime + 1.5);
      },
    };
  }
}

// ───────────────────────── 量一量：声音分不分得清 ─────────────────────────

/** 一段声音的四个粗特征：频谱重心（赫兹）、从峰值掉 20 分贝要多久（秒）、每秒几个起音、300 赫兹以下的能量占比 */
export interface Features {
  centroid: number;
  decay: number;
  onsets: number;
  low: number;
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k]!;
        const ui = im[i + k]!;
        const vr = re[i + k + len / 2]! * cr - im[i + k + len / 2]! * ci;
        const vi = re[i + k + len / 2]! * ci + im[i + k + len / 2]! * cr;
        re[i + k] = ur + vr;
        im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr;
        im[i + k + len / 2] = ui - vi;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export function featuresOf(pcm: Float32Array, sampleRate: number): Features & { peak: number; rms: number } {
  const n = 1 << Math.floor(Math.log2(pcm.length));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let peak = 0;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    re[i] = pcm[i]!;
    peak = Math.max(peak, Math.abs(pcm[i]!));
    sq += pcm[i]! * pcm[i]!;
  }
  fft(re, im);
  let num = 0;
  let den = 0;
  let low = 0;
  for (let k = 1; k < n / 2; k++) {
    const p = re[k]! * re[k]! + im[k]! * im[k]!;
    const f = (k * sampleRate) / n;
    num += f * p;
    den += p;
    if (f < 300) low += p;
  }
  // 包络：5 毫秒一格的均方根
  const hop = Math.floor(sampleRate * 0.005);
  const envl: number[] = [];
  for (let i = 0; i + hop <= n; i += hop) {
    let s = 0;
    for (let j = 0; j < hop; j++) s += pcm[i + j]! * pcm[i + j]!;
    envl.push(Math.sqrt(s / hop));
  }
  const top = Math.max(1e-9, ...envl);
  const at = envl.indexOf(top);
  let end = at;
  while (end < envl.length - 1 && envl[end]! > top * 0.1) end++;
  let onsets = 0;
  for (let i = 2; i < envl.length; i++) if (envl[i]! > top * 0.12 && envl[i]! > envl[i - 1]! * 1.6 && envl[i]! > envl[i - 2]! * 1.6) onsets++;
  return { centroid: den > 0 ? num / den : 0, decay: (end - at) * 0.005, onsets: onsets / (n / sampleRate), low: den > 0 ? low / den : 0, peak, rms: Math.sqrt(sq / n) };
}

/** 离线渲染一次探查，返回特征（验收用） */
export async function renderTraceFeatures(trace: Trace, shell: Shell): Promise<Features & { peak: number; rms: number }> {
  const sr = 44100;
  const ac = new OfflineAudioContext(1, 65536 * 2, sr);
  scheduleTrace(ac, ac.destination, trace, 0.02, shell);
  const buf = await ac.startRendering();
  return featuresOf(buf.getChannelData(0), sr);
}
