// 工作台的 3D 场景：一张木台、一块皮垫、一盏台灯、台灯下的一只箱子；右手边是放战利品的绒盘，左后方是那垛金砖；
// 画面最上沿是房间另一头的门——门缝下的那一线光就是"门外"的全部。这里只管画：规则在内核。
// 箱子的每个零件都挂在一个"箱根"下面：探查时整只箱子跟着倾、晃、被敲得一跳；里面的东西撞一下，箱子就抖一下
// （抖多大由内核那一下撞击的响度定——看到的和听到的是同一件事）。
import { buildEnvMap, studioEnv } from '@dream/engine';
import type { Instance, Material, Mesh, PointLight, Renderer } from '@dream/engine';
import type { Vec3 } from '@dream/format';
import { Geo, blob, box, buildMesh, cyl, lathe } from '@dream/procgen';
import { coverOf, pinPos } from '@vault/kernel';
import type { Box, Item, Job, Mat, Trace } from '@vault/kernel';
import { COL, SHELL_COL } from './theme';

export const BOX = { w: 0.56, d: 0.36, h: 0.24, wall: 0.022, lid: 0.03 };
const TRAY_Y = [0.155, 0.095, 0.04];
const TABLE_X = 0.62;
const DOOR_Z = -2.4;
const FLOOR_Y = -0.8;

type M4 = Float32Array;
function ident(): M4 {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}
function mul(out: M4, a: M4, b: M4): M4 {
  const t = TMP;
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) t[c * 4 + r] = a[r]! * b[c * 4]! + a[4 + r]! * b[c * 4 + 1]! + a[8 + r]! * b[c * 4 + 2]! + a[12 + r]! * b[c * 4 + 3]!;
  out.set(t);
  return out;
}
const TMP = new Float32Array(16);
/** 平移 × 绕 y × 绕 x × 绕 z × 缩放 */
function trs(out: M4, x: number, y: number, z: number, ry = 0, rx = 0, rz = 0, s = 1, sy = s, sz = s): M4 {
  const cy = Math.cos(ry), sY = Math.sin(ry), cx = Math.cos(rx), sX = Math.sin(rx), cz = Math.cos(rz), sZ = Math.sin(rz);
  // R = Ry · Rx · Rz
  const r00 = cy * cz + sY * sX * sZ, r01 = -cy * sZ + sY * sX * cz, r02 = sY * cx;
  const r10 = cx * sZ, r11 = cx * cz, r12 = -sX;
  const r20 = -sY * cz + cy * sX * sZ, r21 = sY * sZ + cy * sX * cz, r22 = cy * cx;
  out[0] = r00 * s; out[1] = r10 * s; out[2] = r20 * s; out[3] = 0;
  out[4] = r01 * sy; out[5] = r11 * sy; out[6] = r21 * sy; out[7] = 0;
  out[8] = r02 * sz; out[9] = r12 * sz; out[10] = r22 * sz; out[11] = 0;
  out[12] = x; out[13] = y; out[14] = z; out[15] = 1;
  return out;
}

interface Part {
  inst: Instance;
  local: M4;
}

interface ItemView {
  item: Item;
  layer: number;
  inst: Instance;
  local: M4;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
  hover: number;
  tintKey: string;
  /** 什么时候冒出来（绒布掀开之后一件接一件） */
  born: number;
}

interface Flyer {
  inst: Instance;
  from: Vec3;
  to: Vec3;
  t: number;
  dur: number;
  arc: number;
  rot: number;
  rz: number;
  scale: number;
  endScale: number;
  die: boolean;
  spin: number;
  /** 是桌上的战利品（被破门时要收走） */
  table?: boolean;
}

