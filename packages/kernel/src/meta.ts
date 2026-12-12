// 局外：铺子的账。存款、房租、口碑、风声（嫌疑）、三幕的门槛、台面上的工具和背后的暗墙。
// 一单活做完在这里结算。失手的代价有界：最多丢这一箱和一笔打点费，工具、存款之外的积累、收藏从不回滚。
// 暗墙是"带出即上墙"：稀世货和私藏自动登记成一件藏品，同时照样卖钱——不用在"留着看"和"换钱"之间纠结。
import { t } from '@dream/i18n';
import { ACT, BLURB, RENT_EVERY, TUNE, UPGRADES, upgradeDef } from './content';
import type { JobKind, Mat, UpgradeId } from './content';
import { fullValue, generateBox, itemById } from './box';
import type { Box, BoxSpec } from './box';
import { createAuction } from './auction';
import type { Auction } from './auction';
import { createJob, tableValue } from './job';
import type { Job, Tools } from './job';
import { chance, createRng, rngInt, rngRange } from './rng';
import type { Rng } from './rng';

export interface Offer {
  id: number;
  kind: JobKind;
  act: number;
  title: string;
  blurb: string;
  /** 委托的手工费 */
  fee: number;
  /** 夜活 / 黑箱进场先付的门道费 */
  entry: number;
  /** 高价死箱（要黑卡） */
  rich: number;
  seed: number;
}

export interface WallPiece {
  name: string;
  mat: Mat;
  value: number;
  secret: boolean;
  source: string;
}

export interface Meta {
  v: 1;
  seed: number;
  /** 局外随机数的状态 */
  s: number;
  cash: number;
  /** 累计赚到手的（只增不减：金砖垛按它长） */
  earned: number;
  /** 欠着的房租 */
  arrears: number;
  jobs: number;
  sinceRent: number;
  rep: number;
  suspicion: number;
  act: number;
  /** 进第二幕之后做了几单 */
  greyJobs: number;
  up: Record<UpgradeId, number>;
  wall: WallPiece[];
  offers: Offer[];
  nextOffer: number;
  stats: { busts: number; best: number; cracked: number; blasts: number; auctionsWon: number };
}

export interface SettleLine {
  label: string;
  amount: number;
  /** good 进账、bad 出账、note 只是说明 */
  tone: 'good' | 'bad' | 'note';
}

export interface Settlement {
  kind: JobKind;
  title: string;
  outcome: 'cashed' | 'busted' | 'timeout';
  lines: SettleLine[];
  total: number;
  rep: number;
  suspicion: number;
  pieces: WallPiece[];
  rent: number;
  audit: number;
  actUnlocked: number;
}

export const ACT_GATE = { act2: { rep: 22, jobs: 8 }, act3: { greyJobs: 16, earned: 26000 } } as const;

export function createMeta(seed: number): Meta {
  const m: Meta = {
    v: 1,
    seed,
    s: seed >>> 0 || 1,
    cash: 300,
    earned: 0,
    arrears: 0,
    jobs: 0,
    sinceRent: 0,
    rep: 0,
    suspicion: 0,
    act: 1,
    greyJobs: 0,
    up: { scope: 0, lube: 0, carbon: 0, spectrum: 0, hood: 0, xray: 0, front: 0, cabinet: 0, ticket: 0 },
    wall: [],
    offers: [],
    nextOffer: 1,
    stats: { busts: 0, best: 0, cracked: 0, blasts: 0, auctionsWon: 0 },
  };
  refreshOffers(m);
  return m;
}

export function parseMeta(text: string | null): Meta | null {
  if (text === null) return null;
  try {
    const m = JSON.parse(text) as Meta;
    if (m.v !== 1 || typeof m.cash !== 'number' || !Array.isArray(m.offers)) return null;
    for (const u of UPGRADES) if (typeof m.up[u.id] !== 'number') m.up[u.id] = 0;
    return m;
  } catch {
    return null;
  }
}

function rngOf(m: Meta): Rng {
  return { s: m.s };
}

export function toolsOf(m: Meta): Tools {
  return { scope: m.up.scope > 0, lube: m.up.lube > 0, carbon: m.up.carbon > 0, hood: m.up.hood > 0, xray: m.up.xray > 0 };
}

/** 出手的货多卖多少（展柜） */
export function saleMult(m: Meta): number {
  return 1 + 0.04 * m.up.cabinet;
}

