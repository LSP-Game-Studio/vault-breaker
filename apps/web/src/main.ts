// 灯下黑箱的游戏入口（index.html）。一张画布，界面全部由显卡画。
// 启动：WebGPU 在不在 → 渲染器 → @vault/game 的 Game（接单板 → 一单活 → 结算 → 接单板……）→ 前几帧画完 → window.__ready。
// 起不来（没有 WebGPU、渲染器报错）时显示 index.html 里那一页 DOM——这是唯一允许的 DOM 回退。
// 另外只有角上的版本角标是 DOM（引擎的 tools/buildinfo，不进游戏界面的布局；?bare=1 时不显示）。
// 存档：localStorage（只存局外）；读不了就放在内存里。声音：WebAudio 现合成，第一次按下之后才出声（?mute=1 静音）；
// assets/audio/ 下有生成的音效时垫在合成的上面（没有也照常跑）。
// 地址参数和调试接口见 packages/game/src/game.ts 开头；调试：window.__game、window.__audio（声音验收用）。
// 画质档：渲染器按设备自己选（桌面 high = 和不用画质档逐像素相同；手机 low：1 采样、不开 AO / 泛光，暗角留着）；?q=low|mid|high 强制，
// 现在是哪一档看 window.__game.state().quality。
import type { BuildInfo } from '@dream/buildinfo';
import { mountBuildBadge } from '@dream/buildinfo/badge';
import { Renderer, WebGpuUnavailableError, createGpuContext } from '@dream/engine';
import { language, missing, pickLanguage, setLanguage, t } from '@dream/i18n';
import { Game, NullSound, SynthSound, memoryKv, renderTraceFeatures } from '@vault/game';
import type { GameApi, KeyValue, SampleManifest } from '@vault/game';
import { MATS, SHELL, createRng, generateBox, probe } from '@vault/kernel';
import type { Mat, ProbeAction, Shell } from '@vault/kernel';
import en from '../../../locales/en.json';

declare global {
  interface Window {
    __ready?: boolean;
    __error?: string;
    __game?: GameApi;
    __i18n?: { language: typeof language; missing: typeof missing };
    /** 声音（调试：loaded 看生成的音效读进来几条，samplesPlayed 看放过几次） */
    __sound?: SynthSound;
    __audio?: { render(mat: Mat, action: ProbeAction, shell: Shell, seed: number): Promise<Record<string, number>>; knock(shell: Shell, seed: number, layers: number): Promise<Record<string, number>>; mats: readonly Mat[] };
  }
}

function initLanguage(): void {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem('lsp-lang');
  } catch {
    // 隐私模式或被禁
  }
  const lang = pickLanguage({ search: location.search, stored, preferred: navigator.languages, supported: ['zh', 'en'], fallback: 'en' });
  if (new URLSearchParams(location.search).has('lang')) {
    try {
      window.localStorage.setItem('lsp-lang', lang);
    } catch {
      // 存不了就算了
    }
  }
  setLanguage(lang, { en });
  window.__i18n = { language, missing };
  document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : 'en';
  document.title = t('灯下黑箱');
}

initLanguage();

/** 构建时注入（vite.config.ts 的 buildInfo 插件）：这一版的版本号 */
declare const __BUILD__: BuildInfo;
// 左下角的版本号（点一下复制完整的版本号）；同时挂到 window.__BUILD__。?bare=1 时不显示。
// 放左下：界面的左栏从上往下排、底栏左右各让出 330 / 360，这一角什么都没有；右下在竖屏时会压到底栏的按钮
mountBuildBadge(__BUILD__, { corner: 'bl', copiedText: t('已复制') });

function fail(title: string, text: string, detail = ''): void {
  const box = document.getElementById('fallback')!;
  document.getElementById('fallback-title')!.textContent = title;
  document.getElementById('fallback-text')!.textContent = text;
  document.getElementById('fallback-detail')!.textContent = detail;
  box.classList.add('on');
  (document.getElementById('view') as HTMLCanvasElement).style.display = 'none';
  window.__error = `${title}：${text}${detail ? `\n${detail}` : ''}`; // i18n-ignore
}

/** localStorage；用不了（隐私模式、被禁）就放在内存里 */
function browserKv(): KeyValue {
  try {
    const k = '__vault_probe';
    window.localStorage.setItem(k, '1');
    window.localStorage.removeItem(k);
    return window.localStorage;
  } catch {
    return memoryKv();
  }
}

