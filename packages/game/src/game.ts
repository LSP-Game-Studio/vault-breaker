// 游戏的外壳：把内核（规则）、场景（3D 工作台）、界面、声音、输入接在一起。
// 一单活是实时的：每帧把"手上按着什么"告诉内核、让它走一小步，再把它吐出来的事件变成声音、动画和提示。
// 存档：只存局外（Meta），每次结算、每次买东西之后写一遍。一单做到一半关掉 = 这一单没发生过。
// 地址参数：?seed=数字（固定随机）  ?fresh=1（不读存档）  ?mute=1  ?speed=倍数（QA 快进）
//   ?bench=幕（调试：直接停在一单开着的三层黑活上，不用操作；测性能用，配 fresh=1）
//   ?q=low|mid|high（画质档，渲染器读，见 apps/web/src/main.ts；缺省按设备）
// 调试：window.__game（state / act / hold / key / find / cheat……；state().quality = 画质档）。
import type { Renderer, ShapeLayer } from '@dream/engine';
import { isSourceLanguage, t } from '@dream/i18n';
import { cell, createCanvasMeasure, createUi } from '@dream/ui';
import type { Rgba, Ui, UiProbe } from '@dream/ui';
import {
  MATS,
  RuleError,
  TUNE,
  balance,
  beginPlate,
  bullionBars,
  busy,
  buyUpgrade,
  canProbe,
  cancelPlate,
  cashOut,
  collect,
  coverOf,
  createJob,
  createMeta,
  createRng,
  cutWire,
  dialNear,
  dialTurn,
  doProbe,
  generateBox,
  hoverWire,
  increment,
  offerTitle,
  parseMeta,
  payAuction,
  peel,
  pinPos,
  pinSet,
  playerPass,
  playerRaise,
  rivalTurn,
  setHold,
  settle,
  skim,
  startLock,
  tableValue,
  takeOffer,
  tick,
  toolsOf,
} from '@vault/kernel';
import type { Auction, BoxSpec, Item, Job, JobEvent, LockKind, Meta, Offer, ProbeAction, Settlement, Trace, UpgradeId } from '@vault/kernel';
import type { Sound } from './audio';
import { buildHud } from './hud';
import type { HudCells, HudHost, Modal, Reading, Screen } from './hud';
import { BenchScene } from './scene';
import { C, MAT_ICON, clock, money } from './theme';

export interface KeyValue {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function memoryKv(): KeyValue {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

export interface GameOptions {
  renderer: Renderer;
  canvas: HTMLCanvasElement;
  kv: KeyValue;
  sound: Sound;
  params: URLSearchParams;
  /** 生成的贴图（名字 → 图）：没有就用场景自己画的 */
  textures?: Readonly<Record<string, ImageBitmap>>;
}

const SAVE_KEY = 'vault-breaker.meta.v1';
const TRACE_N = 96;
const CAMERA_DISTANCE = 2.9;

export interface GameApi {
  state(): Record<string, unknown>;
  act(name: string, arg?: number | string): boolean;
  hold(name: string, down: boolean): void;
  find(id: string): UiProbe | null;
  job(): Job | null;
  meta(): Meta;
  /** 世界里的一点在屏幕上的位置（CSS 像素） */
  screenOf(x: number, y: number, z: number): { x: number; y: number };
  /** 现在屏幕上看得见的物件在哪 */
  items(): { id: number; x: number; y: number }[];
  cheat: {
    cash(n: number): void;
    setAct(n: number): void;
    give(id: UpgradeId): void;
    /** 直接上一只指定的箱子 */
    start(spec: Partial<BoxSpec> & { lock?: LockKind; seed?: number; fee?: number }): void;
    /** 让巡逻现在就来 */
    patrol(): void;
    clock(seconds: number): void;
    /** 转盘转到当前卡位上 */
    dialToGate(): void;
  };
}

export class Game implements HudHost {
  screen: Screen = 'board';
  modal: Modal = null;
  meta: Meta;
  offer: Offer | null = null;
  job: Job | null = null;
  auction: Auction | null = null;
  settlement: Settlement | null = null;
  toast: { text: string; color: Rgba } | null = null;
  reading: Reading | null = null;
  lastWeight: number | null = null;
  secretAsk: Item | null = null;
  xrayOn = false;
  auctionLine = '';
  auctionCountdown = 0;
  doorText = '';
  readonly cells: HudCells = {
    bands: Array.from({ length: 6 }, () => cell(0)),
    noise: cell(0),
    alert: cell(0),
    alertColor: cell<Rgba>(C.green),
    work: cell(0),
    feel: cell(0.5),
    pulse: [cell(0), cell(0), cell(0)],
    clock: cell('0:00'),
    tally: cell('$0'),
    tallyPop: cell(1),
    bid: cell('$0'),
  };

  private readonly r: Renderer;
  private readonly canvas: HTMLCanvasElement;
  private readonly kv: KeyValue;
  private readonly sound: Sound;
  private readonly ui: Ui;
  private readonly scene: BenchScene;
  private readonly shapes: ShapeLayer;
  private readonly speed: number;
  private time = 0;
  private last = 0;
  private dirty = true;
  private toastUntil = 0;
  private shake = 0;
  private cssW = 0;
  private cssH = 0;
  private frames = 0;
  private readyResolve: (() => void) | null = null;
  readonly ready: Promise<void>;
  private readonly holds: Record<string, boolean> = { loud: false, quiet: false, left: false, right: false };
  private readonly keys = new Set<string>();
  private freeze = 0;
  private stepIn = 0;
  private heartIn = 0;
  private rivalIn = 0;
  private endIn = -1;
  private trace: { trace: Trace; t: number; env: Float32Array } | null = null;
  private dialDrag: { x: number; id: number } | null = null;
  private readonly queue: { at: number; fn: () => void }[] = [];
  private lastDoorPhase = '';
  private lastTally = -1;
  private wasBusy = false;
  private seed: number;

