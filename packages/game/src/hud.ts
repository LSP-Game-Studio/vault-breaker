// 界面：@dream/ui 搭、显卡画（整页没有 DOM 元素）。这里只把 Game 的状态变成一棵界面树；点了什么都交回 Game.act。
//   接单板  三四单活、铺子的账、去工坊 / 暗墙
//   工作台  左上：这一单和账；左：台面仪表（波形、重心、总重——不写材质的名字；买了频谱仪才分频带）；
//           右：桌上已经拿出来的东西和总值；下：这一阶段能做的事；上方正中留空——那里是门缝
//   盖在上面的：盲拍条、私藏怎么办、X 光、结算、工坊、暗墙、怎么读箱
// 每帧在变的数（波形、噪音、警觉、进度）是 Cell：改了只改实例行，不对账、不布局。
import { isSourceLanguage, t } from '@dream/i18n';
import { bar, box, col, glyphs, row, scroll, spacer, text } from '@dream/ui';
import type { Cell, Layout, Look, Rgba, UiNode } from '@dream/ui';
import {
  ACT,
  ACT_GATE,
  KIND_NAME,
  MAT,
  MATS,
  PROBE_NAME,
  RENT_EVERY,
  SHELL,
  TRAP_NAME,
  UPGRADES,
  bullionBars,
  canClaim,
  canProbe,
  increment,
  itemById,
  leftInLayer,
  nextPrice,
  offerTitle,
  rentNow,
  tableValue,
  wallSlots,
  xray,
} from '@vault/kernel';
import type { Auction, Item, Job, Meta, Offer, ProbeAction, Settlement } from '@vault/kernel';
import { C, KIND_UI, MAT_ICON, MAT_UI, font, money } from './theme';

export type Screen = 'board' | 'bench' | 'settle';
export type Modal = null | 'shop' | 'wall' | 'help';

export interface HudCells {
  /** 频谱仪的五条带 + 空腔 */
  bands: Cell<number>[];
  noise: Cell<number>;
  alert: Cell<number>;
  alertColor: Cell<Rgba>;
  /** 手上这件事的进度（钻、撬、拧、割） */
  work: Cell<number>;
  /** 转盘离卡位多近 / 弹子的位置 / 水银珠的位置（0–1） */
  feel: Cell<number>;
  pulse: Cell<number>[];
  clock: Cell<string>;
  tally: Cell<string>;
  tallyPop: Cell<number>;
  bid: Cell<string>;
}

export interface Reading {
  action: ProbeAction;
  weight: number | null;
}

export interface HudHost {
  screen: Screen;
  modal: Modal;
  meta: Meta;
  offer: Offer | null;
  job: Job | null;
  auction: Auction | null;
  settlement: Settlement | null;
  cells: HudCells;
  toast: { text: string; color: Rgba } | null;
  reading: Reading | null;
  /** 最近一次掂出来的总重 */
  lastWeight: number | null;
  secretAsk: Item | null;
  xrayOn: boolean;
  /** 盲拍：对手刚说了什么 */
  auctionLine: string;
  /** 盲拍：再不加价还有几秒落槌 */
  auctionCountdown: number;
  doorText: string;
  act(name: string, arg?: number | string): void;
  hold(name: string, down: boolean): void;
}

// ───────────────────────── 小零件 ─────────────────────────

function T(s: string, size: number, color: Rgba = C.ink, weight = 400, extra: { key?: string; id?: string; wrap?: boolean; align?: 'start' | 'center' | 'end'; maxLines?: number; layout?: Layout } = {}): UiNode {
  return text(s, { font: font(size, weight), color, ...extra });
}

function panel(props: { id?: string; key?: string; layout?: Layout; look?: Look }, children: readonly UiNode[]): UiNode {
  return col({ ...props, layout: { padding: 14, gap: 8, ...props.layout }, look: { fill: C.panel, radius: 12, border: { width: 1.5, color: C.edge }, shadow: { blur: 18, y: 6, color: [0, 0, 0, 0.5] }, ...props.look } }, children);
}

interface ButtonOpts {
  kind?: 'primary' | 'danger' | 'plain' | 'good';
  disabled?: boolean;
  w?: number | `${number}%`;
  h?: number;
  size?: number;
  sub?: string;
  grow?: number;
  /** 按住才算（钻、撬、拧）：按下、松开各通知一次 */
  hold?: (down: boolean) => void;
}

function button(id: string, label: string, onTap: (() => void) | null, o: ButtonOpts = {}): UiNode {
  const kind = o.kind ?? 'plain';
  const fill = kind === 'primary' ? C.brass : kind === 'danger' ? C.redDark : kind === 'good' ? C.greenDark : C.button;
  const hover: Rgba = kind === 'primary' ? [1, 0.72, 0.2, 1] : kind === 'danger' ? [0.3, 0.03, 0.02, 1] : kind === 'good' ? [0.03, 0.16, 0.07, 1] : C.buttonHover;
  const ink = o.disabled === true ? C.disabledInk : kind === 'primary' ? C.brassInk : C.ink;
  const edge = kind === 'primary' ? C.brassDark : kind === 'danger' ? C.red : kind === 'good' ? C.green : C.edgeBright;
  const kids: UiNode[] = [T(label, o.size ?? 16, ink, 700, { wrap: false })];
  if (o.sub !== undefined) kids.push(T(o.sub, 11.5, o.disabled === true ? C.disabledInk : kind === 'primary' ? C.brassInk : C.inkSoft, 400, { wrap: false }));
  const hold = o.hold;
  const padX = isSourceLanguage() ? 16 : 8;
  return col(
    {
      id,
      key: id,
      layout: { width: o.w ?? 'auto', height: o.h ?? 48, padding: [0, padX], align: 'center', justify: 'center', gap: 1, shrink: 0, ...(o.grow !== undefined ? { grow: o.grow } : {}) },
      look: { fill, radius: 9, border: { width: 1.5, color: edge } },
      states: { hover: { fill: hover }, press: { fill: C.buttonPress }, disabled: { fill: C.disabled, border: { width: 1.5, color: C.edge } } },
      ...(o.disabled === true ? { disabled: true } : {}),
      ...(onTap !== null ? { onTap } : {}),
      ...(hold !== undefined ? { onDrag: (phase: 'start' | 'move' | 'end' | 'cancel') => (phase === 'start' ? hold(true) : phase === 'move' ? undefined : hold(false)) } : {}),
    },
    kids,
  );
}