export function wallSlots(m: Meta): number {
  return 8 + 8 * m.up.cabinet;
}

/** 背后那垛金砖有几块（只增不减） */
export function bullionBars(m: Meta): number {
  return Math.min(72, Math.floor(m.earned / 3500));
}

export function rentNow(m: Meta): number {
  return ACT.rent[m.act - 1]!;
}

export function offerTitle(o: Pick<Offer, 'title' | 'rich'>): string {
  return o.rich > 1 ? t('{title}（高价死箱）', { title: t(o.title) }) : t(o.title);
}

function makeOffer(m: Meta, r: Rng, kind: JobKind, rich = 1): Offer {
  const ai = m.act - 1;
  const fee = kind === 'commission' ? Math.round(rngRange(r, ACT.fee[ai]![0], ACT.fee[ai]![1]) / 10) * 10 : 0;
  const e = ACT.entry[ai];
  const entry = (kind === 'site' || kind === 'black') && e !== undefined && typeof e !== 'number' ? Math.round(rngRange(r, e[0], e[1]) / 10) * 10 : 0;
  const seed = (rngInt(r, 0x7fffffff) + 1) >>> 0;
  // 标题从这只箱子本身来（同一个种子生成的箱子就是同一只）
  const box = generateBox(createRng(seed), { kind, act: m.act, rich });
  return { id: m.nextOffer++, kind, act: m.act, title: box.title, blurb: BLURB[kind][rngInt(r, BLURB[kind].length)]!, fee, entry, rich, seed };
}

/** 换一板新活 */
export function refreshOffers(m: Meta): void {
  const r = rngOf(m);
  const o: Offer[] = [];
  if (m.act === 1) {
    for (let i = 0; i < 3; i++) o.push(makeOffer(m, r, 'commission'));
  } else if (m.act === 2) {
    o.push(makeOffer(m, r, 'commission'));
    o.push(makeOffer(m, r, 'auction'));
    o.push(makeOffer(m, r, 'site'));
  } else {
    o.push(makeOffer(m, r, chance(r, 0.5) ? 'auction' : 'commission'));
    o.push(makeOffer(m, r, 'site'));
    o.push(makeOffer(m, r, 'black'));
  }
  if (m.up.ticket > 0) o.push(makeOffer(m, r, 'auction', 3.2));
  m.offers = o;
  m.s = r.s;
}

export function boxOf(offer: Offer, spec: Partial<BoxSpec> = {}): Box {
  return generateBox(createRng(offer.seed), { kind: offer.kind, act: offer.act, rich: offer.rich, ...spec });
}

export type Taken = { ok: true; job: Job; auction: Auction | null; offer: Offer } | { ok: false; why: string };

/** 接一单。夜活 / 黑箱先付门道费；盲拍返回一场拍卖（拍下才付钱） */
export function takeOffer(m: Meta, offerId: number): Taken {
  const offer = m.offers.find((x) => x.id === offerId);
  if (offer === undefined) return { ok: false, why: t('这单已经不在板上了') };
  if (offer.entry > m.cash) return { ok: false, why: t('门道费要 ${entry}，钱不够', { entry: offer.entry }) };
  const box = boxOf(offer);
  const r = createRng((offer.seed ^ 0x5bd1e995) >>> 0);
  m.cash -= offer.entry;
  if (offer.kind === 'auction') {
    const a = createAuction(r, box, toolsOf(m), offer.rich > 1 ? 3 : 2, offer.rich > 1);
    return { ok: true, job: a.job, auction: a, offer };
  }
  return { ok: true, job: createJob(box, r, { tools: toolsOf(m) }), auction: null, offer };
}

/** 拍下来了：付钱 */
export function payAuction(m: Meta, a: Auction): boolean {
  if (a.result !== 'won' || m.cash < a.price) return false;
  m.cash -= a.price;
  m.stats.auctionsWon++;
  return true;
}

function addPiece(m: Meta, out: WallPiece[], p: WallPiece): void {
  if (m.wall.length >= wallSlots(m)) return;
  if (m.wall.some((w) => w.name === p.name)) {
    // 同名的留值更高的那件
    const w = m.wall.find((x) => x.name === p.name)!;
    if (p.value > w.value) w.value = p.value;
    return;
  }
  m.wall.push(p);
  out.push(p);
}