/** 生成的音效（assets/audio/manifest.json + 文件）：目录还没有时两张表都是空的，照旧现合成 */
function useGeneratedAudio(sound: SynthSound): void {
  const manifests = import.meta.glob<SampleManifest>('../../../assets/audio/manifest.json', { eager: true, import: 'default' });
  const files = import.meta.glob<string>('../../../assets/audio/**/*.{ogg,mp3,wav,flac}', { eager: true, query: '?url', import: 'default' });
  const manifest = Object.values(manifests)[0];
  if (manifest === undefined) return;
  sound.useSamples(manifest, (file) => files[`../../../assets/audio/${file}`] ?? null);
}

/**
 * 声音验收用：造一只只装一种材质的箱子（重量、松紧、件数随机），做一次探查，把游戏真正会放的那段声音离线渲染出来，返回特征。
 */
function audioProbe(): NonNullable<Window['__audio']> {
  return {
    mats: MATS,
    // 敲箱底：随便一只有 layers 层的箱子
    knock: async (shell, seed, layers) => {
      const r = createRng(seed);
      const box = generateBox(r, { kind: 'auction', act: 2, layers });
      box.shell = shell;
      const trace = probe(box, 'knockBottom', { scope: false, openLayer: -1 }, r);
      const f = await renderTraceFeatures(trace, shell);
      return { ...f, events: trace.events.length };
    },
    render: async (mat, action, shell, seed) => {
      const r = createRng(seed);
      const box = generateBox(r, { kind: 'auction', act: 2, layers: 1 });
      box.shell = shell;
      for (const it of box.layers[0]!.items) {
        const d = { coin: [0.3, 1.2, 3, 5], cash: [0.1, 0.5, 1, 2], glass: [0.15, 0.7, 1, 2], bullion: [1, 6, 1, 1], liquid: [0.3, 1, 1, 1] }[mat] as [number, number, number, number];
        const u = (): number => (r.s = (r.s * 1664525 + 1013904223) >>> 0) / 4294967296;
        it.mat = mat;
        it.mass = d[0] + (d[1] - d[0]) * u();
        it.pieces = d[2] + Math.floor(u() * (d[3] - d[2] + 1));
        it.loose = 0.35 + 0.65 * u();
        it.fragile = false;
      }
      box.layers[0]!.padding = 0;
      const trace = probe(box, action, { scope: false, openLayer: -1 }, r);
      const f = await renderTraceFeatures(trace, shell);
      return { ...f, events: trace.events.length, pass: SHELL[shell].pass };
    },
  };
}

/** 生成的贴图（assets/tex/*.jpg）：目录没有就是空的，场景自己画 */
async function loadTextures(): Promise<Record<string, ImageBitmap>> {
  const files = import.meta.glob<string>('../../../assets/tex/*.{jpg,png,webp}', { eager: true, query: '?url', import: 'default' });
  const out: Record<string, ImageBitmap> = {};
  for (const [path, url] of Object.entries(files)) {
    try {
      out[path.split('/').pop()!.replace(/\.[a-z]+$/, '')] = await createImageBitmap(await (await fetch(url)).blob());
    } catch (e) {
      console.warn('贴图读不了：', path, e);
    }
  }
  return out;
}

async function boot(): Promise<void> {
  const params = new URLSearchParams(location.search);
  const canvas = document.getElementById('view') as HTMLCanvasElement;
  window.__audio = audioProbe();
  let renderer: Renderer;
  try {
    const gpu = await createGpuContext(canvas);
    // 画质档：桌面自动选 high，什么都不动；手机 low、平板 mid（引擎的 quality.ts）。地址参数 ?q=low|mid|high 可以强制某一档
    renderer = await Renderer.create(gpu, {
      autoResize: true,
      quality: 'auto',
      qualityParams: params,
      onError: (m) => {
        console.error(m);
        if (window.__ready !== true) fail(t('画面起不来'), t('渲染器报错了。'), m);
      },
    });
  } catch (e) {
    if (e instanceof WebGpuUnavailableError) fail(t('这个浏览器不支持 WebGPU'), t('请用新版的 Chrome / Edge（桌面版 113 以上）打开。'), e.message);
    else fail(t('画面起不来'), t('渲染器没能启动。'), String((e as Error)?.stack ?? e));
    return;
  }
  let sound: SynthSound | NullSound;
  if (params.get('mute') === '1') sound = new NullSound();
  else {
    sound = new SynthSound();
    useGeneratedAudio(sound);
    window.__sound = sound;
  }
  const game = await Game.create({ renderer, canvas, kv: params.get('fresh') === '1' ? memoryKv() : browserKv(), sound, params, textures: await loadTextures() });
  window.__game = game.api();
  const loop = (now: number): void => {
    game.frame(now);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  await game.ready;
  window.__ready = true;
}

boot().catch((e) => fail(t('启动失败'), t('出了点意外。'), String((e as Error)?.stack ?? e)));
