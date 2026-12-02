// 画面基调：深夜，一盏台灯，一只箱子。暖的灯、冷的暗处；值钱的东西是画面里最亮的。
// 所有"什么东西是什么颜色"的决定都在这一个文件里：界面的配色（线性 rgba）、物件的颜色、字体。
import { hexToLinear } from '@dream/engine';
import type { Vec3 } from '@dream/format';
import { hex } from '@dream/ui';
import type { Font, Rgba } from '@dream/ui';
import type { JobKind, Mat, Shell } from '@vault/kernel';

export const FONT_FAMILY = '"Microsoft YaHei UI", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

export function font(size: number, weight = 400): Font {
  return { family: FONT_FAMILY, size, weight };
}

export const C = {
  panel: hex('#14100C', 0.9),
  panelSolid: hex('#17120D'),
  panelLight: hex('#211A12', 0.95),
  edge: hex('#4A3A26'),
  edgeBright: hex('#8A6B3C'),
  ink: hex('#F1E7D2'),
  inkSoft: hex('#B8A88A'),
  inkDim: hex('#7C6E58'),
  brass: hex('#E3B55A'),
  brassDark: hex('#7A5A1E'),
  brassInk: hex('#2A1C05'),
  red: hex('#F0584A'),
  redDark: hex('#6A1A14'),
  green: hex('#6FD08C'),
  greenDark: hex('#17492B'),
  cyan: hex('#6FD3E0'),
  orange: hex('#F29A45'),
  violet: hex('#B58BF0'),
  trace: hex('#E8D9B0'),
  button: hex('#2A2116'),
  buttonHover: hex('#3A2E1E'),
  buttonPress: hex('#1C160E'),
  disabled: hex('#1A1510', 0.9),
  disabledInk: hex('#5A4F40'),
  shade: hex('#050403', 0.74),
  clear: [0, 0, 0, 0],
} satisfies Record<string, Rgba>;

/** 材质在界面上的颜色（只在已经看见实物之后用：桌上的清单、暗墙、频谱仪——频谱仪是花钱买的"答案"） */
export const MAT_UI: Readonly<Record<Mat, Rgba>> = {
  coin: hex('#F2C94C'),
  cash: hex('#7CCB8B'),
  glass: hex('#8FE3F2'),
  bullion: hex('#F29A45'),
  liquid: hex('#C59BF5'),
};
export const MAT_ICON: Readonly<Record<Mat, string>> = { coin: '🪙', cash: '💵', glass: '💎', bullion: '🧱', liquid: '🧪' };

export const KIND_UI: Readonly<Record<JobKind, Rgba>> = { commission: hex('#E8D9B0'), auction: hex('#F2C94C'), site: hex('#6FD3E0'), black: hex('#F0584A') };

/** 3D 里的颜色（线性） */
export const COL = {
  benchWood: hexToLinear('#5A3A22'),
  mat: hexToLinear('#1E3A2C'),
  velvet: hexToLinear('#40091A'),
  velvetDeep: hexToLinear('#2C0711'),
  cloth: hexToLinear('#4E0B1C'),
  brass: hexToLinear('#C9A04A'),
  gold: hexToLinear('#F4C542'),
  silver: hexToLinear('#C8CED6'),
  steel: hexToLinear('#5E6873'),
  armored: hexToLinear('#2B3038'),
  paper: hexToLinear('#C9DDB8'),
  band: hexToLinear('#F1E7D2'),
  crystal: hexToLinear('#BFEFFF'),
  amber: hexToLinear('#B8651A'),
  dye: hexToLinear('#7A1FA8'),
  wall: hexToLinear('#17130F'),
  door: hexToLinear('#241C14'),
} satisfies Record<string, Vec3>;

export const SHELL_COL: Readonly<Record<Shell, Vec3>> = { wood: hexToLinear('#5E2A1B'), steel: hexToLinear('#56606B'), armored: hexToLinear('#3A4049') };

export function money(v: number): string {
  const n = Math.round(v);
  return `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