function ease(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function paint(w: number, h: number, draw: (g: OffscreenCanvasRenderingContext2D) => void): { pixels: Uint8Array; width: number; height: number } {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d')!;
  draw(g);
  const d = g.getImageData(0, 0, w, h);
  return { pixels: new Uint8Array(d.data.buffer), width: w, height: h };
}

export type Pick = { t: 'item'; id: number } | { t: 'cover'; half: number } | { t: 'lock' } | { t: 'wire'; index: number } | { t: 'box' } | null;

export class BenchScene {
  private readonly m: Record<string, Material> = {};
  private readonly meshes: Record<string, Mesh> = {};
  private readonly root = ident();
  private readonly tmp = ident();
  private readonly tmp2 = ident();
  private parts: Part[] = [];
  private lid: Part | null = null;
  private lidParts: Part[] = [];
  private floors: Part[] = [];
  private screws: Part[] = [];
  private covers: (Part | null)[][] = [];
  private items: ItemView[] = [];
  private dial: Part | null = null;
  private pins: Part[] = [];
  private lamps: { on: Part; off: Part }[] = [];
  private wires: Part[] = [];
  private trapParts: Part[] = [];
  private bead: Part | null = null;
  private jamBar: Part | null = null;
  private readonly flyers: Flyer[] = [];
  private readonly tableInst: Instance[] = [];
  private readonly bars: Instance[] = [];
  private readonly feet: Instance[] = [];
  private readonly strip: Instance;
  private readonly stripLight: PointLight;
  private readonly lamp: PointLight;
  private readonly fill: PointLight;
  private box: Box | null = null;
  private time = 0;
  // 箱子的姿态
  private tilt = 0;
  private shakeX = 0;
  private lift = 0;
  private jx = 0;
  private jy = 0;
  private jvx = 0;
  private jvy = 0;
  private lidAngle = 0;
  private lidTarget = 0;
  private trace: { trace: Trace; t: number; next: number } | null = null;
  private buzz = 0;
  private hoverItem = -1;
  private hoverWire = -1;
  private glintIn = 0;
  private doorMood = 0;
  private alert = 0;
  private trapShown = '';
  private shownLayer = -2;
  private stripKey = '';

  private constructor(
    private readonly r: Renderer,
    private readonly tex: Readonly<Record<string, ImageBitmap>>,
  ) {
    this.materials();
    this.buildRoom();
    this.buildItemMeshes();
    this.lamp = r.lights.add({ position: [-0.2, 0.8, 0.0], color: [1, 0.8, 0.52], intensity: 2.7, radius: 3.0 });
    this.fill = r.lights.add({ position: [0.6, 1.1, 1.6], color: [0.6, 0.62, 0.8], intensity: 0.45, radius: 3.4 });
    const stripGeo = new Geo();
    stripGeo.quad([-0.5, 0, 0], [0.5, 0, 0], [0.5, 0.05, 0], [-0.5, 0.05, 0], [1, 1, 1]);
    this.strip = r.addStatic(r.createMesh(buildMesh(stripGeo, 'strip', { ao: false }), [this.m.strip!]), { castShadow: false });
    trs(this.tmp, 0, FLOOR_Y, DOOR_Z + 0.012);
    this.strip.setMatrix(this.tmp);
    this.stripLight = r.lights.add({ position: [0, FLOOR_Y + 0.12, DOOR_Z + 0.35], color: [1, 0.8, 0.5], intensity: 0.5, radius: 1.8 });
    const foot = r.createMesh(buildMesh(box([0.11, 0.07, 0.02], { col: [0, 0, 0], base: true }), 'foot', { ao: false }), [this.m.black!]);
    for (let i = 0; i < 2; i++) {
      const f = r.addStatic(foot, { castShadow: false });
      f.visible = false;
      this.feet.push(f);
    }
  }

  /** tex：生成的贴图（bench 台面、pad 皮垫）；没有就自己画 */
  static create(r: Renderer, tex: Readonly<Record<string, ImageBitmap>> = {}): BenchScene {
    applyLook(r);
    return new BenchScene(r, tex);
  }

  private materials(): void {
    const r = this.r;
    const mk = (name: string, o: Parameters<Renderer['createMaterial']>[0]): void => {
      this.m[name] = r.createMaterial({ name, kind: 'pbr', baseColor: [1, 1, 1, 1], outline: false, ...o });
    };
    mk('wood', { roughness: 0.48, specular: 0.05 });
    mk('steel', { roughness: 0.42, metallic: 0.6 });
    mk('armored', { roughness: 0.6, metallic: 0.45 });
    mk('brass', { roughness: 0.36, metallic: 0.85, envScale: 1.3 });
    mk('gold', { roughness: 0.32, metallic: 0.9, envScale: 1.2 });
    mk('velvet', { roughness: 1, specular: 0.01, envScale: 0.15 });
    mk('paper', { roughness: 0.82, specular: 0.03 });
    mk('glass', { roughness: 0.05, specular: 0.5, envScale: 2.2, emissive: [0.03, 0.06, 0.08] });
    mk('amber', { roughness: 0.1, specular: 0.35, envScale: 1.8, emissive: [0.05, 0.02, 0.06] });
    mk('matte', { roughness: 0.9, specular: 0.02 });
    mk('black', { roughness: 1, specular: 0, baseColor: [0, 0, 0, 1], unlit: true });
    mk('glow', { unlit: true, baseColor: [1, 0.84, 0.56, 1], emissive: [2.2, 1.7, 1.0] });
    mk('strip', { baseColor: [0, 0, 0, 1], roughness: 1, specular: 0, emissive: [0.6, 0.45, 0.25] });
    mk('lit', { unlit: true, baseColor: [0.4, 1, 0.55, 1], emissive: [0.6, 2.2, 0.9] });
    mk('wireR', { unlit: true, baseColor: [1, 0.25, 0.2, 1], emissive: [0.6, 0.05, 0.03] });
    mk('wireB', { unlit: true, baseColor: [0.25, 0.55, 1, 1], emissive: [0.04, 0.15, 0.6] });
    mk('wireY', { unlit: true, baseColor: [1, 0.85, 0.2, 1], emissive: [0.5, 0.4, 0.03] });
    mk('shade', { roughness: 0.35, specular: 0.08 });
  }

  private mesh(name: string, g: Geo, mat: string): Mesh {
    const had = this.meshes[name];
    if (had !== undefined) return had;
    const mesh = this.r.createMesh(buildMesh(g, name, { ao: false }), [this.m[mat]!]);
    this.meshes[name] = mesh;
    return mesh;
  }

  private buildRoom(): void {
    const r = this.r;
    // 台面：木纹
    const woodImg = this.tex.bench;
    const wood = woodImg !== undefined ? paint(woodImg.width, woodImg.height, (g) => {
      g.drawImage(woodImg, 0, 0);
      // 生成的木头偏亮：压暗一点，灯下才有明暗
      g.fillStyle = 'rgba(10,5,2,0.28)';
      g.fillRect(0, 0, woodImg.width, woodImg.height);
    }) : paint(1024, 512, (g) => {
      g.fillStyle = '#4A2E1A';
      g.fillRect(0, 0, 1024, 512);
      for (let i = 0; i < 900; i++) {
        const y = Math.random() * 512;
        g.strokeStyle = `rgba(${30 + Math.random() * 40},${15 + Math.random() * 20},5,${0.05 + Math.random() * 0.12})`;
        g.lineWidth = 0.6 + Math.random() * 1.6;
        g.beginPath();
        g.moveTo(0, y);
        g.bezierCurveTo(340, y + (Math.random() - 0.5) * 14, 680, y + (Math.random() - 0.5) * 14, 1024, y + (Math.random() - 0.5) * 8);
        g.stroke();
      }
      for (let p = 1; p < 4; p++) {
        g.fillStyle = 'rgba(15,8,3,0.55)';
        g.fillRect(0, p * 128 - 1.5, 1024, 3);
      }
    });
    const top = new Geo();
    const hw = 1.9, hd = 0.85;
    top.quad([-hw, 0, hd], [hw, 0, hd], [hw, 0, -hd], [-hw, 0, -hd], [1, 1, 1], undefined, [[0, 1], [1, 1], [1, 0], [0, 0]]);
    const woodMat = r.createMaterial({ name: 'bench', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: r.createTextureFromPixels(wood.pixels, wood.width, wood.height, true), roughness: 0.82, specular: 0.03, envScale: 0.25, outline: false });
    r.addStatic(r.createMesh(buildMesh(top, 'bench', { ao: false }), [woodMat]), { castShadow: false, terrain: true });
    const apron = box([hw * 2, 0.09, hd * 2], { col: COL.benchWood, bevel: 0.01 });
    apron.translate(0, -0.047, 0);
    r.addStatic(this.mesh('apron', apron, 'wood'), { castShadow: true });
    // 皮垫：箱子就放在它上面
    const padImg = this.tex.pad;
    const mat = padImg !== undefined ? paint(padImg.width, padImg.height, (g) => g.drawImage(padImg, 0, 0)) : paint(512, 384, (g) => {
      g.fillStyle = '#16291F';
      g.fillRect(0, 0, 512, 384);
      for (let i = 0; i < 5000; i++) {
        g.fillStyle = `rgba(${Math.random() < 0.5 ? '255,255,255' : '0,0,0'},${Math.random() * 0.045})`;
        g.fillRect(Math.random() * 512, Math.random() * 384, 2, 2);
      }
      g.strokeStyle = 'rgba(190,160,95,0.55)';
      g.setLineDash([10, 7]);
      g.lineWidth = 2.5;
      g.strokeRect(14, 14, 484, 356);
    });
    const pad = new Geo();
    // 贴图四边各收进去一点：生成的图边上有一圈亮线
    pad.quad([-0.5, 0.004, 0.36], [0.5, 0.004, 0.36], [0.5, 0.004, -0.34], [-0.5, 0.004, -0.34], [1, 1, 1], undefined, [[0.012, 0.985], [0.988, 0.985], [0.988, 0.015], [0.012, 0.015]]);
    const padMat = r.createMaterial({ name: 'pad', kind: 'pbr', baseColor: [1, 1, 1, 1], texture: r.createTextureFromPixels(mat.pixels, mat.width, mat.height, true), roughness: 0.9, specular: 0.02, outline: false });
    r.addStatic(r.createMesh(buildMesh(pad, 'pad', { ao: false }), [padMat]), { castShadow: false, terrain: true });
    // 放战利品的绒盘
    const tray = box([0.42, 0.012, 0.5], { col: COL.velvetDeep, bevel: 0.004, base: true });
    tray.translate(TABLE_X + 0.13, 0.002, 0.0);
    const rim = new Geo();
    for (const [x, z, w, d] of [[0, -0.255, 0.44, 0.012], [0, 0.255, 0.44, 0.012], [-0.215, 0, 0.012, 0.5], [0.215, 0, 0.012, 0.5]] as const) rim.add(box([w, 0.026, d], { col: COL.brass, base: true }).translate(TABLE_X + 0.13 + x, 0.002, z));
    r.addStatic(this.mesh('tray', tray, 'velvet'), { castShadow: false });
    r.addStatic(this.mesh('trayRim', rim, 'brass'), { castShadow: true });
    // 台灯：底座、杆、灯罩（罩里是亮的）
    const lampG = new Geo();
    lampG.add(cyl({ r0: 0.085, r1: 0.075, h: 0.02, sides: 20, col: COL.brass, smooth: true }).translate(-0.66, 0, -0.44));
    lampG.add(cyl({ r0: 0.01, h: 0.66, sides: 8, col: COL.brass, smooth: true }).rotZ(-0.38).translate(-0.66, 0.02, -0.44));
    r.addStatic(this.mesh('lampStand', lampG, 'brass'), { castShadow: true });
    const shade = lathe([[0.13, 0], [0.125, 0.008], [0.05, 0.09], [0.035, 0.11]], 20, { col: [0.012, 0.07, 0.045], smooth: true, capTop: true });
    shade.rotX(-0.25).rotZ(0.55).translate(-0.4, 0.6, -0.42);
    r.addStatic(this.mesh('lampShade', shade, 'shade'), { castShadow: false });
    // 罩子里面是亮的：同一个形状小一圈、面朝里
    const inner = lathe([[0.124, 0.002], [0.119, 0.01], [0.047, 0.088], [0.032, 0.106]], 20, { col: [1, 1, 1], smooth: true, capTop: true });
    inner.flip().rotX(-0.25).rotZ(0.55).translate(-0.4, 0.6, -0.42);
    r.addStatic(this.mesh('lampInner', inner, 'glow'), { castShadow: false });
    // 地、后墙、门
    const floor = box([14, 0.1, 10], { col: [0.02, 0.018, 0.016] });
    floor.translate(0, FLOOR_Y - 0.05, -1);
    r.addStatic(this.mesh('floor', floor, 'matte'), { castShadow: false, terrain: true });
    const wall = new Geo();
    wall.add(box([14, 4, 0.1], { col: COL.wall }).translate(0, FLOOR_Y + 2, DOOR_Z - 0.06));
    // 门板：比墙亮一点，底下留一条缝
    wall.add(box([1.02, 2.1, 0.04], { col: COL.door, bevel: 0.01 }).translate(0, FLOOR_Y + 1.11, DOOR_Z));
    wall.add(box([0.08, 2.2, 0.06], { col: COL.wall }).translate(-0.56, FLOOR_Y + 1.1, DOOR_Z + 0.01));
    wall.add(box([0.08, 2.2, 0.06], { col: COL.wall }).translate(0.56, FLOOR_Y + 1.1, DOOR_Z + 0.01));
    r.addStatic(this.mesh('wall', wall, 'matte'), { castShadow: false });
    // 金砖的网格（那一垛按存下的钱长）
    const bar = new Geo();
    bar.add(box([0.13, 0.036, 0.06], { col: [1, 1, 1], bevel: 0.01, base: true }));
    this.mesh('bar', bar, 'gold');
  }

  private buildItemMeshes(): void {
    const white: Vec3 = [1, 1, 1];
    const coin = new Geo();
    for (let i = 0; i < 4; i++) coin.add(cyl({ r0: 0.03, h: 0.007, sides: 18, col: white, smooth: true }).translate((i % 2) * 0.006 - 0.003, i * 0.0075, i === 3 ? 0.008 : 0));
    coin.add(cyl({ r0: 0.03, h: 0.007, sides: 18, col: white, smooth: true }).rotZ(1.15).translate(0.045, 0.012, 0.01));
    coin.add(cyl({ r0: 0.03, h: 0.007, sides: 18, col: white, smooth: true }).translate(-0.05, 0, 0.022));
    this.mesh('coin', coin, 'gold');
    const cash = new Geo();
    for (let i = 0; i < 2; i++) {
      cash.add(box([0.1, 0.02, 0.048], { col: COL.paper, base: true, bevel: 0.002 }).translate(i * 0.006, i * 0.021, i * 0.004));
      cash.add(box([0.022, 0.0215, 0.05], { col: COL.band, base: true }).translate(i * 0.006, i * 0.021, i * 0.004));
    }
    this.mesh('cash', cash, 'paper');
    const gem = lathe([[0.004, 0], [0.036, 0.022], [0.04, 0.03], [0.026, 0.05], [0, 0.058]], 8, { col: COL.crystal, capTop: false, capBottom: true });
    this.mesh('glass', gem, 'glass');
    const bar = box([0.12, 0.034, 0.056], { col: white, bevel: 0.01, base: true });
    this.mesh('bullion', bar, 'gold');
    const bottle = lathe([[0, 0], [0.026, 0.002], [0.028, 0.045], [0.013, 0.06], [0.012, 0.078], [0.016, 0.082], [0, 0.084]], 12, { col: COL.amber, smooth: true, capTop: true });
    this.mesh('liquid', bottle, 'amber');
  }

  // ───────────────────────── 箱子 ─────────────────────────

  private child(mesh: Mesh, local: M4, opts: { shadow?: boolean; tint?: Vec3 } = {}): Part {
    const inst = this.r.addStatic(mesh, { castShadow: opts.shadow ?? true, ...(opts.tint !== undefined ? { tint: opts.tint } : {}) });
    const p = { inst, local };
    return p;
  }

  /** 换一只箱子（null = 台面上没有箱子） */
  setBox(b: Box | null): void {
    for (const p of [...this.parts, ...this.lidParts, ...this.floors, ...this.screws, ...this.pins, ...this.wires, ...this.trapParts]) p.inst.remove();
    for (const l of this.lamps) {
      l.on.inst.remove();
      l.off.inst.remove();
    }
    this.lid?.inst.remove();
    this.dial?.inst.remove();
    this.bead?.inst.remove();
    this.jamBar?.inst.remove();
    for (const row of this.covers) for (const c of row) c?.inst.remove();
    for (const v of this.items) v.inst.remove();
    for (const f of this.flyers) f.inst.remove();
    for (const t of this.tableInst) t.remove();
    this.parts = [];
    this.lidParts = [];
    this.floors = [];
    this.screws = [];
    this.pins = [];
    this.lamps = [];
    this.wires = [];
    this.trapParts = [];
    this.covers = [];
    this.items = [];
    this.flyers.length = 0;
    this.tableInst.length = 0;
    this.lid = null;
    this.dial = null;
    this.bead = null;
    this.jamBar = null;
    this.box = b;
    this.tilt = this.shakeX = this.lift = this.jx = this.jy = this.jvx = this.jvy = 0;
    this.lidAngle = this.lidTarget = 0;
    this.trace = null;
    this.trapShown = '';
    this.shownLayer = -2;
    if (b === null) return;
    const col = SHELL_COL[b.shell];
    const matName = b.shell === 'wood' ? 'wood' : b.shell;
    const { w, d, h, wall, lid } = BOX;
    const body = new Geo();
    body.add(box([w, 0.02, d], { col, base: true }));
    body.add(box([w, h, wall], { col, base: true, bevel: 0.004 }).translate(0, 0, d / 2 - wall / 2));
    body.add(box([w, h, wall], { col, base: true, bevel: 0.004 }).translate(0, 0, -d / 2 + wall / 2));
    body.add(box([wall, h, d], { col, base: true, bevel: 0.004 }).translate(w / 2 - wall / 2, 0, 0));
    body.add(box([wall, h, d], { col, base: true, bevel: 0.004 }).translate(-w / 2 + wall / 2, 0, 0));
    this.parts.push(this.child(this.r.createMesh(buildMesh(body, 'body', { ao: false }), [this.m[matName]!]), ident()));
    // 包角和箍条
    const trim = new Geo();
    const tc = b.shell === 'wood' ? COL.brass : b.shell === 'steel' ? COL.silver : COL.steel;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) trim.add(box([0.05, h + 0.004, 0.05], { col: tc, base: true, bevel: 0.006 }).translate(sx * (w / 2 - 0.02), 0, sz * (d / 2 - 0.02)));
    if (b.shell !== 'wood') {
      for (const y of [0.05, 0.19]) {
        for (const sz of [-1, 1]) trim.add(box([w + 0.012, 0.022, 0.012], { col: tc, base: true, bevel: 0.003 }).translate(0, y, sz * (d / 2)));
        for (const sx of [-1, 1]) trim.add(box([0.012, 0.022, d + 0.012], { col: tc, base: true, bevel: 0.003 }).translate(sx * (w / 2), y, 0));
      }
    }
    this.parts.push(this.child(this.r.createMesh(buildMesh(trim, 'trim', { ao: false }), [this.m[b.shell === 'wood' ? 'brass' : 'steel']!]), ident()));
    // 三块衬着绒的底板：从上到下。箱子从外面看不出里面有几层
    for (let k = 0; k < 3; k++) {
      const fl = box([w - wall * 2 - 0.004, 0.014, d - wall * 2 - 0.004], { col: k === 0 ? COL.velvet : COL.velvetDeep, base: true });
      this.floors.push(this.child(this.r.createMesh(buildMesh(fl, `floor${k}`, { ao: false }), [this.m.velvet!]), trs(ident(), 0, TRAY_Y[k]! - 0.014, 0), { shadow: false }));
    }
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      const s = this.child(this.mesh('screw', cyl({ r0: 0.011, h: 0.012, sides: 8, col: COL.brass }), 'brass'), trs(ident(), sx * 0.22, 0, sz * 0.12), { shadow: false });
      s.inst.visible = false;
      this.screws.push(s);
    }
    // 箱盖
    const lg = new Geo();
    lg.add(box([w + 0.012, lid, d + 0.012], { col, base: true, bevel: 0.008 }));
    if (b.shell !== 'wood') lg.add(box([w * 0.6, 0.006, d * 0.5], { col: tc, base: true }).translate(0, lid, -0.03));
    this.lid = this.child(this.r.createMesh(buildMesh(lg, 'lid', { ao: false }), [this.m[matName]!]), ident());
    // 锁：盖面前沿的一块铜板，上面是转盘或一排弹子
    const plateG = box([0.3, 0.008, 0.12], { col: COL.brass, base: true, bevel: 0.003 });
    this.lidParts.push(this.child(this.mesh('lockPlate', plateG, 'brass'), trs(ident(), 0, lid, 0.09)));
    if (b.lock === 'dial') {
      const dg = new Geo();
      dg.add(cyl({ r0: 0.048, r1: 0.044, h: 0.016, sides: 28, col: [0.9, 0.9, 0.9], smooth: true }));
      dg.add(cyl({ r0: 0.016, h: 0.03, sides: 12, col: COL.brass, smooth: true }));
      for (let i = 0; i < 12; i++) dg.add(box([0.004, 0.003, i % 3 === 0 ? 0.016 : 0.009], { col: [0.05, 0.04, 0.03], base: true }).translate(0, 0.016, -0.036).rotY((i * Math.PI) / 6));
      dg.add(box([0.007, 0.004, 0.022], { col: [0.9, 0.12, 0.08], base: true }).translate(0, 0.0165, -0.03));
      this.dial = this.child(this.r.createMesh(buildMesh(dg, 'dial', { ao: false }), [this.m.steel!]), ident());
      const mark = box([0.01, 0.006, 0.014], { col: [0.9, 0.12, 0.08], base: true });
      this.lidParts.push(this.child(this.mesh('dialMark', mark, 'wireR'), trs(ident(), 0, lid + 0.008, 0.09 - 0.058), { shadow: false }));
    } else {
      const slot = box([0.27, 0.003, 0.006], { col: [0.03, 0.03, 0.03], base: true });
      this.lidParts.push(this.child(this.mesh('slot', slot, 'matte'), trs(ident(), 0, lid + 0.008, 0.09), { shadow: false }));
      const n = b.shell === 'armored' ? 5 : 4;
      for (let i = 0; i < n; i++) this.pins.push(this.child(this.mesh('pin', box([0.022, 0.022, 0.022], { col: COL.brass, base: true, bevel: 0.005 }), 'brass'), ident()));
    }
    const nLamps = b.lock === 'dial' ? 3 : b.shell === 'armored' ? 5 : 4;
    for (let i = 0; i < nLamps; i++) {
      const g = (): Geo => cyl({ r0: 0.008, h: 0.008, sides: 8, col: [1, 1, 1] });
      const x = b.lock === 'dial' ? 0.085 + i * 0.022 : (i - (nLamps - 1) / 2) * 0.055;
      const z = b.lock === 'dial' ? 0.09 : 0.09 + 0.048;
      const on = this.child(this.mesh('lampOn', g(), 'lit'), trs(ident(), x, lid + 0.008, z), { shadow: false });
      const off = this.child(this.mesh('lampOff', g(), 'matte'), trs(ident(), x, lid + 0.008, z), { shadow: false, tint: [0.1, 0.1, 0.1] });
      on.inst.visible = false;
      this.lamps.push({ on, off });
    }
    this.covers = b.layers.map(() => [null, null]);
    this.applyRoot();
  }

  private makeCover(layer: number, half: number): Part {
    const g = clothGeo(BOX.w / 2 - BOX.wall - 0.006, BOX.d - BOX.wall * 2 - 0.01, layer * 2 + half);
    const x = (half === 0 ? -1 : 1) * (BOX.w / 4 - BOX.wall / 2);
    return this.child(this.r.createMesh(buildMesh(g, 'cover', { ao: false }), [this.m.velvet!]), trs(ident(), x, TRAY_Y[layer]! + 0.07, 0, 0, 0, (half === 0 ? 1 : -1) * 0.03), { shadow: false });
  }

  private itemMesh(mat: Mat): Mesh {
    return this.meshes[mat]!;
  }

  private tintOf(it: Item): Vec3 {
    if (it.stained) return [0.5, 0.2, 0.62];
    if (it.cracked) return [0.4, 0.42, 0.45];
    if (it.mat === 'coin' || it.mat === 'bullion') return it.grade === 0 ? COL.silver : it.grade === 2 ? [1, 0.82, 0.3] : COL.gold;
    if (it.mat === 'glass') return it.grade === 2 ? [1, 0.75, 0.85] : it.grade === 1 ? [0.8, 0.95, 1] : [0.85, 0.9, 0.92];
    if (it.mat === 'liquid') return it.grade === 2 ? [0.5, 0.8, 1.2] : [1, 1, 1];
    return it.grade === 2 ? [1.05, 0.95, 0.8] : [1, 1, 1];
  }

  private itemScale(it: Item): number {
    const ref = it.mat === 'bullion' ? 3 : it.mat === 'coin' ? 0.7 : 0.4;
    return Math.max(0.8, Math.min(1.5, Math.cbrt(it.mass / ref))) * 1.15;
  }

  /** 按内核的状态把箱子的零件摆对：盖子、底板、绒布、物件、机关 */
  sync(job: Job): void {
    const b = job.box;
    if (b !== this.box) this.setBox(b);
    this.lidTarget = job.layer >= 0 ? 1 : 0;
    const shown = job.phase === 'trap' ? job.layer + 1 : job.layer;
    if (shown !== this.shownLayer) {
      // 往下开了一层：上面那块底板飞走，旧的绒布收掉
      for (let k = 0; k < this.floors.length; k++) {
        const f = this.floors[k]!;
        if (k < shown && f.inst.visible && this.shownLayer >= -1) this.flyOff(f, -1);
        f.inst.visible = k >= Math.max(0, shown);
      }
      this.shownLayer = shown;
    }
    for (let k = 0; k < b.layers.length; k++) {
      for (let h = 0; h < 2; h++) {
        const want = k === shown && shown >= 0 && job.covers[k]![h]!;
        const cur = this.covers[k]![h] ?? null;
        if (want && cur === null) this.covers[k]![h] = this.makeCover(k, h);
        else if (!want && cur !== null) {
          // 掀开（peelCloth 没来得及调时）或者这一层过去了
          cur.inst.remove();
          this.covers[k]![h] = null;
        }
      }
    }
    // 物件：只有开着的这一层、绒布掀开了的那一半
    const keep: ItemView[] = [];
    for (const v of this.items) {
      const gone = v.item.collected || v.layer !== job.layer;
      if (gone) v.inst.remove();
      else keep.push(v);
    }
    this.items = keep;
    if (job.layer >= 0 && job.phase !== 'ended') {
      const l = b.layers[job.layer]!;
      let fresh = 0;
      for (const it of l.items) {
        if (it.collected || job.covers[job.layer]![coverOf(it)]!) continue;
        const key = `${it.cracked}|${it.stained}`;
        let v = this.items.find((x) => x.item === it);
        if (v !== undefined && v.tintKey !== key) {
          v.inst.remove();
          this.items = this.items.filter((x) => x !== v);
          v = undefined;
        }
        if (v === undefined) {
          const scale = this.itemScale(it);
          const inst = this.r.addStatic(this.itemMesh(it.mat), { castShadow: true, tint: this.tintOf(it) });
          this.items.push({ item: it, layer: job.layer, inst, local: ident(), x: it.px * 0.17, y: TRAY_Y[job.layer]! + 0.001, z: it.pz * 0.075, rot: ((it.id * 37) % 11) * 0.12 - 0.6, scale, hover: 0, tintKey: key, born: this.time + 0.16 + fresh++ * 0.14 });
        }
      }
    }
    // 锁上的小灯：落了几道 / 按上了几颗
    const done = b.lock === 'dial' ? job.lock.dial.index : job.lock.pins.index;
    const open = job.layer >= 0;
    this.lamps.forEach((l, i) => {
      l.on.inst.visible = open || i < done;
      l.off.inst.visible = !l.on.inst.visible;
    });
    // 螺丝：拆底板的时候才看得见
    for (const s of this.screws) s.inst.visible = job.phase === 'plate';
    // 机关
    const trapKey = job.phase === 'trap' && job.trap !== null ? `${job.trap.kind}|${job.layer}` : job.phase === 'jam' ? `jam|${job.layer}` : '';
    if (trapKey !== this.trapShown) {
      for (const p of [...this.wires, ...this.trapParts]) p.inst.remove();
      this.bead?.inst.remove();
      this.jamBar?.inst.remove();
      this.wires = [];
      this.trapParts = [];
      this.bead = null;
      this.jamBar = null;
      this.trapShown = trapKey;
      const y = TRAY_Y[Math.min(2, job.layer + 1)]! + 0.085;
      if (job.phase === 'trap' && job.trap?.kind === 'dye') {
        const can = cyl({ r0: 0.034, h: 0.11, sides: 12, col: COL.dye, smooth: true }).rotZ(Math.PI / 2).translate(0.055, 0.034, -0.085);
        this.trapParts.push(this.child(this.mesh('can', can, 'shade'), trs(ident(), 0, y, 0)));
        (['wireR', 'wireB', 'wireY'] as const).forEach((mat, i) => {
          const wg = box([0.012, 0.012, 0.2], { col: [1, 1, 1], base: true });
          this.wires.push(this.child(this.mesh(`wire${i}`, wg, mat), trs(ident(), (i - 1) * 0.11, y, 0.03), { shadow: false }));
        });
      } else if (job.phase === 'trap' && job.trap?.kind === 'mercury') {
        const tube = box([0.36, 0.022, 0.044], { col: [0.05, 0.065, 0.075], base: true, bevel: 0.008 });
        this.trapParts.push(this.child(this.mesh('tube', tube, 'shade'), trs(ident(), 0, y, 0)));
        const zone = new Geo();
        for (const sx of [-1, 1]) zone.add(box([0.006, 0.04, 0.05], { col: [1, 1, 1], base: true }).translate(sx * 0.3 * 0.17, 0, 0));
        this.trapParts.push(this.child(this.mesh('zone', zone, 'lit'), trs(ident(), 0, y, 0), { shadow: false }));
        this.bead = this.child(this.mesh('bead', blob({ size: [0.02, 0.018, 0.02], subdiv: 1, noise: 0, smooth: true, col: COL.silver }), 'steel'), ident(), { shadow: false });
      } else if (job.phase === 'jam') {
        const barG = box([BOX.w - 0.07, 0.022, 0.04], { col: COL.steel, base: true, bevel: 0.004 });
        this.jamBar = this.child(this.mesh('jam', barG, 'steel'), trs(ident(), 0, TRAY_Y[job.layer]! + 0.004, 0));
      }
    }
    this.applyRoot();
  }

  private flyOff(p: Part, side: number): void {
    // 复制一份飞走，原件藏起来
    const from: Vec3 = [p.local[12]!, p.local[13]!, p.local[14]!];
    const inst = p.inst;
    p.inst = this.r.addStatic(inst.mesh, { castShadow: false });
    p.inst.visible = false;
    this.flyers.push({ inst, from, to: [side * 0.62, 0.02, 0.25], t: 0, dur: 0.5, arc: 0.3, rot: 0.5, rz: side * 0.4, scale: 1, endScale: 1, die: true, spin: 2 });
  }

  /** 掀一块绒布：往旁边一甩，落在箱子外面 */
  peelCloth(layer: number, half: number): void {
    const c = this.covers[layer]?.[half] ?? null;
    if (c === null) return;
    this.covers[layer]![half] = null;
    const side = half === 0 ? -1 : 1;
    this.flyers.push({ inst: c.inst, from: [c.local[12]!, c.local[13]!, c.local[14]!], to: [side * 0.44, 0.012, 0.16 + half * 0.05], t: 0, dur: 0.42, arc: 0.22, rot: side * 0.5, rz: side * 0.25, scale: 1, endScale: 0.7, die: false, spin: 0 });
  }

  /** 拿起一件：从箱里飞到右边的绒盘上 */
  flyToTable(it: Item, index: number): void {
    const v = this.items.find((x) => x.item === it);
    const from: Vec3 = v !== undefined ? [v.x, v.y, v.z] : [0, 0.2, 0];
    const scale = v?.scale ?? this.itemScale(it);
    if (v !== undefined) {
      v.inst.remove();
      this.items = this.items.filter((x) => x !== v);
    }
    const inst = this.r.addStatic(this.itemMesh(it.mat), { castShadow: true, tint: this.tintOf(it) });
    const col = index % 4;
    const row = Math.floor(index / 4) % 5;
    const to: Vec3 = [TABLE_X + col * 0.095 - 0.01, 0.016 + Math.floor(index / 20) * 0.03, -0.19 + row * 0.095];
    this.flyers.push({ inst, from, to, t: 0, dur: 0.36, arc: 0.26, rot: ((it.id * 53) % 9) * 0.2, rz: 0, scale, endScale: scale * 0.82, die: false, spin: 0, table: true });
    this.tableInst.push(inst);
  }

  /** 桌上的东西被染了 / 全没了 */
  clearTable(): void {
    for (const t of this.tableInst) t.remove();
    this.tableInst.length = 0;
    for (let i = this.flyers.length - 1; i >= 0; i--) if (this.flyers[i]!.table === true) this.flyers.splice(i, 1);
  }

  /** 一次探查：箱子照着做动作，里面每撞一下就抖一下 */
  playTrace(trace: Trace): void {
    this.trace = { trace, t: 0, next: 0 };
  }

  /** 电钻 / 撬棍 / 热切割在干活：箱子发抖（0–1） */
  setBuzz(x: number): void {
    this.buzz = x;
  }

  jolt(x: number, y: number): void {
    this.jvx += x;
    this.jvy += y;
  }

  setHover(itemId: number, wire: number): void {
    this.hoverItem = itemId;
    this.hoverWire = wire;
  }

  /** 门外：0 铺子里（安静的街灯）、2 夜活（手电）、3 黑箱（红蓝） */
  setMood(mood: number): void {
    this.doorMood = mood;
  }

  setBullion(n: number): void {
    while (this.bars.length > n) this.bars.pop()!.remove();
    while (this.bars.length < n) {
      const i = this.bars.length;
      const perRow = 4;
      const layer = Math.floor(i / (perRow * 2));
      const k = i % (perRow * 2);
      const inst = this.r.addStatic(this.meshes.bar!, { castShadow: true, tint: [0.62, 0.46, 0.16] });
      trs(this.tmp, 1.02 + (k % perRow) * 0.14 + (layer % 2) * 0.03, layer * 0.037, -0.6 + Math.floor(k / perRow) * 0.075, layer % 2 === 0 ? 0 : 0.06);
      inst.setMatrix(this.tmp);
      this.bars.push(inst);
    }
  }

  flash(color: Vec3, intensity: number, life = 0.25, at: Vec3 = [0, 0.5, 0.05]): void {
    this.r.lights.flash({ position: at, color, intensity, radius: 3, life });
  }

  sparks(color: Vec3, count: number, at: Vec3 = [0, 0.26, 0.05], speed = 1): void {
    this.r.particles.burst({
      position: at,
      count,
      speed: [0.5 * speed, 1.8 * speed],
      life: [0.25, 0.8],
      size: [0.006, 0.018],
      spread: 1.1,
      radius: 0.05,
      color: [color[0], color[1], color[2], 1],
      colorEnd: [color[0], color[1] * 0.4, color[2] * 0.2, 0],
      gravity: 4,
      drag: 1.4,
      additive: 1,
      shape: 'spark',
      stretch: 0.02,
    });
  }

  /** 世界里的一点画在屏幕哪（飘字、提示用） */
  itemWorld(id: number): Vec3 | null {
    const v = this.items.find((x) => x.item.id === id);
    return v === undefined ? null : [v.x, v.y + 0.05, v.z];
  }

  /** 屏幕上这一点指着什么 */
  pick(px: number, py: number, w: number, h: number, job: Job): Pick {
    const cam = this.r.camera;
    const at = (y: number): Vec3 | null => cam.screenToGround(px, py, w, h, y);
    if (job.phase === 'trap' && job.trap?.kind === 'dye') {
      const p = at(TRAY_Y[Math.min(2, job.layer + 1)]! + 0.09);
      if (p !== null && Math.abs(p[2] - 0.03) < 0.13) for (let i = 0; i < 3; i++) if (Math.abs(p[0] - (i - 1) * 0.11) < 0.045) return { t: 'wire', index: i };
      return null;
    }
    if (job.phase === 'lock' || job.phase === 'sealed') {
      const p = at(BOX.h + BOX.lid);
      if (p !== null && Math.abs(p[0]) < 0.17 && Math.abs(p[2] - 0.09) < 0.075) return { t: 'lock' };
      if (p !== null && Math.abs(p[0]) < BOX.w / 2 && Math.abs(p[2]) < BOX.d / 2) return { t: 'box' };
      return null;
    }
    if (job.phase === 'loot' && job.layer >= 0) {
      const p = at(TRAY_Y[job.layer]! + 0.04);
      if (p === null || Math.abs(p[0]) > BOX.w / 2 || Math.abs(p[2]) > BOX.d / 2 + 0.03) return null;
      const half = p[0] < 0 ? 0 : 1;
      if (job.covers[job.layer]![half]!) return { t: 'cover', half };
      let best: ItemView | null = null;
      let bd = 0.075;
      for (const v of this.items) {
        const dd = Math.hypot(v.x - p[0], v.z - p[2]);
        if (dd < bd) {
          bd = dd;
          best = v;
        }
      }
      return best !== null ? { t: 'item', id: best.item.id } : { t: 'box' };
    }
    return null;
  }

  private applyRoot(): void {
    // 箱根：倾斜绕着低的那条底边转
    const side = this.tilt >= 0 ? 1 : -1;
    const px = (side * BOX.w) / 2;
    trs(this.root, px + this.shakeX + this.jx, this.lift + Math.max(0, this.jy), 0, 0, 0, -this.tilt);
    trs(this.tmp, -px, 0, 0);
    mul(this.root, this.root, this.tmp);
    const put = (p: Part): void => {
      if (p.inst.visible) p.inst.setMatrix(mul(this.tmp2, this.root, p.local));
    };
    for (const p of this.parts) put(p);
    for (const p of this.floors) put(p);
    for (const p of this.screws) put(p);
    for (const p of this.trapParts) put(p);
    for (const p of this.wires) put(p);
    if (this.bead !== null) put(this.bead);
    if (this.jamBar !== null) put(this.jamBar);
    for (const row of this.covers) for (const c of row) if (c !== null) put(c);
    // 盖子：绕后上沿的铰链往后翻
    if (this.lid !== null) {
      const a = this.lidAngle * 1.75;
      const hinge = trs(this.tmp, 0, BOX.h, -BOX.d / 2, 0, -a);
      const lidRoot = mul(new Float32Array(16), this.root, hinge);
      const off = trs(this.tmp, 0, 0, BOX.d / 2);
      mul(lidRoot, lidRoot, off);
      this.lid.inst.setMatrix(lidRoot);
      for (const p of this.lidParts) p.inst.setMatrix(mul(this.tmp2, lidRoot, p.local));
      for (const l of this.lamps) {
        if (l.on.inst.visible) l.on.inst.setMatrix(mul(this.tmp2, lidRoot, l.on.local));
        if (l.off.inst.visible) l.off.inst.setMatrix(mul(this.tmp2, lidRoot, l.off.local));
      }
      if (this.dial !== null) this.dial.inst.setMatrix(mul(this.tmp2, lidRoot, this.dial.local));
      for (const p of this.pins) p.inst.setMatrix(mul(this.tmp2, lidRoot, p.local));
    }
    for (const v of this.items) {
      // 冒出来：从小到大、略微过头再回来
      const bt = Math.max(0, Math.min(1, (this.time - v.born) / 0.24));
      const pop = bt <= 0 ? 0.001 : 1 + 0.22 * Math.sin(bt * Math.PI) * (1 - bt) + (bt - 1) * (1 - bt) * 0;
      const s = v.scale * (1 + v.hover * 0.14) * (bt < 1 ? Math.max(0.001, bt * bt * (3 - 2 * bt)) * pop : 1);
      trs(v.local, v.x, v.y + v.hover * 0.012, v.z, v.rot + v.hover * 0.2, 0, 0, s);
      v.inst.setMatrix(mul(this.tmp2, this.root, v.local));
    }
  }

  update(dt: number, job: Job | null, alert: number, noise: number): void {
    this.time += dt;
    this.alert = alert;
    // 探查的动作
    let tilt = 0;
    let shake = 0;
    let lift = 0;
    const tr = this.trace;
    if (tr !== null) {
      tr.t += dt;
      const t = tr.t;
      const a = tr.trace.action;
      if (a === 'tiltL' || a === 'tiltR') {
        const dir = a === 'tiltL' ? -1 : 1;
        const k = t < 0.5 ? t / 0.5 : t < 1.4 ? 1 : Math.max(0, 1 - (t - 1.4) / 0.45);
        const i = Math.min(tr.trace.shift.length - 1, Math.floor(t / 0.05));
        // 重心偏过去的时候箱子被压得更歪一点：重东西迟一拍压下来看得见
        tilt = dir * 0.2 * ease(k) + (tr.trace.shift[i] ?? 0) * 0.55;
      } else if (a === 'shake') {
        shake = Math.sin(t * 12.6) * 0.045 * Math.max(0, 1 - t / 1.6);
      } else if (a === 'heft') {
        const w = tr.trace.weight ?? 6;
        // 越重，掂起来越低、越慢
        lift = Math.sin(Math.min(1, t / 1.3) * Math.PI) * Math.max(0.03, 0.11 - w * 0.005);
      } else if (t < 0.12) this.jvy += (a === 'knockBottom' ? 2.2 : 0) * (t < 0.03 ? 1 : 0);
      while (tr.next < tr.trace.events.length && tr.trace.events[tr.next]!.t <= t) {
        const e = tr.trace.events[tr.next++]!;
        const k = e.gain * (e.kind === 'shell' ? 0.5 : 1);
        this.jvx += e.pan * k * 0.55;
        this.jvy += k * 0.5;
        if (a === 'knockSide' && e.kind === 'shell') this.jvx += 0.5;
      }
      if (t > tr.trace.duration + 0.2) this.trace = null;
    }
    // 干活的震动
    if (this.buzz > 0) {
      this.jvx += (Math.random() - 0.5) * this.buzz * 1.6;
      this.jvy += Math.random() * this.buzz * 0.5;
    }
    // 弹簧：把抖动拉回去
    this.jvx += -this.jx * 900 * dt;
    this.jvy += -this.jy * 900 * dt;
    this.jvx *= Math.pow(0.0005, dt);
    this.jvy *= Math.pow(0.0005, dt);
    this.jx += this.jvx * dt;
    this.jy += this.jvy * dt;
    this.tilt += (tilt - this.tilt) * Math.min(1, dt * 22);
    this.shakeX = shake;
    this.lift += (lift - this.lift) * Math.min(1, dt * 18);
    this.lidAngle += (this.lidTarget - this.lidAngle) * Math.min(1, dt * 7);

    if (job !== null && this.box === job.box) {
      const lidY = BOX.lid;
      if (this.dial !== null) trs(this.dial.local, 0, lidY + 0.008, 0.09, (-job.lock.dial.angle * Math.PI) / 180);
      this.pins.forEach((p, i) => {
        const set = job.lock.pins.set[i] === true || job.layer >= 0;
        const z = set ? 0 : pinPos(job, i) * 0.04;
        const cur = !set && i === job.lock.pins.index && job.phase === 'lock';
        trs(p.local, (i - (this.pins.length - 1) / 2) * 0.055, lidY + 0.008 - (set ? 0.012 : 0), 0.09 + z, 0, 0, 0, cur ? 1.25 : 1);
      });
      if (job.phase === 'plate' && job.plate !== null) {
        const p = job.plate.progress;
        const fl = this.floors[job.layer];
        if (fl !== undefined) trs(fl.local, 0, TRAY_Y[job.layer]! - 0.014 + (job.plate.pried ? p * 0.02 : 0), 0, 0, 0, job.plate.pried ? p * 0.22 : 0);
        this.screws.forEach((s, i) => trs(s.local, (i % 2 === 0 ? -1 : 1) * 0.22, TRAY_Y[job.layer]! + (job.plate!.pried ? 0 : p * 0.03), (i < 2 ? -1 : 1) * 0.12, job.plate!.pried ? 0 : p * 40));
      }
      if (this.bead !== null && job.trap?.kind === 'mercury') {
        const y = TRAY_Y[Math.min(2, job.layer + 1)]! + 0.085 + 0.016;
        trs(this.bead.local, job.trap.pos * 0.17, y, 0);
      }
      this.wires.forEach((wv, i) => {
        const y = TRAY_Y[Math.min(2, job.layer + 1)]! + 0.085;
        const cut = job.trap?.kind === 'dye' && job.trap.cut[i] === true;
        wv.inst.visible = !cut;
        const hov = i === this.hoverWire ? 1 : 0;
        trs(wv.local, (i - 1) * 0.11, y, 0.03, 0, 0, 0, 1 + hov * 1.2, 1 + hov * 1.2, 1);
      });
    }
    for (const v of this.items) v.hover += ((v.item.id === this.hoverItem ? 1 : 0) - v.hover) * Math.min(1, dt * 14);
    this.applyRoot();

    // 飞着的东西（绒布、底板、拿出来的物件）
    for (let i = this.flyers.length - 1; i >= 0; i--) {
      const f = this.flyers[i]!;
      if (f.t >= 1) continue;
      f.t = Math.min(1, f.t + dt / f.dur);
      const e = ease(f.t);
      const x = f.from[0] + (f.to[0] - f.from[0]) * e;
      const y = f.from[1] + (f.to[1] - f.from[1]) * e + Math.sin(Math.PI * f.t) * f.arc;
      const z = f.from[2] + (f.to[2] - f.from[2]) * e;
      const s = f.scale + (f.endScale - f.scale) * e;
      trs(this.tmp, x, y, z, f.rot * e + f.spin * f.t, 0, f.rz * e, s);
      f.inst.setMatrix(this.tmp);
      if (f.t >= 1 && f.die) {
        f.inst.remove();
        this.flyers.splice(i, 1);
      }
    }

    // 值钱的东西偶尔闪一下
    this.glintIn -= dt;
    if (this.glintIn <= 0 && this.items.length > 0) {
      this.glintIn = 0.22 + Math.random() * 0.3;
      const v = this.items[Math.floor(Math.random() * this.items.length)]!;
      if (v.item.grade >= 1 && !v.item.cracked && !v.item.stained) {
        this.r.particles.burst({ position: [v.x + (Math.random() - 0.5) * 0.04, v.y + 0.04 + Math.random() * 0.03, v.z + (Math.random() - 0.5) * 0.03], count: v.item.grade === 2 ? 3 : 1, speed: [0.02, 0.12], life: [0.25, 0.6], size: [0.008, 0.02], spread: 3.1, radius: 0.01, color: [1, 0.95, 0.7, 1], colorEnd: [1, 0.8, 0.3, 0], gravity: -0.2, drag: 2, additive: 1, shape: 'spark', stretch: 0 });
      }
    }

    // 门缝下的光：巡逻的人走过来，光被两只脚挡掉一截
    const d = job?.door ?? null;
    const mood = this.doorMood;
    let glow = mood === 0 ? 0.35 : 0.9;
    let col: Vec3 = mood === 0 ? [1, 0.78, 0.5] : mood === 2 ? [0.82, 0.9, 1] : Math.sin(this.time * 5) > 0 ? [1, 0.3, 0.25] : [0.3, 0.45, 1];
    if (mood === 2) glow = 0.75 + Math.sin(this.time * 1.7) * 0.12;
    let fx = -9;
    if (d !== null) {
      if (d.phase === 'approach') {
        fx = -0.75 + (d.t / 2.4) * 0.75;
        glow *= 1.25;
      } else if (d.phase === 'listen') {
        fx = 0;
        glow *= 1.5;
      } else if (d.phase === 'leave') fx = (d.t / 1.4) * 0.8;
    }
    const step = d !== null && d.phase !== 'listen' ? Math.sin(this.time * 9) * 0.03 : 0;
    this.feet.forEach((f, i) => {
      f.visible = fx > -5 && Math.abs(fx) < 0.52;
      if (f.visible) {
        trs(this.tmp, fx + (i === 0 ? -0.09 : 0.09) + (i === 0 ? step : -step), FLOOR_Y - 0.005, DOOR_Z + 0.03);
        f.setMatrix(this.tmp);
      }
    });
    const sk = glow * (mood === 0 ? 0.9 : 1.5);
    const sc: Vec3 = alert > 0.5 && mood !== 0 ? [1, 0.25, 0.2] : col;
    const key = `${sk.toFixed(2)}|${sc[0].toFixed(1)}|${sc[2].toFixed(1)}`;
    if (key !== this.stripKey) {
      this.stripKey = key;
      this.m.strip!.setPbr({ emissive: [sc[0] * sk, sc[1] * sk, sc[2] * sk] });
    }
    this.stripLight.intensity = glow * (1 + alert * 1.5);
    this.stripLight.color = alert > 0.5 && mood !== 0 ? [1, 0.25, 0.2] : col;
    // 台灯：警觉高的时候发紧；有噪音时微微发颤
    this.lamp.intensity = 2.7 - alert * 0.8 + (noise > 0.3 ? (Math.random() - 0.5) * 0.25 : 0);
    const p = this.r.post;
    p.vignette = 0.55 + alert * 0.25;
    p.vignetteColor = [0.02 + alert * 0.1, 0.012, 0.01];
  }
}