function gap(h: number): UiNode {
  return box({ layout: { height: h, shrink: 0 } });
}

function tag(label: string, color: Rgba, size = 12): UiNode {
  return box({ layout: { padding: [2, 8], shrink: 0 }, look: { fill: [color[0], color[1], color[2], 0.18], radius: 6, border: { width: 1, color } } }, [T(label, size, color, 700, { wrap: false })]);
}

function meter(label: string, value: Cell<number>, fill: Cell<Rgba> | Rgba, w: number, note?: string): UiNode {
  return col({ layout: { gap: 3 } }, [
    row({ layout: { justify: 'between' } }, [T(label, 12.5, C.inkSoft), ...(note !== undefined ? [T(note, 12, C.inkDim)] : [])]),
    bar(value, { fill, back: [0, 0, 0, 0.5], radius: 4, layout: { width: w, height: 9 } }),
  ]);
}

function kv(k: string, v: string, color: Rgba = C.ink): UiNode {
  return row({ layout: { justify: 'between', gap: 12 } }, [T(k, 13, C.inkSoft, 400, { wrap: false }), T(v, 13.5, color, 700, { wrap: false })]);
}

// ───────────────────────── 接单板 ─────────────────────────

function statusPanel(h: HudHost): UiNode {
  const m = h.meta;
  const kids: UiNode[] = [
    T(t('灯下黑箱'), 26, C.brass, 800),
    T(m.act === 1 ? t('第一幕 · 快倒闭的锁匠铺') : m.act === 2 ? t('第二幕 · 灰色的夜活') : t('第三幕 · 黑箱'), 14, C.inkSoft),
    gap(4),
    kv(t('存款'), money(m.cash), C.brass),
    kv(t('房租'), t('{rent} · 还有 {n} 单到期', { rent: money(rentNow(m)), n: RENT_EVERY - m.sinceRent })),
  ];
  if (m.arrears > 0) kids.push(kv(t('欠着的房租'), money(m.arrears), C.red));
  kids.push(kv(t('口碑'), String(Math.round(m.rep))));
  if (m.act >= 2) kids.push(kv(t('风声'), `${Math.round(m.suspicion)} / 100`, m.suspicion >= 45 ? C.orange : C.ink));
  kids.push(kv(t('做过'), t('{n} 单', { n: m.jobs })));
  kids.push(gap(4));
  if (m.act === 1) kids.push(T(t('口碑到 {rep}、做满 {jobs} 单，手艺会传到另一个圈子里。', { rep: ACT_GATE.act2.rep, jobs: ACT_GATE.act2.jobs }), 12.5, C.inkDim));
  else if (m.act === 2) kids.push(T(t('灰活做满 {jobs} 单、累计赚到 {earned}，会有人送来一只不该接的箱子。', { jobs: ACT_GATE.act3.greyJobs, earned: money(ACT_GATE.act3.earned) }), 12.5, C.inkDim));
  else kids.push(T(t('黑货只能折价出手——除非你有一间自己的门面。'), 12.5, C.inkDim));
  kids.push(gap(6));
  kids.push(button('btn-shop', t('工坊'), () => h.act('modal', 'shop'), { sub: t('工具 · 仪器 · 门面') }));
  kids.push(button('btn-wall', t('暗墙'), () => h.act('modal', 'wall'), { sub: t('{used} / {slots} 件 · 金砖 {bars} 块', { used: m.wall.length, slots: wallSlots(m), bars: bullionBars(m) }) }));
  kids.push(button('btn-help', t('怎么读箱'), () => h.act('modal', 'help'), { sub: 'H' }));
  return panel({ id: 'status', layout: { width: 300, inset: { left: 20, top: 20 } } }, kids);
}

function offerCard(h: HudHost, o: Offer, i: number): UiNode {
  const color = KIND_UI[o.kind];
  const pay =
    o.kind === 'commission'
      ? t('手工费 {fee}　完好无损另有小费', { fee: money(o.fee) })
      : o.kind === 'auction'
        ? t('价高者得　拍下才能开')
        : o.kind === 'black'
          ? t('门道费 {entry}　开出来的归你（黑货）', { entry: money(o.entry) })
          : t('门道费 {entry}　开出来的归你（九折销赃）', { entry: money(o.entry) });
  const cant = o.entry > h.meta.cash;
  return col(
    { key: `offer-${o.id}`, id: `offer-${i}`, layout: { width: 330, padding: 16, gap: 8 }, look: { fill: C.panelLight, radius: 12, border: { width: 2, color } } },
    [
      row({ layout: { gap: 8, align: 'center' } }, [tag(t(KIND_NAME[o.kind]), color, 13), ...(o.rich > 1 ? [tag(t('高价'), C.red, 12)] : [])]),
      T(offerTitle(o), 19, C.ink, 700),
      T(t(o.blurb), 13.5, C.inkSoft, 400, { layout: { height: 58 } }),
      T(pay, 13, color),
      button(`take-${i}`, o.kind === 'auction' ? t('去验货') : t('接下'), () => h.act('take', o.id), { kind: 'primary', disabled: cant, sub: cant ? t('钱不够付门道费') : `${i + 1}` }),
    ],
  );
}