  private constructor(o: GameOptions, scene: BenchScene, ui: Ui, meta: Meta, seed: number) {
    this.r = o.renderer;
    this.canvas = o.canvas;
    this.kv = o.kv;
    this.sound = o.sound;
    this.ui = ui;
    this.scene = scene;
    this.meta = meta;
    this.seed = seed;
    this.shapes = o.renderer.shapes.layer(0);
    this.speed = Math.max(0.1, Number(o.params.get('speed') ?? 1) || 1);
    this.ready = new Promise((res) => (this.readyResolve = res));
  }

  static async create(o: GameOptions): Promise<Game> {
    const r = o.renderer;
    const scene = BenchScene.create(r, o.textures ?? {});
    const ui = createUi({ measure: createCanvasMeasure(new OffscreenCanvas(8, 8).getContext('2d')!), glyphs: '0123456789$,.:−-+ ', sprites: {} });
    const seedParam = o.params.get('seed');
    const seed = seedParam !== null ? Number(seedParam) >>> 0 : (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    const saved = o.params.get('fresh') === '1' ? null : parseMeta(o.kv.getItem(SAVE_KEY));
    const game = new Game(o, scene, ui, saved ?? createMeta(seed), seed);
    scene.setBullion(bullionBars(game.meta));
    scene.setMood(0);
    o.sound.ambience(0);
    game.attachInput();
    game.layout();
    if (game.meta.jobs === 0) game.say(t('接一单试试。按 H 看怎么读一只封着的箱子。'), C.brass, 6);
    const benchAct = o.params.get('bench');
    // 只在 fresh=1（内存里的空存档）下认：它用调试口子直接开一单，不该碰到玩家真的存档
    if (benchAct !== null && o.params.get('fresh') === '1') game.benchDemo(Number(benchAct) || 3);
    r.warm();
    await r.ready();
    return game;
  }

  // ───────────────────────── 帧 ─────────────────────────

  frame(now: number): void {
    const real = this.last === 0 ? 1 / 60 : Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const dt = real * this.speed;
    this.time += dt;
    this.layout();
    for (let guard = 0; guard < 32; guard++) {
      const i = this.queue.findIndex((q) => q.at <= this.time);
      if (i < 0) break;
      this.queue.splice(i, 1)[0]!.fn();
    }
    if (this.toast !== null && this.time >= this.toastUntil) {
      this.toast = null;
      this.dirty = true;
    }
    const job = this.job;
    const paused = this.modal !== null || this.secretAsk !== null || this.screen !== 'bench';
    let sceneDt = dt;
    if (this.freeze > 0) {
      this.freeze -= real;
      sceneDt = 0;
    } else if (job !== null && !paused && job.phase !== 'ended') {
      // 快进时拆成小步：内核里的巡逻、水银珠都按小步走才稳
      for (let left = dt; left > 1e-6; left -= 0.034) this.stepJob(job, Math.min(0.034, left));
    }
    if (this.auction !== null && this.auction.result === null && !paused) this.stepAuction(dt);
    if (job !== null) this.present(job);
    // 手上的探查做完了：按钮要从灰的变回来
    const isBusy = job !== null && busy(job);
    if (isBusy !== this.wasBusy) {
      this.wasBusy = isBusy;
      this.dirty = true;
    }
    if (this.endIn >= 0) {
      this.endIn -= dt;
      if (this.endIn < 0) this.finish();
    }
    this.updateCells(job, dt);
    if (this.dirty) {
      this.dirty = false;
      if (job !== null && this.screen !== 'board') this.scene.sync(job);
      this.ui.render(buildHud(this));
    }
    this.scene.update(sceneDt, this.screen === 'board' ? null : job, job?.door?.alert ?? 0, job?.noise ?? 0);
    this.drawTrace(dt);
    this.ui.update(real, this.time);
    this.shake *= Math.exp(-real * 9);
    if (this.shake < 1e-4) this.shake = 0;
    this.r.camera.shake[0] = (Math.random() - 0.5) * 2 * this.shake;
    this.r.camera.shake[1] = (Math.random() - 0.5) * 2 * this.shake;
    this.r.camera.update(this.cssW / Math.max(1, this.cssH));
    this.r.ui.submit(this.ui.draw());
    this.r.updateFx(real);
    this.r.render(this.time);
    if (++this.frames === 4) this.readyResolve?.();
  }

  private layout(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === this.cssW && h === this.cssH) return;
    this.cssW = w;
    this.cssH = h;
    const scale = Math.max(0.5, Math.min(2, Math.min(w / 1600, h / 900)));
    this.ui.resize(w, h, scale);
    this.r.camera.distance = CAMERA_DISTANCE * Math.max(1, 16 / 9 / (w / Math.max(1, h)));
    this.dirty = true;
  }

  private say(text: string, color: Rgba = C.ink, seconds = 1.8): void {
    this.toast = { text, color };
    this.toastUntil = this.time + seconds;
    this.dirty = true;
  }

  private at(delay: number, fn: () => void): void {
    this.queue.push({ at: this.time + delay, fn });
  }

