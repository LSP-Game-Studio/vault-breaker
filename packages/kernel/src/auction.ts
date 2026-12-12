// i18n: strings
// 盲拍：箱子只许敲、摇、倾、掂（次数有限），不许开。对手各有各的估价——带着不小的误差，
// 有人胆小只出到六成，有人上头会喊过头。所以"跟到所有人弃权"经常是买贵了；读得比他们准才有得赚。
import { TUNE } from './content';
import { fullValue } from './box';
import type { Box } from './box';
import { createJob } from './job';
import type { Job, Tools } from './job';
import { chance, rngLogNormal, rngRange } from './rng';
import type { Rng } from './rng';

export interface Rival {
  name: string;
  /** 他心里这箱值多少 */
  estimate: number;
  /** 最多肯出到多少 */
  cap: number;
  hot: boolean;
  folded: boolean;
}

export type AuctionResult = 'won' | 'lost' | 'passed';

export interface Auction {
  job: Job;
  rivals: Rival[];
  bid: number;
  /** 现在谁领先：−2 还没人出价，−1 你，≥0 第几个对手 */
  leader: number;
  /** 轮到第几个对手表态 */
  turn: number;
  result: AuctionResult | null;
  /** 成交价（你拍下时） */
  price: number;
}

export type AuctionEvent = { t: 'raise'; rival: number; bid: number } | { t: 'fold'; rival: number } | { t: 'won'; price: number } | { t: 'lost'; price: number } | { t: 'idle' };

const NAMES = ['老烟枪杰克', '拍卖行玛莎', '码头的阿坤', '戴手套的先生', '典当行老周'];

function round50(x: number): number {
  return Math.max(50, Math.round(x / 50) * 50);
}

export function increment(bid: number): number {
  return round50(bid * 0.08);
}

export function createAuction(r: Rng, box: Box, tools: Tools, rivals = 2, hotter = false): Auction {
  const v = fullValue(box);
  const list: Rival[] = [];
  const start = Math.floor(rngRange(r, 0, NAMES.length));
  for (let i = 0; i < rivals; i++) {
    const estimate = v * rngLogNormal(r, TUNE.rivalSigma);
    const hot = chance(r, hotter ? TUNE.rivalHot * 1.6 : TUNE.rivalHot);
    const cap = estimate * rngRange(r, TUNE.rivalCap[0], TUNE.rivalCap[1]) * (hot ? TUNE.rivalHotMult : 1);
    list.push({ name: NAMES[(start + i) % NAMES.length]!, estimate, cap, hot, folded: false });
  }
  const low = Math.min(...list.map((x) => x.cap));
  return { job: createJob(box, r, { tools, probes: TUNE.auctionProbes }), rivals: list, bid: round50(low * rngRange(r, 0.3, 0.45)), leader: -2, turn: 0, result: null, price: 0 };
}

/** 你加一口价 */
export function playerRaise(a: Auction): void {
  if (a.result !== null || a.leader === -1) return;
  a.bid = a.leader === -2 ? a.bid : a.bid + increment(a.bid);
  a.leader = -1;
}

/** 你不要了 */
export function playerPass(a: Auction): void {
  if (a.result !== null) return;
  a.result = 'passed';
}

/** 轮到对手：一个还没弃权、也不是领先的人表态——跟，或者弃 */
export function rivalTurn(a: Auction): AuctionEvent {
  if (a.result !== null) return { t: 'idle' };
  const n = a.rivals.length;
  for (let k = 0; k < n; k++) {
    const i = (a.turn + k) % n;
    const rv = a.rivals[i]!;
    if (rv.folded || a.leader === i) continue;
    a.turn = i + 1;
    const next = a.leader === -2 ? a.bid : a.bid + increment(a.bid);
    if (next <= rv.cap) {
      a.bid = next;
      a.leader = i;
      return { t: 'raise', rival: i, bid: next };
    }
    rv.folded = true;
    return { t: 'fold', rival: i };
  }
  // 没人能再表态了
  if (a.leader === -1) {
    a.result = 'won';
    a.price = a.bid;
    a.job.probesLeft = null;
    return { t: 'won', price: a.bid };
  }
  return { t: 'idle' };
}

/** 现在落槌的话是不是你的（对手全弃了、你领先） */
export function canClaim(a: Auction): boolean {
  return a.result === null && a.leader === -1 && a.rivals.every((r) => r.folded);
}

/** 一口气拍完（模拟用）：你最多出到 maxBid */
export function runAuction(a: Auction, maxBid: number): AuctionResult {
  for (let guard = 0; guard < 400 && a.result === null; guard++) {
    if (a.leader !== -1) {
      const next = a.leader === -2 ? a.bid : a.bid + increment(a.bid);
      if (next > maxBid) {
        // 你停手了；如果还没人出过价，让对手先喊一口再走
        playerPass(a);
        break;
      }
      playerRaise(a);
    }
    const e = rivalTurn(a);
    if (e.t === 'idle') break;
  }
  if (a.result === null) a.result = a.leader === -1 ? 'won' : 'lost';
  if (a.result === 'won') {
    a.price = a.bid;
    a.job.probesLeft = null;
  }
  return a.result;
}