function board(h: HudHost): UiNode[] {
  const offers = h.meta.offers;
  return [
    statusPanel(h),
    col({ key: 'board', layout: { inset: { left: 350, right: 20, top: 110 }, align: 'center', gap: 14 } }, [
      T(t('今天板上的活'), 17, C.inkSoft),
      row({ layout: { gap: 16, justify: 'center' } }, offers.map((o, i) => offerCard(h, o, i))),
    ]),
  ];
}

// ───────────────────────── 工作台 ─────────────────────────

function jobPanel(h: HudHost, job: Job): UiNode {
  const o = h.offer!;
  const kids: UiNode[] = [
    row({ layout: { gap: 8, align: 'center' } }, [tag(t(KIND_NAME[job.kind]), KIND_UI[job.kind], 13), T(t(SHELL[job.box.shell].name), 13, C.inkSoft)]),
    T(offerTitle(o), 18, C.ink, 700, { maxLines: 2 }),
    kv(t('存款'), money(h.meta.cash), C.brass),
  ];
  if (job.kind === 'commission') kids.push(kv(t('手工费'), money(o.fee)));
  if (job.layer >= 0) kids.push(kv(t('已经开到'), t('第 {layer} 层', { layer: job.layer + 1 })));
  if (job.fees > 0) kids.push(kv(t('热切割'), money(-job.fees), C.red));
  return panel({ id: 'job', layout: { width: 290, inset: { left: 20, top: 20 } } }, kids);
}

function doorPanel(h: HudHost, job: Job): UiNode | null {
  if (job.door === null) return null;
  const c = h.cells;
  const strikes = Math.round(job.door.floor * 2);
  return panel({ id: 'door', layout: { width: 290, inset: { left: 20, top: 190 }, gap: 9 }, look: { border: { width: 1.5, color: job.door.phase === 'listen' ? C.red : job.door.phase === 'approach' ? C.orange : C.edge } } }, [
    row({ layout: { justify: 'between', align: 'center' } }, [T(t('门外'), 15, C.ink, 700), glyphs(c.clock, { font: font(22, 800), color: C.cyan, reserve: 5, id: 'clock' })]),
    T(h.doorText, 13.5, job.door.phase === 'listen' ? C.red : job.door.phase === 'approach' ? C.orange : C.inkSoft, 700, { id: 'door-text' }),
    meter(t('屋里的动静'), c.noise, C.orange, 262, t('过线就听得见')),
    meter(t('警觉'), c.alert, c.alertColor, 262, strikes > 0 ? t('出过 {n} 次岔子', { n: strikes }) : t('涨满破门')),
    T(t('到点换班：带着桌上的东西走，不算失手。'), 11.5, C.inkDim),
  ]);
}

function instrument(h: HudHost, job: Job): UiNode {
  const c = h.cells;
  const top = job.door !== null ? 372 : 190;
  const look: Look = { fill: C.panel, border: { width: 1.5, color: C.edge } };
  const kids: UiNode[] = [];
  const shell = SHELL[job.box.shell];
  kids.push(kv(t('总重'), h.lastWeight !== null ? `${h.lastWeight.toFixed(1)} kg` : t('没掂过'), C.ink));
  kids.push(T(t('这种{shell}空着大约 {mass} kg', { shell: t(shell.name), mass: shell.mass }), 11.5, C.inkDim));
  if (h.meta.up.spectrum > 0) {
    const bandLabelW = isSourceLanguage() ? 30 : 48;
    const bandBarW = isSourceLanguage() ? 222 : 204;
    kids.push(T(t('频谱仪：是什么在响'), 12.5, C.brass, 700));
    MATS.forEach((m, i) => kids.push(row({ key: `band-${m}`, layout: { gap: 6, align: 'center' } }, [T(t(MAT[m].name), 11.5, MAT_UI[m], 700, { wrap: false, layout: { width: bandLabelW } }), bar(c.bands[i]!, { fill: MAT_UI[m], back: [0, 0, 0, 0.5], radius: 3, layout: { width: bandBarW, height: 6 } })])));
    kids.push(row({ layout: { gap: 6, align: 'center' } }, [T(t('空腔'), 11.5, C.cyan, 700, { wrap: false, layout: { width: bandLabelW } }), bar(c.bands[5]!, { fill: C.cyan, back: [0, 0, 0, 0.5], radius: 3, layout: { width: bandBarW, height: 6 } })]));
  } else kids.push(T(t('仪表只画震动和重心，不告诉你是什么——那得靠听和看。'), 11, C.inkDim));
  // 波形和重心是引擎的屏幕形状画的（每帧在变）：这两块不铺底色，留给它们
  return col({ id: 'instrument', key: 'instrument', layout: { width: 290, inset: { left: 20, top } } }, [
    col({ layout: { padding: [10, 14, 6, 14], gap: 2 }, look: { ...look, radius: 12 } }, [
      row({ layout: { justify: 'between', align: 'center' } }, [T(t('台面仪表'), 15, C.ink, 700), T(h.reading !== null ? t(PROBE_NAME[h.reading.action]) : t('还没探查'), 12.5, C.inkSoft, 400, { id: 'reading-name' })]),
      T(t('震动：每撞一下一道，余音越长拖得越久'), 11, C.inkDim),
    ]),
    box({ id: 'trace-area', layout: { height: 78 } }),
    col({ layout: { padding: [4, 14], gap: 0 }, look }, [row({ layout: { justify: 'between' } }, [T(t('左'), 10.5, C.inkDim), T(t('重心'), 11, C.inkSoft), T(t('右'), 10.5, C.inkDim)])]),
    box({ id: 'cog-area', layout: { height: 16 } }),
    col({ layout: { padding: [8, 14, 12, 14], gap: 6 }, look: { ...look, radius: 12 } }, kids),
  ]);
}

