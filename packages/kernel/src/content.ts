// i18n: strings
// 内容表：五种材质的物理脾气、物件模板、三种箱壳、升级、各幕的数。所有"数"都在这一个文件里，调平衡只动这里。
// 材质的物理数决定它在箱子里怎么动、撞出来多响（probe.ts 用），不是"摇一下查表报名字"。

export type Mat = 'coin' | 'cash' | 'glass' | 'bullion' | 'liquid';
export const MATS: readonly Mat[] = ['coin', 'cash', 'glass', 'bullion', 'liquid'];

export interface MatDef {
  id: Mat;
  name: string;
  /** 静摩擦（坡度的正切）：箱子斜到这个坡度它才开始滑 */
  fric: number;
  /** 撞到箱壁弹回来的比例：大的会连着响好几下 */
  rest: number;
  /** 一件东西拆成几个会各自动的小块（一袋金币 = 好几块） */
  pieces: readonly [number, number];
  /** 同样的动量撞出来多响（纸钞是软的，很闷） */
  loud: number;
  /** 撞一下余音多长（秒）：玻璃最长 */
  ring: number;
  /** 一件的重量范围（千克） */
  mass: readonly [number, number];
  /** 每千克值多少（第一幕的基准；各幕再乘倍数） */
  perKg: number;
  /** 易碎：震多了会裂 */
  fragile: boolean;
}

export const MAT: Readonly<Record<Mat, MatDef>> = {
  coin: { id: 'coin', name: '金币', fric: 0.24, rest: 0.34, pieces: [3, 5], loud: 1.0, ring: 0.12, mass: [0.3, 1.2], perKg: 520, fragile: false },
  cash: { id: 'cash', name: '纸钞', fric: 0.5, rest: 0.04, pieces: [1, 2], loud: 0.22, ring: 0.03, mass: [0.1, 0.5], perKg: 1900, fragile: false },
  glass: { id: 'glass', name: '玻璃', fric: 0.13, rest: 0.48, pieces: [1, 2], loud: 0.85, ring: 0.55, mass: [0.15, 0.7], perKg: 1300, fragile: true },
  bullion: { id: 'bullion', name: '金砖', fric: 0.3, rest: 0.07, pieces: [1, 1], loud: 0.6, ring: 0.08, mass: [1.0, 6.0], perKg: 190, fragile: false },
  liquid: { id: 'liquid', name: '液体', fric: 0.05, rest: 0, pieces: [1, 1], loud: 0.45, ring: 0.3, mass: [0.3, 1.0], perKg: 760, fragile: false },
};

/** 物件的名字：按材质、按成色（0 普通 1 好货 2 稀世） */
export const ITEM_NAMES: Readonly<Record<Mat, readonly (readonly string[])[]>> = {
  coin: [['旧银元一袋', '纪念币一卷', '铜钱串'], ['维多利亚金币袋', '沉船银元卷'], ['双鹰纯金铸币匣', '古罗马金币']],
  cash: [['零钞一扎', '旧版纸币'], ['连号美钞一捆', '不记名债券'], ['冷战兑付券', '未登记无记名票据']],
  glass: [['水晶镇纸', '切割玻璃瓶'], ['珐琅水晶彩蛋', '蓝钻棱镜'], ['无瑕泪滴冠冕', '鸽血红宝胸针']],
  bullion: [['精炼银条', '黄铜锭'], ['九九九小金条', '无编号金砖'], ['皇室双印金锭', '央行重型金砖']],
  liquid: [['陈酿试饮管', '香精原液'], ['炼金水银瓶', '龙涎香原液'], ['液态蓝宝石匣', '极光封存液']],
};