/** 一块软塌塌的绒布：细分过的面，带几道褶 */
function clothGeo(w: number, d: number, seed: number): Geo {
  const g = new Geo();
  const sg = g.smoothGroup();
  const nx = 12;
  const nz = 10;
  const at = (i: number, j: number): Vec3 => {
    const x = (i / nx - 0.5) * w;
    const z = (j / nz - 0.5) * d;
    const edge = Math.min(i, nx - i, j, nz - j) / 2;
    const y = Math.sin(x * 34 + seed * 1.7) * 0.005 + Math.cos(z * 27 + seed) * 0.004 + Math.sin((x + z) * 19 + seed * 0.6) * 0.003 - (edge < 1 ? (1 - edge) * 0.012 : 0);
    return [x, y + 0.012, z];
  };
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) g.quad(at(i, j + 1), at(i + 1, j + 1), at(i + 1, j), at(i, j), COL.cloth, { sg });
  return g;
}

function applyLook(r: Renderer): void {
  r.camera.target = [0.12, 0.06, -0.12];
  r.camera.pitch = (44 * Math.PI) / 180;
  r.camera.yaw = 0;
  r.camera.distance = 2.9;
  r.camera.fov = (34 * Math.PI) / 180;
  r.camera.near = 0.05;
  r.camera.far = 30;

  r.light.direction = [-0.25, 1, 0.3];
  r.light.color = [0.2, 0.17, 0.13];
  r.light.ambientSky = [0.035, 0.038, 0.055];
  r.light.ambientGround = [0.02, 0.016, 0.012];
  r.env.intensity = 1;
  r.env.diffuse = 0.05;
  r.setEnvironment(buildEnvMap(64, studioEnv({ walls: [0.16, 0.11, 0.07], floor: [0.1, 0.065, 0.035], lamps: [{ dir: [-0.35, 1, 0.1], color: [5.5, 4.4, 2.8], size: 42 }, { dir: [0.8, 0.3, 0.6], color: [0.6, 0.8, 1.3], size: 30 }] })));
  r.outline.mode = 'none';

  const s = r.shadow;
  s.bounds = { min: [-1.4, -0.1, -0.9], max: [1.4, 1.0, 0.9] };
  s.resolution = 2048;
  s.normalBias = 1.2;
  s.softRadius = 2.4;

  r.background = [0.006, 0.005, 0.005];
  const f = r.fog;
  f.color = [0.006, 0.005, 0.005];
  f.start = 6;
  f.end = 16;
  f.heightBottom = -30;
  f.heightTop = -20;
  f.opacity = 0.9;

  const p = r.post;
  p.tonemap = 'filmic';
  p.exposure = 1.0;
  p.contrast = 1.06;
  p.saturation = 1.06;
  p.palette = 0;
  p.paper = 0;
  p.vignette = 0.55;
  p.vignetteInner = 0.42;
  p.vignetteOuter = 1.2;
  p.vignetteColor = [0.02, 0.012, 0.01];
  p.keepWidth = 0;
  p.ao = 0.55;
  p.aoRadius = 0.07;
  p.aoDistance = 8;
  r.bloom.strength = 0.4;
  r.bloom.threshold = 1.05;
}