function tallyPanel(h: HudHost, job: Job): UiNode {
  const items = job.table.map((id) => itemById(job.box, id)!);
  const rows: UiNode[] = items.slice(-9).map((it) => {
    const label =
      it.cracked && it.stained
        ? t('{name}（裂）（染）', { name: t(it.name) })
        : it.cracked
          ? t('{name}（裂）', { name: t(it.name) })
          : it.stained
            ? t('{name}（染）', { name: t(it.name) })
            : t(it.name);
    return row({ key: `it-${it.id}`, layout: { gap: 8, align: 'center' } }, [
      T(MAT_ICON[it.mat], 15),
      T(label, 13, it.secret ? C.violet : it.grade === 2 ? C.brass : C.ink, it.grade === 2 ? 700 : 400, { wrap: false, layout: { grow: 1, shrink: 1 } }),
      T(money(it.value), 13, it.cracked || it.stained ? C.orange : C.inkSoft, 700, { wrap: false }),
    ]);
  });
  if (items.length > 9) rows.unshift(T(t('……还有 {n} 件', { n: items.length - 9 }), 12, C.inkDim));
  const title = job.kind === 'commission' ? t('清点出来的（委托人的）') : job.door !== null ? t('桌上的（走出门才算你的）') : t('桌上的');
  return panel({ id: 'tally', layout: { width: 320, inset: { right: 20, top: 20 }, gap: 6 } }, [
    row({ layout: { justify: 'between', align: 'center' } }, [T(title, 14, C.ink, 700), T(t('{n} 件', { n: items.length }), 12.5, C.inkSoft)]),
    glyphs(h.cells.tally, { font: font(34, 800), color: C.brass, reserve: 9, scale: h.cells.tallyPop, id: 'tally-total' }),
    ...(rows.length > 0 ? rows : [T(t('还空着'), 13, C.inkDim)]),
  ]);
}

function xrayPanel(h: HudHost, job: Job): UiNode {
  const x = xray(job);
  const lines: UiNode[] = [];
  for (let k = 0; k < x.layers; k++) {
    const tr = x.traps[k];
    const hasTrap = tr !== null && tr !== undefined && !job.box.layers[k]!.opened;
    const textLine = !hasTrap
      ? t('第 {layer} 层：{count} 件', { layer: k + 1, count: x.counts[k]! })
      : tr === 'dye'
        ? t('第 {layer} 层：{count} 件　底板上有{trap}（火线是第 {wire} 根）', { layer: k + 1, count: x.counts[k]!, trap: t(TRAP_NAME[tr]), wire: x.live[k]! + 1 })
        : t('第 {layer} 层：{count} 件　底板上有{trap}', { layer: k + 1, count: x.counts[k]!, trap: t(TRAP_NAME[tr]) });
    lines.push(T(textLine, 13, hasTrap ? C.orange : C.ink));
  }
  return panel({ id: 'xray', layout: { width: 320, inset: { right: 20, bottom: 150 } }, look: { border: { width: 1.5, color: C.cyan } } }, [T(t('X 光'), 14, C.cyan, 700), ...lines, T(t('看得见结构，看不见值多少钱。'), 11.5, C.inkDim)]);
}

function probeButtons(h: HudHost, job: Job): UiNode[] {
  const ok = canProbe(job);
  const en = !isSourceLanguage();
  const mk = (a: ProbeAction, key: string): UiNode => button(`probe-${a}`, t(PROBE_NAME[a]), () => h.act('probe', a), { disabled: !ok, sub: key, w: en ? 100 : 96, ...(en ? { size: 14.5 } : {}) });
  return [mk('knockSide', 'Q'), mk('knockBottom', 'W'), mk('shake', 'E'), mk('tiltL', 'A'), mk('tiltR', 'D'), mk('heft', 'S')];
}