export type Shell = 'wood' | 'steel' | 'armored';
export interface ShellDef {
  id: Shell;
  name: string;
  /** 里面的声音透出来剩多少 */
  pass: number;
  /** 空箱自重（千克） */
  mass: number;
  /** 敲一下箱壁本身响多久（秒） */
  ring: number;
}
export const SHELL: Readonly<Record<Shell, ShellDef>> = {
  wood: { id: 'wood', name: '红木箱', pass: 1.0, mass: 2.5, ring: 0.16 },
  steel: { id: 'steel', name: '钢箱', pass: 0.72, mass: 6, ring: 0.38 },
  armored: { id: 'armored', name: '装甲箱', pass: 0.5, mass: 11, ring: 0.26 },
};

export type TrapKind = 'dye' | 'mercury' | 'relocker';
export const TRAP_NAME: Readonly<Record<TrapKind, string>> = { dye: '染料弹', mercury: '水银开关', relocker: '机械死栓' };

export type JobKind = 'commission' | 'auction' | 'site' | 'black';
export const KIND_NAME: Readonly<Record<JobKind, string>> = { commission: '委托', auction: '盲拍', site: '夜活', black: '黑箱' };

export const BLURB: Readonly<Record<JobKind, readonly string[]>> = {
  commission: ['客人忘了密码，要完好无损地打开。', '遗产清点：打开，逐件登记，别碰坏。', '法拍行送来的，开出来的东西归委托人。'],
  auction: ['封存的无主箱。只许敲、摇、倾、掂，拍下来才能开。'],
  site: ['搬不走的死箱，只能夜里上门拆。门外有人巡逻，到点换班。'],
  black: ['来路别问。装甲壳，里面十有八九带机关。东西归你，但是黑货。'],
};

/** 各幕的数（下标 = 幕 − 1） */
export const ACT = {
  /** 第一层的物件值的倍数 */
  tier: [0.4, 0.55, 1.0],
  /** 每往下一层再乘多少（题目要求 2–3 倍） */
  layerMult: 2.4,
  /** 房租：每 RENT_EVERY 单收一次 */
  rent: [320, 1100, 2800],
  /** 委托的手工费 */
  fee: [[140, 260], [320, 560], [700, 1100]] as const,
  /** 夜活 / 黑箱被堵住时的打点费 */
  bail: [0, 450, 1400],
  /** 夜活 / 黑箱的门道费（进场先付） */
  entry: [0, [400, 800], [900, 1600]] as const,
  /** 死栓卡死后热切割的钱 */
  torch: [120, 360, 900],
} as const;
export const RENT_EVERY = 5;

export const TUNE = {
  // —— 读箱 ——
  /** 一次探查占多少秒（敲 / 摇 / 倾 / 掂） */
  probeSeconds: { knockSide: 1.2, knockBottom: 1.2, shake: 1.8, tiltL: 2.0, tiltR: 2.0, heft: 1.5 },
  /** 低于这个响度的声音听不见（事件直接丢掉） */
  floor: 0.03,
  /** 每往下一层声音再剩多少 */
  layerPass: 0.62,
  /** 摇一次给易碎品攒多少震动 */
  shakeVibe: 0.3,
  // —— 锁 ——
  dialGates: 3,
  dialTol: 9,
  dialTolLube: 13,
  dialSettle: 0.35,
  pinWindow: 0.26,
  pinWindowLube: 0.36,
  /** 电钻：几秒钻开、每秒多少震动 */
  drillSeconds: 4.5,
  drillSecondsCarbon: 3,
  drillVibe: 0.2,
  drillVibeCarbon: 0.09,
  // —— 底板 ——
  unscrewSeconds: 22,
  unscrewSecondsLube: 16,
  prySeconds: 3.5,
  pryVibe: 0.45,
  torchSeconds: 6,
  // —— 机关 ——
  mercuryHold: 2.2,
  /** 剪错线：这一层 / 桌上已经拿出来的东西各折多少 */
  dyeLayerLoss: { cash: 0.8, other: 0.3 },
  dyeTableLoss: 0.3,
  /** 震裂的东西还剩几成 */
  crackKeep: 0.3,
  // —— 门外 ——
  /** 巡逻从听见脚步到停在门口多少秒：这一段就是给你反应的 */
  approachSeconds: 2.4,
  listenSeconds: 2.6,
  leaveSeconds: 1.4,
  /** 两趟巡逻之间隔多久（第二幕 / 第三幕） */
  patrolGap: [[9, 15], [7, 12]] as const,
  /** 噪音掉回去的时间常数（秒）：松手立刻安静 */
  noiseFall: 0.22,
  /** 门口的人听得见的噪音线 */
  hearLine: 0.3,
  /** 被听见时警觉每秒涨多少（涨满 1 = 破门） */
  alertRise: 0.95,
  alertFall: 0.03,
  /** 吵得越久巡逻来得越勤：每多少秒的噪音让间隔缩短一半 */
  heatSeconds: 14,
  /** 现场能待多久（秒）：到点换班，带着桌上的东西走人 */
  siteClock: [[64, 82], [68, 86]] as const,
  // —— 盲拍 ——
  auctionProbes: 4,
  /** 对手估价的对数标准差、出到估价的几成、上头的概率和倍数 */
  rivalSigma: 0.7,
  rivalCap: [0.45, 0.9] as const,
  rivalHot: 0.2,
  rivalHotMult: 1.4,
  // —— 账 ——
  siteSell: 0.9,
  blackSell: [0.55, 0.8, 1.0] as const,
  tip: 0.4,
  finder: 0.12,
  skimSell: 0.8,
} as const;

