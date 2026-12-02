// 界面树在每个阶段都搭得出来、排得了版（不碰显卡：@dream/ui 在 Node 里就能跑）。
// 防的是"某个阶段的面板里引用了不存在的东西，一进那个阶段就崩"。
import { describe, expect, it } from 'vitest';
import { cell, createUi, fixedMeasure } from '@dream/ui';
import type { Rgba, UiNode } from '@dream/ui';
import {
  NO_TOOLS,
  beginPlate,
  cashOut,
  collect,
  createAuction,
  createJob,
  createMeta,
  createRng,
  doProbe,
  generateBox,
  peel,
  playerRaise,
  setHold,
  settle,
  startLock,
  tick,
} from '@vault/kernel';
import type { Auction, BoxSpec, Job, Offer, TrapKind } from '@vault/kernel';
import { buildHud } from './hud';
import type { HudCells, HudHost, Modal, Screen } from './hud';

const C: Rgba = [1, 1, 1, 1];

function cells(): HudCells {
  return {
    bands: Array.from({ length: 6 }, () => cell(0)),
    noise: cell(0),
    alert: cell(0),
    alertColor: cell<Rgba>(C),
    work: cell(0),
    feel: cell(0.5),
    pulse: [cell(0), cell(0), cell(0)],
    clock: cell('1:20'),
    tally: cell('$0'),
    tallyPop: cell(1),
    bid: cell('$0'),
  };
}

function host(over: Partial<HudHost>): HudHost {
  return {
    screen: 'bench' as Screen,
    modal: null as Modal,
    meta: createMeta(3),
    offer: null,
    job: null,
    auction: null,
    settlement: null,
    cells: cells(),
    toast: { text: '提示', color: C },
    reading: null,
    lastWeight: 7.5,
    secretAsk: null,
    xrayOn: true,
    auctionLine: '有人出价',
    auctionCountdown: 5,
    doorText: '外面安静',
    act: () => undefined,
    hold: () => undefined,
    ...over,
  };
}

function lay(tree: UiNode): number {
  const ui = createUi({ measure: fixedMeasure, glyphs: '0123456789$,.:−-+ ', sprites: {} });
  ui.resize(1600, 900, 1);
  ui.render(tree);
  ui.update(0.016, 0);
  return ui.draw().count;
}

function offerFor(kind: Offer['kind'], act: number): Offer {
  return { id: 1, kind, act, title: '测试箱', blurb: '说明', fee: 200, entry: 300, rich: 1, seed: 5 };
}

function run(job: Job, s: number): void {
  for (let t = 0; t < s && job.phase !== 'ended'; t += 1 / 30) tick(job, 1 / 30);
}

function job(kind: BoxSpec['kind'], act: number, traps: (TrapKind | null)[]): Job {
  const box = generateBox(createRng(9), { kind, act, layers: traps.length, traps, noDecoy: true });
  return createJob(box, createRng(10), { tools: { ...NO_TOOLS, xray: true, scope: true } });
}

describe('界面树', () => {
  it('接单板：三幕、工坊、暗墙、帮助', () => {
    for (const act of [1, 2, 3]) {
      const meta = createMeta(act);
      meta.act = act;
      meta.up.spectrum = 1;
      meta.wall.push({ name: '蓝钻棱镜', mat: 'glass', value: 900, secret: true, source: '某箱' });
      for (const modal of [null, 'shop', 'wall', 'help'] as const) expect(lay(buildHud(host({ screen: 'board', meta, modal })))).toBeGreaterThan(10);
    }
  });

  it('一单活的每个阶段', () => {
    for (const [kind, act, traps] of [['commission', 1, [null, 'mercury']], ['site', 2, [null, 'dye', 'relocker']], ['black', 3, [null, 'dye', 'mercury']]] as const) {
      const j = job(kind, act, [...traps]);
      const meta = createMeta(1);
      meta.act = act;
      meta.up.spectrum = 1;
      const h = host({ job: j, offer: offerFor(kind, act), meta });
      const seen = new Set<string>();
      const snap = (): void => {
        seen.add(j.phase + (j.trap?.kind ?? ''));
        expect(lay(buildHud(h))).toBeGreaterThan(10);
      };
      snap();
      doProbe(j, 'shake', true);
      h.reading = { action: 'shake', weight: null };
      snap();
      j.busyUntil = 0;
      startLock(j);
      snap();
      setHold(j, 'drill');
      run(j, 6);
      for (let layer = 0; layer < traps.length && j.phase === 'loot'; layer++) {
        snap();
        peel(j, 0);
        peel(j, 1);
        for (const it of j.box.layers[j.layer]!.items) collect(j, it.id);
        h.secretAsk = j.box.layers[j.layer]!.items[0] ?? null;
        snap();
        h.secretAsk = null;
        if (layer === traps.length - 1) break;
        beginPlate(j);
        snap();
        setHold(j, 'unscrew');
        for (let g = 0; g < 2000 && (j.phase as string) === 'plate'; g++) tick(j, 1 / 30);
        snap();
        if ((j.phase as string) === 'jam') {
          setHold(j, 'torch');
          run(j, 8);
        }
        if ((j.phase as string) === 'trap') {
          // 机关：直接算它过了（规则在内核的测试里）
          const below = j.box.layers[j.layer + 1]!;
          j.layer = below.index;
          below.opened = true;
          j.trap = null;
          j.plate = null;
          j.phase = 'loot';
        }
      }
      cashOut(j);
      const s = settle(meta, h.offer!, j);
      expect(lay(buildHud({ ...h, screen: 'settle', settlement: s }))).toBeGreaterThan(10);
      expect(seen.has('sealed') && seen.has('lock') && seen.has('loot') && seen.has('plate')).toBe(true);
    }
  });

  it('盲拍条', () => {
    const box = generateBox(createRng(4), { kind: 'auction', act: 2 });
    const a: Auction = createAuction(createRng(5), box, NO_TOOLS);
    const h = host({ job: a.job, auction: a, offer: offerFor('auction', 2) });
    expect(lay(buildHud(h))).toBeGreaterThan(10);
    playerRaise(a);
    expect(lay(buildHud(h))).toBeGreaterThan(10);
  });
});