function actionBar(h: HudHost, job: Job): UiNode {
  const c = h.cells;
  const kids: UiNode[] = [];
  let coach = '';
  const a = h.auction;
  const bidding = a !== null && a.result === null;
  if (job.phase === 'sealed') {
    kids.push(...probeButtons(h, job));
    if (bidding) coach = t('验货：只许敲、摇、倾、掂，还能做 {n} 次。读出个大概，再决定出不出价。', { n: job.probesLeft ?? 0 });
    else {
      kids.push(button('btn-lock', t('动锁'), () => h.act('lock'), { kind: 'primary', sub: t('空格'), w: 110 }));
      coach = t('先读箱：敲、摇、倾、掂。里面的东西怎么动，你就听到、看到什么。读够了再动锁。');
    }
  } else if (job.phase === 'lock') {
    if (job.box.lock === 'dial') {
      kids.push(col({ layout: { width: 330, gap: 4 } }, [T(t('转盘：第 {index} / {total} 道', { index: Math.min(job.lock.dial.index + 1, job.lock.dial.gates.length), total: job.lock.dial.gates.length }), 13, C.inkSoft), bar(c.feel, { fill: C.green, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 330, height: 10 } }), T(t('A / D 或拖动转盘。滴答声越亮越近，到位停一下。'), 11.5, C.inkDim)]));
      coach = t('静音开锁：听滴答声找卡位（慢、没声音）。赶时间就按住 F 用电钻——快，但是响、震，还会触发死栓。');
    } else {
      kids.push(col({ layout: { width: 330, gap: 4 } }, [T(t('弹子：第 {index} / {total} 颗', { index: Math.min(job.lock.pins.index + 1, job.lock.pins.set.length), total: job.lock.pins.set.length }), 13, C.inkSoft), bar(c.feel, { fill: C.brass, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 330, height: 10 } }), T(t('发亮的弹子滑到刻线上（条走到正中）时按空格。'), 11.5, C.inkDim)]));
      kids.push(button('btn-pin', t('按下'), () => h.act('pin'), { sub: t('空格'), w: 96 }));
      coach = t('静音开锁：看准了再按，按歪了会出声。赶时间就按住 F 用电钻——快，但是响、震，还会触发死栓。');
    }
    kids.push(button('btn-drill', t('电钻'), null, { kind: 'danger', sub: t('按住 F'), w: 110, hold: (d) => h.hold('loud', d) }));
    kids.push(col({ layout: { width: 120, gap: 4 } }, [T(t('钻进去'), 12, C.inkSoft), bar(c.work, { fill: C.orange, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 120, height: 10 } })]));
  } else if (job.phase === 'loot') {
    const left = leftInLayer(job);
    const covered = job.covers[job.layer]!.some((x) => x);
    kids.push(...probeButtons(h, job));
    const en = !isSourceLanguage();
    kids.push(button('btn-plate', t('往下撬'), () => h.act('plate'), { kind: 'danger', sub: 'X', w: en ? 114 : 110, ...(en ? { size: 15 } : {}) }));
    kids.push(button('btn-cash', job.kind === 'commission' ? t('交活') : t('见好就收'), () => h.act('cash'), { kind: 'good', sub: t('回车'), w: 120 }));
    coach = covered ? t('点绒布掀开（或按空格）。') : left > 0 ? t('一件件拿（点它，或按空格）。') : t('这一层拿完了。见好就收，还是往下撬？敲敲箱底、再掂一掂，听听下面还有没有东西。');
  } else if (job.phase === 'plate') {
    kids.push(button('btn-unscrew', t('拧螺丝'), null, { sub: t('按住 G · 慢、静'), w: 150, hold: (d) => h.hold('quiet', d) }));
    kids.push(button('btn-pry', t('撬棍'), null, { kind: 'danger', sub: t('按住 F · 快、响、震'), w: 160, hold: (d) => h.hold('loud', d) }));
    kids.push(col({ layout: { width: 220, gap: 4 } }, [T(t('底板'), 12, C.inkSoft), bar(c.work, { fill: C.orange, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 220, height: 10 } })]));
    kids.push(button('btn-cancel', t('不拆了'), () => h.act('cancelPlate'), { sub: 'Esc', w: 96 }));
    coach = t('拆底板。撬棍快，但那一下会触发水银开关和死栓；下面要是实心的，砸出来的声音能把人招来。拿不准就拧。');
  } else if (job.phase === 'jam') {
    kids.push(button('btn-torch', t('热切割 {fee}', { fee: money(ACT.torch[job.box.act - 1]!) }), null, { kind: 'danger', sub: t('按住 F · 响'), w: 190, hold: (d) => h.hold('loud', d) }));
    kids.push(col({ layout: { width: 220, gap: 4 } }, [T(t('切开'), 12, C.inkSoft), bar(c.work, { fill: C.orange, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 220, height: 10 } })]));
    kids.push(button('btn-cash', t('见好就收'), () => h.act('cash'), { kind: 'good', sub: t('回车'), w: 120 }));
    coach = t('死栓落了：钻过锁、撬过底板，它就把下一层锁死。花钱热切割，或者带着桌上的走。');
  } else if (job.phase === 'trap' && job.trap?.kind === 'dye') {
    const names = [t('红线'), t('蓝线'), t('黄线')];
    const cols = [C.red, C.cyan, C.brass];
    const en = !isSourceLanguage();
    for (let i = 0; i < 3; i++) {
      kids.push(
        col({ key: `wire-${i}`, layout: { width: 150, gap: 5, padding: 8 }, look: { fill: C.panelLight, radius: 9, border: { width: job.trap.hover === i ? 2.5 : 1.5, color: cols[i]! } } }, [
          row({ layout: { justify: 'between', align: 'center' } }, [T(names[i]!, 14, cols[i]!, 700), T(job.trap.hover === i ? t('在听') : '', 11.5, C.inkSoft)]),
          bar(c.pulse[i]!, { fill: cols[i]!, back: [0, 0, 0, 0.5], radius: 3, layout: { width: 134, height: 8 } }),
          row({ layout: { gap: 6 } }, [button(`listen-${i}`, t('听'), () => h.act('listen', i), { sub: `${i + 1}`, h: 40, w: en ? 68 : 62, size: en ? 13.5 : 14 }), button(`cut-${i}`, t('剪'), () => h.act('cut', i), { kind: 'danger', sub: 'ZXC'[i]!, h: 40, w: en ? 56 : 62, size: en ? 13.5 : 14 })]),
        ]),
      );
    }
    kids.push(button('btn-cash', t('不赌了，收手'), () => h.act('cash'), { kind: 'good', sub: t('回车'), w: 130 }));
    coach = job.tools.scope
      ? t('染料弹。三根线里一根是火线：把听诊器搭上去听，跳得最实的那根就是。剪错了，这一层和桌上的东西都要染。')
      : t('染料弹。三根线里一根是火线：把听诊器搭上去听，跳得最实的那根就是。（没有听诊器，三根都在跳，得多听几下比一比。）剪错了，这一层和桌上的东西都要染。');
  } else if (job.phase === 'trap' && job.trap?.kind === 'mercury') {
    kids.push(button('btn-left', t('◀ 往左扶'), null, { sub: t('按住 A'), w: 130, hold: (d) => h.hold('left', d) }));
    kids.push(col({ layout: { width: 300, gap: 4 } }, [T(t('水银珠'), 12, C.inkSoft), bar(c.feel, { fill: C.cyan, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 300, height: 10 } }), bar(c.work, { fill: C.green, back: [0, 0, 0, 0.5], radius: 4, layout: { width: 300, height: 6 } })]));
    kids.push(button('btn-right', t('往右扶 ▶'), null, { sub: t('按住 D'), w: 130, hold: (d) => h.hold('right', d) }));
    coach = t('水银开关。把水银珠稳在两道绿线中间两秒多（下面那条走满）；滚到头就响警报。');
  }
  return col({ key: 'bar', layout: { inset: { left: 330, right: 360, bottom: 18 }, align: 'center', gap: 8 } }, [
    ...(coach !== '' ? [box({ id: 'coach', layout: { padding: [6, 14], maxWidth: 860 }, look: { fill: [0, 0, 0, 0.6], radius: 8 } }, [T(coach, 13.5, C.ink, 400, { align: 'center' })])] : []),
    row({ layout: { gap: 8, align: 'end', justify: 'center', padding: [8, 10] }, look: { fill: [0.02, 0.016, 0.012, 0.62], radius: 12 } }, kids),
  ]);
}