export type UpgradeId = 'scope' | 'lube' | 'carbon' | 'spectrum' | 'hood' | 'xray' | 'front' | 'cabinet' | 'ticket';
export interface UpgradeDef {
  id: UpgradeId;
  name: string;
  /** 每一级的价钱 */
  price: readonly number[];
  /** 第几幕之后才卖 */
  act: number;
  desc: string;
}
export const UPGRADES: readonly UpgradeDef[] = [
  { id: 'scope', name: '黄铜听诊器', price: [900], act: 1, desc: '箱里的动静放大一倍；听得见机关的滴答；拆染料弹时哪根线在跳一听就知道。' },
  { id: 'lube', name: '精密拨针与润滑油', price: [2200], act: 1, desc: '转盘的卡位更宽、弹子的时机更松；静音拧底板快四分之一。' },
  { id: 'carbon', name: '静音碳纤电钻', price: [6500], act: 2, desc: '钻锁从 4.5 秒变 3 秒，震动减半——易碎品没那么容易裂。' },
  { id: 'spectrum', name: '工业声学频谱仪', price: [16000], act: 2, desc: '台面的仪表从一条波形变成五条材质频带：是什么在响一眼看清（闷住的东西照样看不见）。' },
  { id: 'hood', name: '防爆隔离罩', price: [28000], act: 2, desc: '染料弹炸了只折一半，而且溅不到桌上已经拿出来的东西。' },
  { id: 'xray', name: '便携 X 光机', price: [48000], act: 3, desc: '开箱前直接看见有几层、哪层有机关、染料弹哪根是火线。看不见值多少钱。' },
  { id: 'front', name: '洗钱门面', price: [38000, 110000], act: 3, desc: '一级古董钟表行：黑货从五五折卖到八折；二级私人拍卖行：原价出手。' },
  { id: 'cabinet', name: '暗墙展柜', price: [7000, 26000, 70000], act: 1, desc: '每一级多 8 个展位，藏家圈子认你的眼力：所有出手的货再多卖 4%。' },
  { id: 'ticket', name: '地下拍卖会黑卡', price: [12000], act: 2, desc: '盲拍板上多出一类高价死箱（值钱得多，对手也更上头）。' },
];

export function upgradeDef(id: UpgradeId): UpgradeDef {
  const d = UPGRADES.find((u) => u.id === id);
  if (d === undefined) throw new Error(`没有这个升级：${id}`);
  return d;
}