/**
 * 结算一单。offer 是当初接的那一单；没拍下来 / 放弃的盲拍传 job = null（只算做过一单、换一板活）。
 * paid：盲拍的成交价（已经在 payAuction 里付过，这里只是列在账上）
 */
export function settle(m: Meta, offer: Offer, job: Job | null, paid = 0): Settlement {
  const r = rngOf(m);
  const lines: SettleLine[] = [];
  const pieces: WallPiece[] = [];
  let total = 0;
  let rep = 0;
  let susp = 0;
  const mult = saleMult(m);
  const add = (label: string, amount: number, tone: SettleLine['tone'] = amount >= 0 ? 'good' : 'bad'): void => {
    if (amount === 0 && tone !== 'note') return;
    lines.push({ label, amount: Math.round(amount), tone });
    total += Math.round(amount);
  };
  const outcome = job?.outcome ?? 'cashed';
  const title = offerTitle(offer);
  const frontCut = 1 - 0.3 * m.up.front;

  if (job !== null) {
    const box = job.box;
    const items = job.table.map((id) => itemById(box, id)!);
    if (offer.kind === 'commission') {
      add(t('手工费'), offer.fee);
      let lost = 0;
      for (const l of box.layers) for (const it of l.items) if (it.cracked || it.stained) lost += it.base - it.value;
      const clean = lost === 0 && !job.stats.solidPry;
      if (clean && job.layer >= 0) add(t('完好无损的小费'), offer.fee * TUNE.tip);
      let found = 0;
      for (const it of items) {
        const deep = box.layers.findIndex((l) => l.items.includes(it)) > 0;
        if (job.skimmed.includes(it.id)) {
          add(t('私吞：{name}', { name: t(it.name) }), it.value * TUNE.skimSell * mult);
          addPiece(m, pieces, { name: it.name, mat: it.mat, value: it.value, secret: true, source: title });
          susp += 8 * frontCut;
          if (chance(r, 0.25)) {
            rep -= 12;
            lines.push({ label: t('委托人好像知道箱里少了东西'), amount: 0, tone: 'note' });
          }
        } else if (deep) {
          found += it.value;
          if (it.secret) rep += 6;
        }
      }
      if (found > 0) add(t('暗格里的东西如数上交：酬谢'), found * TUNE.finder);
      if (lost > 0) {
        add(t('碰坏了委托人的东西：赔偿'), -Math.min(offer.fee * 3, lost * 0.5));
        rep -= 4;
      }
      if (job.stats.solidPry) {
        add(t('把实心箱底撬坏了：赔偿'), -offer.fee * 0.5);
        rep -= 5;
      }
      if (clean) rep += 3;
    } else if (outcome === 'busted') {
      const gone = tableValue(job);
      lines.push({ label: t('门被撞开：桌上的东西全丢了（值 ${value}）', { value: Math.round(gone) }), amount: 0, tone: 'note' });
      add(t('打点费'), -ACT.bail[offer.act - 1]!);
      susp += 10 * frontCut;
      m.stats.busts++;
    } else {
      const rate = offer.kind === 'black' ? TUNE.blackSell[m.up.front]! : offer.kind === 'site' ? TUNE.siteSell : 1;
      const v = tableValue(job);
      const label = offer.kind === 'black' ? t('黑货出手（{pct}%）', { pct: Math.round(rate * 100) }) : offer.kind === 'site' ? t('销赃（九折）') : t('开出来的货出手');
      add(label, v * rate * mult);
      if (outcome === 'timeout') lines.push({ label: t('换班了：没来得及开的就留在那了'), amount: 0, tone: 'note' });
      for (const it of items) if ((it.grade === 2 || it.secret) && !it.cracked) addPiece(m, pieces, { name: it.name, mat: it.mat, value: it.value, secret: it.secret, source: title });
      if (offer.kind === 'site') susp += 2 * frontCut;
      if (offer.kind === 'black') susp += 4 * frontCut;
    }
    if (paid > 0) lines.push({ label: t('拍下这只箱子花了 ${paid}', { paid }), amount: 0, tone: 'note' });
    if (offer.entry > 0) lines.push({ label: t('门道费 ${entry}（进场时付了）', { entry: offer.entry }), amount: 0, tone: 'note' });
    if (job.fees > 0) add(t('热切割'), -job.fees);
    if (job.door === null && job.stats.tripped > 0) susp += 5 * frontCut;
    m.stats.cracked += job.stats.cracked;
    m.stats.blasts += job.stats.blasts;
    // 复盘：没开的那几层里到底还有什么（读箱读得准不准，这里对答案）
    const unopened = job.box.layers.filter((l) => !l.opened);
    if (outcome !== 'busted') {
      if (unopened.length === 0) lines.push({ label: t('复盘：这只箱子已经见底了，下面没有东西'), amount: 0, tone: 'note' });
      else {
        const v = unopened.reduce((s, l) => s + l.items.reduce((a, it) => a + it.value, 0), 0);
        lines.push({ label: v > 0 ? t('复盘：下面还有 {n} 层没开，里面的东西值 {value} 块', { n: unopened.length, value: Math.round(v) }) : t('复盘：下面还有 {n} 层，是空的诱饵格', { n: unopened.length }), amount: 0, tone: 'note' });
      }
    }
  } else {
    lines.push({ label: t('这箱没拍下来'), amount: 0, tone: 'note' });
    lines.push({ label: t('事后听说：那只箱子里一共值 {value} 块', { value: Math.round(fullValue(boxOf(offer))) }), amount: 0, tone: 'note' });
  }

  // 入账
  if (total >= 0) {
    let income = total;
    if (m.arrears > 0) {
      const pay = Math.min(m.arrears, income);
      m.arrears -= pay;
      income -= pay;
      if (pay > 0) lines.push({ label: t('先还欠的房租 ${pay}', { pay }), amount: 0, tone: 'note' });
    }
    m.cash += income;
    m.earned += total;
  } else {
    const due = -total;
    const pay = Math.min(m.cash, due);
    m.cash -= pay;
    m.arrears += due - pay;
  }
  const net = total - paid - offer.entry;
  if (net > m.stats.best) m.stats.best = net;

  m.jobs++;
  if (m.act >= 2) m.greyJobs++;
  m.rep = Math.max(0, m.rep + rep);
  m.suspicion = Math.max(0, Math.min(100, m.suspicion + susp - 1.5));

  // 房租
  let rent = 0;
  m.sinceRent++;
  if (m.sinceRent >= RENT_EVERY) {
    m.sinceRent = 0;
    rent = rentNow(m);
    const pay = Math.min(m.cash, rent);
    m.cash -= pay;
    if (pay < rent) m.arrears += Math.round((rent - pay) * 1.1);
  }
  // 风声太紧：被查一次，交一笔
  let audit = 0;
  if (m.suspicion >= 60) {
    audit = Math.round(Math.min(m.cash * 0.15, 4000 * m.act));
    m.cash -= audit;
    m.suspicion -= 35;
  }
  // 幕
  let actUnlocked = 0;
  if (m.act === 1 && m.rep >= ACT_GATE.act2.rep && m.jobs >= ACT_GATE.act2.jobs) {
    m.act = 2;
    m.greyJobs = 0;
    actUnlocked = 2;
  } else if (m.act === 2 && m.greyJobs >= ACT_GATE.act3.greyJobs && m.earned >= ACT_GATE.act3.earned) {
    m.act = 3;
    actUnlocked = 3;
  }
  m.s = r.s;
  refreshOffers(m);
  return { kind: offer.kind, title, outcome, lines, total, rep, suspicion: susp, pieces, rent, audit, actUnlocked };
}

export type BuyResult = { ok: true; level: number } | { ok: false; why: string };

export function nextPrice(m: Meta, id: UpgradeId): number | null {
  const d = upgradeDef(id);
  return d.price[m.up[id]] ?? null;
}

export function buyUpgrade(m: Meta, id: UpgradeId): BuyResult {
  const d = upgradeDef(id);
  const price = nextPrice(m, id);
  if (price === null) return { ok: false, why: t('已经是最高级了') };
  if (m.act < d.act) return { ok: false, why: t('第 {act} 幕之后才有门路', { act: d.act }) };
  if (m.arrears > 0) return { ok: false, why: t('先把欠的房租还上') };
  if (m.cash < price) return { ok: false, why: t('要 ${price}，钱不够', { price }) };
  m.cash -= price;
  m.up[id]++;
  if (id === 'ticket') refreshOffers(m);
  return { ok: true, level: m.up[id] };
}

/** 全部升级买齐要多少钱 */
export function totalSink(): number {
  let s = 0;
  for (const u of UPGRADES) for (const p of u.price) s += p;
  return s;
}

export function allBought(m: Meta): boolean {
  return UPGRADES.every((u) => m.up[u.id] >= u.price.length);
}