function auctionBar(h: HudHost, a: Auction): UiNode {
  const mine = a.leader === -1;
  const next = a.leader === -2 ? a.bid : a.bid + increment(a.bid);
  const cant = next > h.meta.cash;
  const claim = canClaim(a);
  return panel({ id: 'auction', layout: { inset: { left: 330, right: 360, top: 96 }, align: 'center', gap: 8, padding: 12 }, look: { border: { width: 2, color: C.brass } } }, [
    row({ layout: { gap: 16, align: 'center', justify: 'center' } }, [
      T(t('盲拍'), 15, C.brass, 800),
      T(a.leader === -2 ? t('起拍价') : mine ? t('你领先') : t('{name} 领先', { name: t(a.rivals[a.leader]!.name) }), 14, mine ? C.green : C.ink, 700),
      glyphs(h.cells.bid, { font: font(28, 800), color: C.brass, reserve: 8, id: 'bid' }),
      ...a.rivals.map((r, i) => tag(r.folded ? t('{name}：弃', { name: t(r.name) }) : t(r.name), r.folded ? C.inkDim : a.leader === i ? C.orange : C.inkSoft, 12)),
    ]),
    T(h.auctionLine, 13.5, C.inkSoft, 400, { align: 'center', id: 'auction-line' }),
    row({ layout: { gap: 10, justify: 'center' } }, [
      button('btn-bid', claim ? t('落槌：归你了') : mine ? t('等对手表态…') : t('加到 {bid}', { bid: money(next) }), () => h.act(claim ? 'claim' : 'bid'), { kind: 'primary', disabled: (mine && !claim) || (!mine && cant), sub: cant && !mine ? t('钱不够') : 'B', w: 220 }),
      button('btn-pass', t('不要了'), () => h.act('pass'), { sub: 'P', w: 110 }),
      ...(a.leader >= 0 ? [T(t('{n} 秒后落槌', { n: Math.ceil(h.auctionCountdown) }), 13, h.auctionCountdown < 3 ? C.red : C.inkSoft, 700)] : []),
    ]),
  ]);
}

function secretPanel(h: HudHost, it: Item): UiNode {
  return box({ key: 'secret-shade', layout: { inset: { left: 0, top: 0, right: 0, bottom: 0 }, align: 'center', justify: 'center' }, look: { fill: C.shade } }, [
    panel({ id: 'secret', layout: { width: 520, gap: 10, padding: 20 }, look: { border: { width: 2, color: C.violet } } }, [
      T(t('暗格里有一件不在清单上的东西'), 18, C.violet, 800),
      T(t('{icon} {name}　估 {value}', { icon: MAT_ICON[it.mat], name: t(it.name), value: money(it.value) }), 17, C.ink, 700),
      T(t('委托人多半不知道它在这。如数上交：口碑涨，另有酬谢。私吞：折价出手、上你的暗墙、风声变紧——万一委托人其实知道，口碑就砸了。'), 13.5, C.inkSoft),
      row({ layout: { gap: 10, justify: 'end' } }, [button('btn-declare', t('如数上交'), () => h.act('declare'), { kind: 'good', w: 150 }), button('btn-skim', t('私吞'), () => h.act('skim'), { kind: 'danger', w: 110 })]),
    ]),
  ]);
}