  /** 内核走一小步：先把手上按着的告诉它 */
  private stepJob(job: Job, dt: number): void {
    const h = this.holds;
    const k = this.keys;
    const loud = h.loud === true || k.has('KeyF');
    const quiet = h.quiet === true || k.has('KeyG');
    try {
      if (job.phase === 'lock') {
        setHold(job, loud ? 'drill' : 'none');
        if (!loud && job.box.lock === 'dial') {
          const dir = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
          if (dir !== 0) dialTurn(job, dir * (k.has('ShiftLeft') || k.has('ShiftRight') ? 40 : 130) * dt);
        }
      } else if (job.phase === 'plate') setHold(job, loud ? 'pry' : quiet ? 'unscrew' : 'none');
      else if (job.phase === 'jam') setHold(job, loud ? 'torch' : 'none');
      else if (job.phase === 'trap' && job.trap?.kind === 'mercury') balance(job, (h.right === true || k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (h.left === true || k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0));
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
    }
    tick(job, dt);
    this.sound.setLoop(job.phase === 'ended' ? 'none' : job.hold, job.tools.carbon);
    this.scene.setBuzz(job.hold === 'drill' ? (job.tools.carbon ? 0.45 : 1) : job.hold === 'pry' ? 1.3 : job.hold === 'torch' ? 0.5 : job.hold === 'unscrew' ? 0.06 : 0);
    if (job.hold === 'drill' || job.hold === 'torch') {
      if (Math.random() < dt * 40) this.scene.sparks(job.hold === 'torch' ? [1, 0.5, 0.2] : [1, 0.85, 0.5], 2, job.hold === 'torch' ? [0, 0.2, 0] : [0, 0.29, 0.14], 0.8);
    }
    // 门外
    const d = job.door;
    if (d !== null) {
      if (d.phase === 'approach' || d.phase === 'leave') {
        this.stepIn -= dt;
        if (this.stepIn <= 0) {
          this.stepIn = 0.46;
          const near = d.phase === 'approach' ? d.t / TUNE.approachSeconds : 1 - d.t / TUNE.leaveSeconds;
          this.sound.step(d.phase === 'approach' ? -0.6 + near * 0.6 : near * 0.6, Math.max(0.1, near));
        }
      } else if (d.phase === 'listen') {
        this.heartIn -= dt;
        if (this.heartIn <= 0) {
          this.heartIn = 0.78;
          this.sound.heartbeat();
        }
      }
      const text = d.phase === 'approach' ? t('脚步近了——松手，别出声') : d.phase === 'listen' ? t('有人停在门口听') : d.phase === 'leave' ? t('走开了') : d.floor > 0 ? t('外面安静。但已经出过岔子了') : t('外面安静');
      if (d.phase !== this.lastDoorPhase || text !== this.doorText) {
        this.lastDoorPhase = d.phase;
        this.doorText = text;
        this.dirty = true;
      }
    }
  }

  private stepAuction(dt: number): void {
    const a = this.auction!;
    if (a.leader >= 0) {
      this.auctionCountdown -= dt;
      if (this.auctionCountdown <= 0) {
        this.say(t('落槌：{name} 拿走了', { name: t(a.rivals[a.leader]!.name) }), C.inkSoft, 2);
        this.sound.gavel();
        playerPass(a);
        a.result = 'lost';
        this.endAuction();
        return;
      }
      if (Math.ceil(this.auctionCountdown) !== Math.ceil(this.auctionCountdown + dt)) this.dirty = true;
      return;
    }
    this.rivalIn -= dt;
    if (this.rivalIn > 0) return;
    this.rivalIn = 1.2 + Math.random() * 0.9;
    const e = rivalTurn(a);
    if (e.t === 'raise') {
      this.sound.bid(false);
      const quotes = [t('我跟。'), t('这箱子有点分量。'), t('别想捡漏。'), t('再加一口。')];
      this.auctionLine = t('{name}："{quote}"　出到 {bid}', { name: t(a.rivals[e.rival]!.name), quote: quotes[Math.floor(Math.random() * quotes.length)]!, bid: money(e.bid) });
      this.auctionCountdown = 7;
    } else if (e.t === 'fold') {
      const quotes = [t('太贵了，不跟。'), t('让给你。'), t('风险太高。')];
      this.auctionLine = t('{name}："{quote}"', { name: t(a.rivals[e.rival]!.name), quote: quotes[Math.floor(Math.random() * quotes.length)]! });
      this.rivalIn = 0.9;
    } else if (e.t === 'won') {
      this.sound.gavel();
      if (!payAuction(this.meta, a)) {
        this.say(t('钱不够付这一口价，流拍了'), C.orange, 2.2);
        a.result = 'lost';
        this.endAuction();
        return;
      }
      this.say(t('落槌！{price} 拍下了——开箱验货', { price: money(e.price) }), C.brass, 2.4);
      this.auctionLine = '';
      this.save();
    }
    this.cells.bid.set(money(a.bid));
    this.dirty = true;
  }

  /** 盲拍没拿到：这一单就这么过去了 */
  private endAuction(): void {
    const offer = this.offer!;
    this.settlement = settle(this.meta, offer, null);
    this.save();
    this.screen = 'settle';
    this.dirty = true;
  }

  /** 把内核这一小步吐出来的事件变成声音、动画、提示 */
  private present(job: Job): void {
    if (job.events.length === 0) return;
    const ev = job.events.splice(0, job.events.length);
    const shell = job.box.shell;
    for (const e of ev) this.one(job, e, shell);
    this.dirty = true;
  }

  private one(job: Job, e: JobEvent, shell: Job['box']['shell']): void {
    const sc = this.scene;
    const so = this.sound;
    switch (e.t) {
      case 'probe': {
        so.trace(e.trace, shell);
        sc.playTrace(e.trace);
        this.reading = { action: e.trace.action, weight: e.trace.weight };
        if (e.trace.weight !== null) this.lastWeight = e.trace.weight;
        this.startTrace(e.trace);
        break;
      }
      case 'dialTick':
        so.dialTick(e.near);
        sc.jolt(0, 0.05 + e.near * 0.12);
        break;
      case 'gate':
        so.gate();
        sc.jolt(0, 0.5);
        sc.flash([0.4, 1, 0.5], 1.2, 0.2, [0.1, 0.4, 0.2]);
        this.say(t('第 {index} / {total} 道落位', { index: e.index, total: e.total }), C.green, 1);
        break;
      case 'pinSet':
        so.pinSet();
        sc.jolt(0, 0.3);
        break;
      case 'pinSlip':
        so.pinSlip();
        sc.jolt(0.3, 0.2);
        this.say(t('按歪了——出声了'), C.orange, 0.9);
        break;
      case 'lockOpen':
        so.lockOpen();
        sc.flash([1, 0.85, 0.5], 2, 0.3);
        this.say(e.drilled ? t('钻开了') : t('锁开了'), C.brass, 1.2);
        break;
      case 'peel': {
        so.peel();
        sc.peelCloth(e.layer, e.half);
        if (e.empty) this.say(t('这半边是空的'), C.inkSoft, 1);
        // 绒布掀开，下面的东西一件接一件露出来：各自轻轻响一下
        const shown = job.box.layers[e.layer]!.items.filter((it) => !it.collected && coverOf(it) === e.half);
        shown.forEach((it, i) => this.at(0.16 + i * 0.14, () => so.one({ t: i, kind: it.mat === 'liquid' ? 'slosh' : 'impact', mat: it.mat, mass: it.mass / it.pieces, speed: 0.3, gain: it.mat === 'cash' ? 0.3 : 0.22, ring: it.mat === 'glass' ? 0.4 : 0.1, layer: 0, pan: it.px * 0.5 }, shell)));
        break;
      }
      case 'collect': {
        const it = e.item;
        const big = it.grade === 2 || it.secret;
        sc.flyToTable(it, job.table.length - 1);
        so.pickup(it.mat, e.streak, it.grade);
        this.cells.tallyPop.set(big ? 1.5 : 1.2);
        if (big && !it.cracked) {
          so.bigFind();
          sc.flash([1, 0.82, 0.35], 4.5, 0.6);
          sc.sparks([1, 0.85, 0.4], 70, [0, 0.3, 0], 1.6);
          this.shake = Math.max(this.shake, 0.006);
          this.freeze = 0.16;
          this.say(
            it.secret
              ? t('✨ 不在清单上的私藏：{name}　{value}', { name: t(it.name), value: money(it.value) })
              : t('✨ 稀世货：{name}　{value}', { name: t(it.name), value: money(it.value) }),
            it.secret ? C.violet : C.brass,
            2.6,
          );
        } else {
          const itemLabel =
            it.cracked && it.stained
              ? t('{name}（裂了）（染了）', { name: t(it.name) })
              : it.cracked
                ? t('{name}（裂了）', { name: t(it.name) })
                : it.stained
                  ? t('{name}（染了）', { name: t(it.name) })
                  : t(it.name);
          const sep = isSourceLanguage() ? '　' : '  ';
          this.say(`${MAT_ICON[it.mat]} ${itemLabel}${sep}+${money(it.value)}`, it.grade === 1 ? C.brass : C.ink, 1.3);
        }
        if (it.secret && job.kind === 'commission') this.secretAsk = it;
        break;
      }
      case 'crack':
        so.one({ t: 0, kind: 'crack', mat: 'glass', mass: 0.3, speed: 1, gain: 0.8, ring: 0.3, layer: 0, pan: 0 }, shell);
        this.shake = Math.max(this.shake, 0.004);
        this.say(t('里面有东西被震裂了！'), C.red, 2);
        break;
      case 'solid':
        so.solid();
        this.shake = Math.max(this.shake, 0.012);
        this.say(t('底是实心的——白忙一场'), C.orange, 2.2);
        break;
      case 'jam':
        so.solid();
        this.say(t('机械死栓落下，卡死了。热切割要 {fee}', { fee: money(e.fee) }), C.red, 2.6);
        break;
      case 'torchDone':
        so.plateOff();
        break;
      case 'trap':
        so.heard();
        this.say(e.kind === 'dye' ? t('底板下面是染料弹！') : t('底板上有水银开关！'), C.red, 2.2);
        break;
      case 'pulse':
        so.pulse(e.amp);
        this.cells.pulse[e.wire]!.set(Math.min(1, e.amp));
        break;
      case 'mercuryTrip':
        so.alarm();
        this.shake = Math.max(this.shake, 0.01);
        this.say(job.door !== null ? t('水银开关响了！把人招来了') : t('水银开关响了！街坊都听见了'), C.red, 2.4);
        break;
      case 'trapSafe':
        so.cut(true);
        sc.flash([0.4, 1, 0.5], 1.6, 0.3);
        this.say(e.kind === 'dye' ? t('剪对了') : t('稳住了'), C.green, 1.2);
        break;
      case 'dyeBlast':
        so.cut(false);
        so.blast();
        sc.flash([0.7, 0.2, 1], 7, 0.7);
        sc.sparks([0.75, 0.25, 1], 120, [0, 0.25, 0], 2.2);
        this.shake = Math.max(this.shake, 0.03);
        this.say(
          e.tableLoss > 0
            ? t('剪错了！染料弹炸了：这一层折了 {layer}，桌上的折了 {table}', { layer: money(e.layerLoss), table: money(e.tableLoss) })
            : t('剪错了！染料弹炸了：这一层折了 {layer}', { layer: money(e.layerLoss) }),
          C.violet,
          3.2,
        );
        break;
      case 'layerOpen':
        if (e.layer > 0) {
          so.plateOff();
          this.say(t('第 {layer} 层', { layer: e.layer + 1 }), C.brass, 1.2);
        }
        break;
      case 'steps':
        this.stepIn = 0;
        this.say(t('门外有脚步声'), C.orange, 1.6);
        break;
      case 'listen':
        this.heartIn = 0;
        break;
      case 'leave':
        break;
      case 'heard':
        so.heard();
        this.shake = Math.max(this.shake, 0.006);
        this.say(t('被听见了！'), C.red, 1);
        break;
      case 'end':
        so.setLoop('none', false);
        sc.setBuzz(0);
        if (e.outcome === 'busted') {
          so.bust();
          sc.flash([1, 0.1, 0.05], 8, 1);
          this.shake = Math.max(this.shake, 0.04);
          sc.clearTable();
          this.endIn = 1.3;
        } else {
          if (e.outcome === 'timeout') this.say(t('换班了——带着桌上的东西走'), C.cyan, 2);
          this.endIn = e.outcome === 'timeout' ? 1.2 : 0.35;
        }
        break;
    }
  }

  private finish(): void {
    const job = this.job;
    const offer = this.offer;
    if (job === null || offer === null || this.settlement !== null) return;
    this.settlement = settle(this.meta, offer, job, this.auction?.price ?? 0);
    this.save();
    if (this.settlement.total > 0) this.sound.cash(this.settlement.total);
    this.scene.setBullion(bullionBars(this.meta));
    this.screen = 'settle';
    this.dirty = true;
  }

  private updateCells(job: Job | null, dt: number): void {
    const c = this.cells;
    const set = (cellX: { value: number; set(v: number): void }, v: number): void => {
      if (Math.abs(cellX.value - v) > 1e-3) cellX.set(v);
    };
    if (c.tallyPop.value > 1) c.tallyPop.set(Math.max(1, c.tallyPop.value - dt * 1.8));
    for (const p of c.pulse) if (p.value > 0.005) p.set(p.value * Math.exp(-dt * 2.2));
    if (job === null) return;
    set(c.noise, Math.min(1, job.noise));
    const d = job.door;
    if (d !== null) {
      set(c.alert, Math.min(1, d.alert));
      const col = d.alert >= 0.5 ? C.red : d.alert > 0.05 ? C.orange : C.green;
      if (c.alertColor.value !== col) c.alertColor.set(col);
      const txt = clock(job.clock ?? 0);
      if (c.clock.value !== txt) c.clock.set(txt);
    }
    let work = 0;
    let feel = 0.5;
    if (job.phase === 'lock') {
      work = Math.max(0, job.lock.progress);
      feel = job.box.lock === 'dial' ? dialNear(job) : 0.5 + pinPos(job, job.lock.pins.index) * 0.5;
    } else if (job.phase === 'plate') work = job.plate?.progress ?? 0;
    else if (job.phase === 'jam') work = job.torch;
    else if (job.phase === 'trap' && job.trap?.kind === 'mercury') {
      feel = 0.5 + job.trap.pos * 0.5;
      work = job.trap.held / TUNE.mercuryHold;
    }
    set(c.work, Math.min(1, work));
    set(c.feel, Math.max(0, Math.min(1, feel)));
    const tv = Math.round(tableValue(job));
    if (tv !== this.lastTally) {
      this.lastTally = tv;
      c.tally.set(money(tv));
    }
  }

  // ───────────────────────── 仪表：波形和重心 ─────────────────────────

  private startTrace(trace: Trace): void {
    const env = new Float32Array(TRACE_N);
    const span = 2.05;
    for (const e of trace.events) {
      // 一下撞击在仪表上是一道：高度 = 透出来的响度，往后拖多久 = 余音
      const tau = Math.max(0.02, e.ring * 0.45);
      for (let i = 0; i < TRACE_N; i++) {
        const t = (i / TRACE_N) * span - e.t;
        if (t < 0) continue;
        const k = e.kind === 'slosh' ? Math.min(1, t / 0.1) * Math.exp(-Math.max(0, t - 0.1) / 0.16) : Math.exp(-t / tau);
        env[i]! += e.gain * k;
      }
    }
    this.trace = { trace, t: 0, env };
    // 频谱仪（买了才有）：把这一次的响动按材质拆开
    const bands = [0, 0, 0, 0, 0, 0];
    for (const e of trace.events) {
      if (e.kind === 'cavity') bands[5] = Math.max(bands[5]!, e.gain * 2);
      else if (e.mat !== null && (e.kind === 'impact' || e.kind === 'slosh' || e.kind === 'ring')) bands[MATS.indexOf(e.mat)]! += e.gain * e.gain;
    }
    this.cells.bands.forEach((b, i) => b.set(i === 5 ? Math.min(1, bands[5]!) : Math.min(1, Math.sqrt(bands[i]!) * 1.1)));
  }

  private drawTrace(dt: number): void {
    const s = this.shapes;
    s.begin();
    if (this.screen === 'board' || this.job === null) return;
    const area = this.ui.find('trace-area');
    const cog = this.ui.find('cog-area');
    if (area === null || cog === null || this.modal !== null || this.screen === 'settle') return;
    const tr = this.trace;
    if (tr !== null) tr.t += dt;
    const midY = area.y + area.height / 2;
    s.line({ x0: area.x, y0: midY, x1: area.x + area.width, y1: midY, width: area.height, color: [0.02, 0.016, 0.012, 0.86] });
    const base = area.y + area.height - 5;
    s.line({ x0: area.x + 4, y0: base, x1: area.x + area.width - 4, y1: base, width: 1, color: [0.91, 0.85, 0.69, 0.25] });
    if (tr !== null) {
      const n = Math.min(TRACE_N, Math.floor((tr.t / 2.05) * TRACE_N) + 1);
      const step = (area.width - 10) / TRACE_N;
      const hmax = area.height - 12;
      for (let i = 0; i < n; i++) {
        const v = 1 - Math.exp(-tr.env[i]! * 1.5);
        if (v < 0.01) continue;
        const x = area.x + 5 + (i + 0.5) * step;
        s.line({ x0: x, y0: base, x1: x, y1: base - v * hmax, width: Math.max(1.4, step * 0.72), color: [0.91, 0.85, 0.69, 0.95] });
      }
      if (tr.t < 2.05) {
        const x = area.x + 5 + (tr.t / 2.05) * (area.width - 10);
        s.line({ x0: x, y0: area.y + 3, x1: x, y1: area.y + area.height - 3, width: 1, color: [0.91, 0.85, 0.69, 0.35] });
      }
    }
    // 重心：一根针，偏多少按千克·米
    const cy = cog.y + cog.height / 2;
    s.line({ x0: cog.x, y0: cy, x1: cog.x + cog.width, y1: cy, width: cog.height, color: [0.02, 0.016, 0.012, 0.86] });
    const cx = cog.x + cog.width / 2;
    s.line({ x0: cx, y0: cog.y + 2, x1: cx, y1: cog.y + cog.height - 2, width: 1, color: [0.91, 0.85, 0.69, 0.3] });
    let shift = 0;
    if (tr !== null && tr.t < tr.trace.duration) shift = tr.trace.shift[Math.min(tr.trace.shift.length - 1, Math.floor(tr.t / 0.05))] ?? 0;
    const nx = cx + Math.max(-1, Math.min(1, shift * 2.6)) * (cog.width / 2 - 8);
    s.line({ x0: nx, y0: cog.y + 2, x1: nx, y1: cog.y + cog.height - 2, width: 5, color: [0.91, 0.85, 0.69, 1] });
  }

  // ───────────────────────── 操作 ─────────────────────────

  hold(name: string, down: boolean): void {
    this.sound.unlock();
    this.holds[name] = down;
  }

  act(name: string, arg?: number | string): boolean {
    this.sound.unlock();
    try {
      const ok = this.dispatch(name, arg);
      if (ok) this.dirty = true;
      return ok;
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      this.sound.deny();
      this.say(e.message, C.orange, 1.2);
      return false;
    }
  }

  private dispatch(name: string, arg?: number | string): boolean {
    const n = typeof arg === 'number' ? arg : Number(arg ?? 0);
    if (name === 'modal') {
      const want = arg === 'shop' || arg === 'wall' || arg === 'help' ? arg : null;
      if (want !== null && want !== 'help' && this.screen !== 'board') return false;
      this.modal = want;
      this.sound.click();
      return true;
    }
    if (this.modal !== null) {
      if (name === 'buy' && this.modal === 'shop') {
        const res = buyUpgrade(this.meta, String(arg) as UpgradeId);
        if (!res.ok) {
          this.sound.deny();
          this.say(res.why, C.orange, 1.4);
          return false;
        }
        this.sound.cash(1000);
        this.save();
        return true;
      }
      return false;
    }
    if (this.screen === 'settle') {
      if (name !== 'home') return false;
      this.sound.click();
      this.screen = 'board';
      this.job = null;
      this.offer = null;
      this.auction = null;
      this.settlement = null;
      this.trace = null;
      this.reading = null;
      this.lastWeight = null;
      this.secretAsk = null;
      this.xrayOn = false;
      this.endIn = -1;
      this.scene.setBox(null);
      this.scene.setMood(0);
      this.sound.ambience(0);
      return true;
    }
    if (this.screen === 'board') {
      if (name !== 'take') return false;
      const taken = takeOffer(this.meta, n);
      if (!taken.ok) {
        this.sound.deny();
        this.say(taken.why, C.orange, 1.5);
        return false;
      }
      this.begin(taken.offer, taken.job, taken.auction);
      return true;
    }
    const job = this.job;
    if (job === null || job.phase === 'ended') return false;
    if (this.secretAsk !== null) {
      if (name === 'skim') skim(job, this.secretAsk.id);
      else if (name !== 'declare') return false;
      this.say(name === 'skim' ? t('收进了自己的口袋') : t('记在了清单上'), name === 'skim' ? C.violet : C.green, 1.3);
      this.secretAsk = null;
      this.sound.click();
      return true;
    }
    const a = this.auction;
    switch (name) {
      case 'probe':
        if (!canProbe(job)) return false;
        doProbe(job, String(arg) as ProbeAction, true);
        return true;
      case 'lock':
        if (a !== null && a.result === null) return false;
        startLock(job);
        this.sound.click();
        return true;
      case 'pin':
        return pinSet(job);
      case 'peel':
        peel(job, n);
        return true;
      case 'collect':
        collect(job, n);
        return true;
      case 'next': {
        // 空格：下一块绒布，或者下一件东西
        if (job.phase !== 'loot') return false;
        const covers = job.covers[job.layer]!;
        const l = job.box.layers[job.layer]!;
        for (const half of [0, 1]) {
          const it = l.items.find((x) => !x.collected && coverOf(x) === half && !covers[half]!);
          if (it !== undefined) {
            collect(job, it.id);
            return true;
          }
          if (covers[half]!) {
            peel(job, half);
            return true;
          }
        }
        return false;
      }
      case 'plate':
        beginPlate(job);
        this.sound.click();
        return true;
      case 'cancelPlate':
        cancelPlate(job);
        return true;
      case 'cash':
        if (a !== null && a.result === null) return false;
        cashOut(job);
        return true;
      case 'listen':
        if (job.trap?.kind !== 'dye') return false;
        hoverWire(job, job.trap.hover === n ? -1 : n);
        this.sound.click();
        return true;
      case 'cut':
        if (job.trap?.kind !== 'dye') return false;
        cutWire(job, n);
        return true;
      case 'xray':
        if (!job.tools.xray) return false;
        this.xrayOn = !this.xrayOn;
        return true;
      case 'bid':
        if (a === null || a.result !== null || a.leader === -1) return false;
        if ((a.leader === -2 ? a.bid : a.bid + increment(a.bid)) > this.meta.cash) {
          this.say(t('钱不够加这一口'), C.orange, 1.2);
          return false;
        }
        playerRaise(a);
        this.sound.bid(true);
        this.cells.bid.set(money(a.bid));
        this.auctionLine = t('你出了价，对手在掂量……');
        this.rivalIn = 1.1 + Math.random() * 0.8;
        return true;
      case 'claim':
        if (a === null || a.result !== null) return false;
        this.rivalIn = 0;
        return true;
      case 'pass':
        if (a === null || a.result !== null) return false;
        playerPass(a);
        this.sound.click();
        this.endAuction();
        return true;
      default:
        return false;
    }
  }

  private begin(offer: Offer, job: Job, auction: Auction | null): void {
    this.offer = offer;
    this.job = job;
    this.auction = auction;
    this.settlement = null;
    this.screen = 'bench';
    this.reading = null;
    this.lastWeight = null;
    this.trace = null;
    this.lastTally = -1;
    this.endIn = -1;
    this.lastDoorPhase = '';
    this.doorText = job.door !== null ? t('外面安静') : '';
    for (const k of Object.keys(this.holds)) this.holds[k] = false;
    for (const b of this.cells.bands) b.set(0);
    this.scene.setBox(job.box);
    const mood = job.door === null ? 0 : job.kind === 'black' ? 3 : 2;
    this.scene.setMood(mood);
    this.sound.ambience(mood);
    this.sound.click();
    if (auction !== null) {
      this.cells.bid.set(money(auction.bid));
      this.auctionLine = t('起拍 {bid}。先验货——只有 {n} 次。', { bid: money(auction.bid), n: job.probesLeft ?? 0 });
      this.rivalIn = 6;
      this.auctionCountdown = 7;
    } else this.say(job.door !== null ? t('夜里。门外有人巡逻，到点换班。') : offerTitle(offer), job.door !== null ? C.cyan : C.ink, 2.2);
    this.save();
    this.dirty = true;
  }

  /** 调试 ?bench=幕：直接上一单三层的黑活，锁已开、第一层两块绒布已掀；不碰它就一直停在这一刻（门外照常巡逻，钟拨到 99 分）。测性能用 */
  private benchDemo(act: number): void {
    this.api().cheat.start({ kind: 'black', act, layers: 3, lock: 'pins' });
    const job = this.job!;
    job.clock = 99 * 60;
    startLock(job);
    const p = job.lock.pins;
    while (p.index < p.set.length) {
      p.phase[p.index] = 0;
      pinSet(job);
    }
    peel(job, 0);
    peel(job, 1);
  }

  private save(): void {
    try {
      this.kv.setItem(SAVE_KEY, JSON.stringify(this.meta));
    } catch {
      // 存不了（隐私模式、配额满了）：照玩
    }
  }

  // ───────────────────────── 输入 ─────────────────────────

  private attachInput(): void {
    const c = this.canvas;
    const device = (e: PointerEvent): 'mouse' | 'touch' | 'pen' => (e.pointerType === 'touch' ? 'touch' : e.pointerType === 'pen' ? 'pen' : 'mouse');
    const pos = (e: PointerEvent | WheelEvent): [number, number] => {
      const r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    const world = (x: number, y: number): ReturnType<BenchScene['pick']> => {
      const job = this.job;
      if (job === null || this.screen !== 'bench' || this.modal !== null || this.secretAsk !== null) return null;
      this.r.camera.update(this.cssW / Math.max(1, this.cssH));
      return this.scene.pick(x, y, this.cssW, this.cssH, job);
    };
    c.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      const [x, y] = pos(e);
      try {
        c.setPointerCapture(e.pointerId);
      } catch {
        // 合成的事件没有活动指针
      }
      if (this.ui.pointer({ type: 'down', id: e.pointerId, x, y, device: device(e), time: this.time })) {
        e.preventDefault();
        return;
      }
      const p = world(x, y);
      const job = this.job;
      if (p !== null && job !== null) {
        if (p.t === 'cover') this.act('peel', p.half);
        else if (p.t === 'item') this.act('collect', p.id);
        else if (p.t === 'wire') this.act('listen', p.index);
        else if (p.t === 'lock') {
          if (job.phase === 'sealed') this.act('lock');
          else if (job.box.lock === 'dial') this.dialDrag = { x, id: e.pointerId };
          else this.act('pin');
        }
      }
      e.preventDefault();
    });
    c.addEventListener('pointermove', (e) => {
      const [x, y] = pos(e);
      if (this.dialDrag !== null && this.dialDrag.id === e.pointerId && this.job !== null) {
        dialTurn(this.job, (x - this.dialDrag.x) * 0.7);
        this.dialDrag.x = x;
        return;
      }
      this.ui.pointer({ type: 'move', id: e.pointerId, x, y, device: device(e), time: this.time });
      const p = world(x, y);
      this.scene.setHover(p?.t === 'item' ? p.id : -1, p?.t === 'wire' ? p.index : this.job?.trap?.kind === 'dye' ? this.job.trap.hover : -1);
      c.style.cursor = p !== null && p.t !== 'box' ? 'pointer' : 'default';
    });
    const up = (type: 'up' | 'cancel') => (e: PointerEvent) => {
      const [x, y] = pos(e);
      if (this.dialDrag !== null && this.dialDrag.id === e.pointerId) this.dialDrag = null;
      this.ui.pointer({ type, id: e.pointerId, x, y, device: device(e), time: this.time });
    };
    c.addEventListener('pointerup', up('up'));
    c.addEventListener('pointercancel', up('cancel'));
    c.addEventListener('pointerleave', (e) => this.ui.pointer({ type: 'move', id: e.pointerId, x: -1e4, y: -1e4, device: 'mouse', time: this.time }));
    c.addEventListener(
      'wheel',
      (e) => {
        const [x, y] = pos(e);
        if (this.ui.wheel(x, y, e.deltaY)) e.preventDefault();
        else if (this.job !== null && this.job.phase === 'lock' && this.job.box.lock === 'dial') {
          dialTurn(this.job, Math.sign(e.deltaY) * 4);
          e.preventDefault();
        }
      },
      { passive: false },
    );
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      this.keys.add(e.code);
      if (e.repeat) return;
      this.key(e.code, e.shiftKey);
      if (e.code === 'Space' || e.code === 'Tab') e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private key(code: string, shift: boolean): void {
    this.sound.unlock();
    if (code === 'KeyM') {
      const muted = this.sound.toggleMute();
      this.say(muted ? t('静音') : t('声音开'), C.inkSoft, 0.9);
      return;
    }
    if (code === 'Escape') {
      if (this.modal !== null) this.act('modal', '');
      else this.act('cancelPlate');
      return;
    }
    if (code === 'KeyH') {
      this.act('modal', this.modal === 'help' ? '' : 'help');
      return;
    }
    if (this.modal !== null) return;
    if (this.screen === 'settle') {
      if (code === 'Enter' || code === 'NumpadEnter' || code === 'Space') this.act('home');
      return;
    }
    if (this.screen === 'board') {
      const i = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(code);
      const o = this.meta.offers[i];
      if (o !== undefined) this.act('take', o.id);
      return;
    }
    const job = this.job;
    if (job === null) return;
    const a = this.auction;
    if (a !== null && a.result === null) {
      if (code === 'KeyB') this.act('bid');
      else if (code === 'KeyP') this.act('pass');
    }
    const probes: Record<string, ProbeAction> = { KeyQ: 'knockSide', KeyW: 'knockBottom', KeyE: 'shake', KeyA: 'tiltL', KeyD: 'tiltR', KeyS: 'heft' };
    if ((job.phase === 'sealed' || job.phase === 'loot') && probes[code] !== undefined) {
      this.act('probe', probes[code]);
      return;
    }
    if (code === 'Tab') this.act('xray');
    else if (code === 'Enter' || code === 'NumpadEnter') this.act('cash');
    else if (code === 'Space') {
      if (job.phase === 'sealed') this.act('lock');
      else if (job.phase === 'lock' && job.box.lock === 'pins') this.act('pin');
      else if (job.phase === 'loot') this.act('next');
    } else if (code === 'KeyX' && job.phase === 'loot') this.act('plate');
    else if (job.phase === 'trap' && job.trap?.kind === 'dye') {
      const li = ['Digit1', 'Digit2', 'Digit3'].indexOf(code);
      const ci = ['KeyZ', 'KeyX', 'KeyC'].indexOf(code);
      if (li >= 0) this.act(shift ? 'cut' : 'listen', li);
      else if (ci >= 0) this.act('cut', ci);
    }
  }

  // ───────────────────────── 调试 ─────────────────────────

  api(): GameApi {
    const screenOf = (x: number, y: number, z: number): { x: number; y: number } => {
      this.r.camera.update(this.cssW / Math.max(1, this.cssH));
      const p = this.r.camera.worldToScreen([x, y, z], this.cssW, this.cssH);
      return { x: p.x, y: p.y };
    };
    return {
      state: () => {
        const j = this.job;
        const a = this.auction;
        return {
          screen: this.screen,
          modal: this.modal,
          cash: this.meta.cash,
          act: this.meta.act,
          jobs: this.meta.jobs,
          rep: this.meta.rep,
          wall: this.meta.wall.length,
          phase: j?.phase ?? null,
          kind: j?.kind ?? null,
          lock: j?.box.lock ?? null,
          layer: j?.layer ?? -1,
          layers: j?.box.layers.length ?? 0,
          table: j !== null ? tableValue(j) : 0,
          tableCount: j?.table.length ?? 0,
          noise: j?.noise ?? 0,
          alert: j?.door?.alert ?? 0,
          door: j?.door?.phase ?? null,
          clock: j?.clock ?? null,
          outcome: j?.outcome ?? null,
          trap: j?.trap?.kind ?? null,
          work: this.cells.work.value,
          probes: j?.stats.probes ?? 0,
          probesLeft: j?.probesLeft ?? null,
          covers: j !== null && j.layer >= 0 ? j.covers[j.layer] : null,
          weight: this.lastWeight,
          bid: a?.bid ?? null,
          leader: a?.leader ?? null,
          auction: a?.result ?? (a !== null ? 'open' : null),
          secret: this.secretAsk?.name ?? null,
          toast: this.toast?.text ?? null,
          settlement: this.settlement,
          // 画质档（调试读数，玩家看不见）：如 "low q=low · 3D ×1.22"、桌面 "high auto:desktop · off"；渲染器没开画质档 = null
          quality: this.r.quality?.label ?? null,
        };
      },
      act: (name, arg) => this.act(name, arg),
      hold: (name, down) => this.hold(name, down),
      find: (id) => this.ui.find(id),
      job: () => this.job,
      meta: () => this.meta,
      screenOf,
      items: () => {
        const j = this.job;
        if (j === null || j.layer < 0) return [];
        return j.box.layers[j.layer]!.items.filter((it) => !it.collected && !j.covers[j.layer]![coverOf(it)]!).map((it) => {
          const w = this.scene.itemWorld(it.id) ?? [0, 0, 0];
          return { id: it.id, ...screenOf(w[0], w[1] - 0.02, w[2]) };
        });
      },
      cheat: {
        cash: (n) => {
          this.meta.cash += n;
          this.dirty = true;
        },
        setAct: (n) => {
          this.meta.act = n;
          this.dirty = true;
        },
        give: (id) => {
          this.meta.up[id]++;
          this.dirty = true;
        },
        start: (spec) => {
          const kind = spec.kind ?? 'commission';
          const act = spec.act ?? 1;
          const seed = spec.seed ?? this.seed;
          const box = generateBox(createRng(seed), { ...spec, kind, act });
          if (spec.lock !== undefined) box.lock = spec.lock;
          const offer: Offer = { id: 9999, kind, act, title: box.title, blurb: '', fee: spec.fee ?? 200, entry: 0, rich: spec.rich ?? 1, seed };
          this.modal = null;
          this.begin(offer, createJob(box, createRng(seed ^ 0x9e37), { tools: toolsOf(this.meta) }), null);
        },
        patrol: () => {
          const d = this.job?.door;
          if (d !== null && d !== undefined && d.phase === 'away') d.nextIn = 0;
        },
        clock: (s) => {
          if (this.job !== null && this.job.clock !== null) this.job.clock = s;
        },
        dialToGate: () => {
          const j = this.job;
          if (j === null || j.phase !== 'lock') return;
          const d = j.lock.dial;
          dialTurn(j, d.gates[d.index]! - d.angle);
        },
      },
    };
  }
}