function bench(h: HudHost, job: Job): UiNode[] {
  const out: UiNode[] = [jobPanel(h, job)];
  const door = doorPanel(h, job);
  if (door !== null) out.push(door);
  out.push(instrument(h, job));
  out.push(tallyPanel(h, job));
  if (h.xrayOn && job.tools.xray) out.push(xrayPanel(h, job));
  else if (job.tools.xray) out.push(box({ key: 'xray-btn', layout: { inset: { right: 20, bottom: 150 } } }, [button('btn-xray', t('X 光'), () => h.act('xray'), { sub: 'Tab', w: 100 })]));
  if (job.phase !== 'ended') out.push(actionBar(h, job));
  if (h.auction !== null && h.auction.result === null) out.push(auctionBar(h, h.auction));
  if (h.secretAsk !== null) out.push(secretPanel(h, h.secretAsk));
  return out;
}

// ───────────────────────── 盖在上面的面板 ─────────────────────────

function shade(key: string, child: UiNode): UiNode {
  return box({ key, layout: { inset: { left: 0, top: 0, right: 0, bottom: 0 }, align: 'center', justify: 'center' }, look: { fill: C.shade } }, [child]);
}

function settlePanel(h: HudHost, s: Settlement): UiNode {
  const head = s.outcome === 'busted' ? t('门被撞开了') : s.outcome === 'timeout' ? t('换班了，走人') : s.kind === 'commission' ? t('交活') : t('收工');
  const kids: UiNode[] = [T(head, 24, s.outcome === 'busted' ? C.red : C.brass, 800), T(s.title, 14, C.inkSoft)];
  for (const l of s.lines) kids.push(row({ layout: { justify: 'between', gap: 16 } }, [T(l.label, 14, l.tone === 'note' ? C.inkSoft : C.ink, 400, { layout: { shrink: 1 } }), ...(l.tone === 'note' ? [] : [T(money(l.amount), 14.5, l.amount >= 0 ? C.green : C.red, 700, { wrap: false })])]));
  kids.push(box({ layout: { height: 1.5 }, look: { fill: C.edge } }));
  kids.push(row({ layout: { justify: 'between' } }, [T(t('这一单'), 16, C.ink, 700), T(money(s.total), 22, s.total >= 0 ? C.brass : C.red, 800, { id: 'settle-total' })]));
  if (s.rent > 0) kids.push(kv(t('房租到期'), money(-s.rent), C.red));
  if (s.audit > 0) kids.push(kv(t('风声太紧，被查了一次'), money(-s.audit), C.red));
  if (s.rep !== 0) kids.push(kv(t('口碑'), `${s.rep > 0 ? '+' : ''}${Math.round(s.rep)}`, s.rep > 0 ? C.green : C.red));
  for (const p of s.pieces) kids.push(T(t('上墙：{icon} {name}（{value}）', { icon: MAT_ICON[p.mat], name: t(p.name), value: money(p.value) }), 14, C.violet, 700));
  if (s.actUnlocked === 2) kids.push(T(t('手艺传开了。拍卖行和夜里的活找上门来——第二幕。'), 15, C.cyan, 700));
  if (s.actUnlocked === 3) kids.push(T(t('一只没有标记的装甲箱被放在了门口。你已经回不了头了——第三幕。'), 15, C.red, 700));
  if (s.outcome === 'busted') kids.push(T(t('工具、存下的钱、墙上的东西都还在。丢的只是这一箱。'), 13, C.inkSoft));
  kids.push(row({ layout: { justify: 'end' } }, [button('btn-home', t('回接单板'), () => h.act('home'), { kind: 'primary', sub: t('回车'), w: 170 })]));
  return shade('settle', panel({ id: 'settle', layout: { width: 560, gap: 9, padding: 22 } }, kids));
}

function shopPanel(h: HudHost): UiNode {
  const m = h.meta;
  const rows: UiNode[] = UPGRADES.map((u) => {
    const lv = m.up[u.id];
    const price = nextPrice(m, u.id);
    const locked = m.act < u.act;
    const max = price === null;
    return row({ key: `up-${u.id}`, layout: { gap: 12, align: 'center', padding: [8, 10] }, look: { fill: C.panelLight, radius: 9, border: { width: 1, color: lv > 0 ? C.brassDark : C.edge } } }, [
      col({ layout: { grow: 1, shrink: 1, gap: 2 } }, [row({ layout: { gap: 8, align: 'center' } }, [T(t(u.name), 15.5, lv > 0 ? C.brass : C.ink, 700), ...(u.price.length > 1 ? [T(t('{lv} / {max} 级', { lv, max: u.price.length }), 12, C.inkSoft)] : lv > 0 ? [tag(t('已有'), C.green, 11)] : [])]), T(t(u.desc), 12.5, C.inkSoft)]),
      button(`buy-${u.id}`, max ? t('到顶了') : locked ? t('第 {act} 幕', { act: u.act }) : money(price), () => h.act('buy', u.id), { kind: 'primary', disabled: max || locked || m.cash < (price ?? 0) || m.arrears > 0, w: 120, h: 42, size: 14.5 }),
    ]);
  });
  return shade('shop', panel({ id: 'shop', layout: { width: 820, maxHeight: 820, gap: 8, padding: 20 } }, [
    row({ layout: { justify: 'between', align: 'center' } }, [T(t('工坊'), 22, C.brass, 800), T(m.arrears > 0 ? t('存款 {cash}　先把欠的房租还上才能买', { cash: money(m.cash) }) : t('存款 {cash}', { cash: money(m.cash) }), 14, m.arrears > 0 ? C.red : C.ink, 700)]),
    scroll({ id: 'shop-list', layout: { height: 640 } }, [col({ layout: { gap: 7 } }, rows)]),
    row({ layout: { justify: 'end' } }, [button('btn-close', t('回去'), () => h.act('modal', ''), { sub: 'Esc', w: 110 })]),
  ]));
}

function wallPanel(h: HudHost): UiNode {
  const m = h.meta;
  const cells: UiNode[] = [];
  for (let i = 0; i < wallSlots(m); i++) {
    const p = m.wall[i];
    cells.push(
      col({ key: `w-${i}`, layout: { width: 176, height: 96, padding: 8, gap: 3, justify: 'center', align: 'center' }, look: { fill: p !== undefined ? C.panelLight : [0, 0, 0, 0.35], radius: 9, border: { width: 1.5, color: p === undefined ? C.edge : p.secret ? C.violet : C.brassDark } } }, p === undefined ? [T(t('空展位'), 12, C.inkDim)] : [T(MAT_ICON[p.mat], 24), T(t(p.name), 12.5, p.secret ? C.violet : C.brass, 700, { align: 'center', maxLines: 2 }), T(money(p.value), 12, C.inkSoft)]),
    );
  }
  const rowsOut: UiNode[] = [];
  for (let i = 0; i < cells.length; i += 4) rowsOut.push(row({ key: `wr-${i}`, layout: { gap: 8 } }, cells.slice(i, i + 4)));
  return shade('wall', panel({ id: 'wall', layout: { width: 780, gap: 10, padding: 20 } }, [
    row({ layout: { justify: 'between', align: 'center' } }, [T(t('暗墙'), 22, C.brass, 800), T(t('藏品 {used} / {slots}　金砖 {bars} 块　累计赚到 {earned}', { used: m.wall.length, slots: wallSlots(m), bars: bullionBars(m), earned: money(m.earned) }), 13.5, C.inkSoft)]),
    T(t('稀世货和私藏带出来就自动上墙，同时照样卖钱——不用在"留着看"和"换钱"之间选。台子左后方那垛金砖，按你累计赚到的钱长。'), 12.5, C.inkDim),
    scroll({ id: 'wall-list', layout: { height: 520 } }, [col({ layout: { gap: 8 } }, rowsOut)]),
    row({ layout: { justify: 'end' } }, [button('btn-close', t('回去'), () => h.act('modal', ''), { sub: 'Esc', w: 110 })]),
  ]));
}

function helpPanel(h: HudHost): UiNode {
  const line = (a: string, b: string): UiNode => row({ layout: { gap: 12 } }, [T(a, 14, C.brass, 700, { layout: { width: 96, shrink: 0 } }), T(b, 13.5, C.ink, 400, { layout: { grow: 1, shrink: 1 } })]);
  return shade('help', panel({ id: 'help', layout: { width: 800, gap: 8, padding: 22 } }, [
    T(t('怎么读一只封着的箱子'), 22, C.brass, 800),
    T(t('箱里的每件东西都按自己的重量和脾气在动。你听到的、箱子抖的、仪表上画的，是同一件事的三个样子——戴不戴耳机都读得出来。'), 13.5, C.inkSoft),
    line(t('金币'), t('一袋碎东西：摇起来哗啦一片，倾斜时一串又高又脆的碎响，波形是密密的一排短针。')),
    line(t('纸钞'), t('倾斜时一点声音没有（它不滑）；摇起来只有闷闷的几下。掂着有分量、听着没动静的，多半是它——或者是垫得严实的别的东西。')),
    line(t('玻璃'), t('敲箱壁，里面"叮"地应一声，余音很长，波形拖着长尾巴。怕震：别猛摇，别上电钻。')),
    line(t('金砖'), t('倾斜时迟半拍才"咚"地一声，箱子被压得更歪，重心条偏过去不回来。很重，但每公斤不值多少。')),
    line(t('液体'), t('一阵慢起慢落的晃荡，重心来回荡。也可能不是货——染料弹和水银开关晃起来也是这个动静。')),
    line(t('敲箱底'), t('敲击后面拖着一条低而长的尾巴 = 下面是空的，有暗格。上面压得越重、下面装得越满，这条尾巴越弱；实心底偶尔也会有点杂音。拿完这一层再敲一次，最清楚。')),
    line(t('掂分量'), t('总重减去箱壳，就是里面东西的重量。开一层拿一层之后再掂：还剩多少分量，下面就还有多少东西。')),
    T(t('读数是证据，不是答案。垫了绒布的东西几乎不响；厚壳把声音闷掉一半；每层底板再闷一道。'), 13, C.inkDim),
    row({ layout: { justify: 'end' } }, [button('btn-close', t('明白了'), () => h.act('modal', ''), { kind: 'primary', sub: 'Esc', w: 130 })]),
  ]));
}

export function buildHud(h: HudHost): UiNode {
  const kids: UiNode[] = [];
  if (h.screen === 'board') kids.push(...board(h));
  else if (h.job !== null) kids.push(...bench(h, h.job));
  if (h.toast !== null) kids.push(col({ key: 'toast', layout: { inset: { left: 330, right: 360, top: h.screen === 'board' ? 410 : h.auction !== null && h.auction.result === null ? 262 : 196 }, align: 'center' } }, [box({ id: 'toast', layout: { padding: [8, 18] }, look: { fill: [0, 0, 0, 0.72], radius: 10, border: { width: 1.5, color: h.toast.color } }, transition: { opacity: 0.15 } }, [T(h.toast.text, 16, h.toast.color, 700, { align: 'center' })])]));
  if (h.screen === 'settle' && h.settlement !== null) kids.push(settlePanel(h, h.settlement));
  if (h.modal === 'shop') kids.push(shopPanel(h));
  else if (h.modal === 'wall') kids.push(wallPanel(h));
  else if (h.modal === 'help') kids.push(helpPanel(h));
  return box({ layout: { width: '100%', height: '100%' } }, kids);
}
