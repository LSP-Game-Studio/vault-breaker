// 出声音：照 audio-spec.mjs 每个名字出几个种子的候选 → 在无头 Chrome 里解码、量读数 → 按规矩自动挑 → 入库、写清单。
// 没有人听过：挑的依据全是读数，每一条挑了谁、为什么，写在 assets/audio/meta.json 里。
//   node tools/assets/make-audio.mjs gen [名字,名字|all]    出候选到 .cache/audio-candidates/<名字>/s<种子>.ogg
//   node tools/assets/make-audio.mjs pick [名字,名字|all]   量、挑、拷进 assets/audio/、重写 manifest.json 和 meta.json
//   node tools/assets/make-audio.mjs all                    两步一起
// 环境变量：COMFYUI_URL（缺省 http://127.0.0.1:8188）、CHROME_PATH（找不到浏览器时）。
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { SPEC } from './audio-spec.mjs';
import { textToAudio } from './comfy.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = join(root, '.cache', 'audio-candidates');
const outDir = join(root, 'assets', 'audio');

function names(arg) {
  if (!arg || arg === 'all') return Object.keys(SPEC);
  return arg.split(',').filter((n) => SPEC[n] !== undefined);
}

async function gen(list) {
  for (const name of list) {
    const s = SPEC[name];
    const dir = join(cache, name);
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < s.seeds; i++) {
      const seed = 101 + i;
      const file = join(dir, `s${seed}.ogg`);
      if (existsSync(file)) continue;
      const t0 = Date.now();
      writeFileSync(file, await textToAudio({ prompt: s.prompt, seconds: s.seconds, seed, prefix: `vault/${name}` }));
      console.log(`${name} s${seed}  ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
  }
}

function findBrowser() {
  const c = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean).find((p) => existsSync(p));
  if (!c) throw new Error('找不到 Chrome 或 Edge，请设置环境变量 CHROME_PATH');
  return c;
}

/** 在页面里跑：解码一段音频，量读数 */
async function measureInPage(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ac = new OfflineAudioContext(1, 48000, 48000);
  const buf = await ac.decodeAudioData(bytes.buffer);
  const sr = buf.sampleRate;
  const n = buf.length;
  const x = new Float32Array(n);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) x[i] += d[i] / buf.numberOfChannels;
  }
  let peak = 0;
  let pkAt = 0;
  let sq = 0;
  let clip = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.abs(x[i]);
    if (a > peak) {
      peak = a;
      pkAt = i;
    }
    sq += x[i] * x[i];
    if (a > 0.999) clip++;
  }
  // 10 毫秒一格的包络
  const hop = Math.floor(sr * 0.01);
  const env = [];
  for (let i = 0; i + hop <= n; i += hop) {
    let s = 0;
    for (let j = 0; j < hop; j++) s += x[i + j] * x[i + j];
    env.push(Math.sqrt(s / hop));
  }
  const top = Math.max(1e-9, ...env);
  const first = env.findIndex((v) => v > top * 0.06);
  const topAt = env.indexOf(top);
  let tail = topAt;
  while (tail < env.length - 1 && env[tail] > top * 0.01) tail++;
  const sorted = [...env].sort((a, b) => a - b);
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const sd = Math.sqrt(env.reduce((a, b) => a + (b - mean) ** 2, 0) / env.length);
  // 频带能量（朴素的离散傅里叶太慢，取 2^15 个点的一段做 FFT）
  const N = 32768;
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const from = Math.max(0, Math.min(n - N, first * hop));
  for (let i = 0; i < N && from + i < n; i++) re[i] = x[from + i];
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < N; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k];
        const ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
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
  const bands = [0, 0, 0, 0, 0];
  let num = 0;
  let den = 0;
  for (let k = 1; k < N / 2; k++) {
    const p = re[k] * re[k] + im[k] * im[k];
    const f = (k * sr) / N;
    bands[f < 120 ? 0 : f < 500 ? 1 : f < 2000 ? 2 : f < 6000 ? 3 : 4] += p;
    num += f * p;
    den += p;
  }
  const total = bands.reduce((a, b) => a + b, 0) || 1;
  return {
    seconds: n / sr,
    peak,
    rmsDb: 20 * Math.log10(Math.sqrt(sq / n) + 1e-9),
    clip,
    leadMs: Math.max(0, first) * 10,
    attackMs: Math.max(0, topAt - Math.max(0, first)) * 10,
    tailMs: (tail - topAt) * 10,
    floorDb: 20 * Math.log10((sorted[Math.floor(sorted.length * 0.1)] + 1e-9) / top),
    steadiness: sd / (mean || 1),
    centroid: den > 0 ? num / den : 0,
    bands: bands.map((b) => Math.round((b / total) * 100)),
  };
}

function score(kind, m, spec = {}) {
  // 雨声得是宽带的：重心太低的是一团低频的轰轰声，不是雨
  if (spec.minCentroid !== undefined && m.centroid < spec.minCentroid) return Infinity;
  // 分数越小越好。先筛掉不能用的
  if (m.peak < 0.02 || m.clip > 0) return Infinity;
  if (kind === 'hit') return m.attackMs + m.leadMs * 0.05 + Math.max(0, m.tailMs - 700) * 0.05;
  // 垫底的声音起伏超过六成就不要（宁可用合成的）
  if (kind === 'bed') return m.steadiness > 0.6 ? Infinity : m.steadiness * 100 + Math.max(0, -m.floorDb - 30);
  return (m.rmsDb < -40 ? 100 : 0) + m.leadMs * 0.05 + Math.max(0, m.attackMs - 400) * 0.02;
}

function why(kind, m) {
  if (kind === 'hit') return `起音 ${m.attackMs} 毫秒（从出声到峰值），峰值后 ${m.tailMs} 毫秒掉到 −40 dB；前面空 ${m.leadMs} 毫秒（游戏里跳过）`;
  if (kind === 'bed') return `包络起伏 ${(m.steadiness * 100).toFixed(0)}%（越小越平稳），最安静的一成比峰值低 ${(-m.floorDb).toFixed(0)} dB`;
  return `均方根 ${m.rmsDb.toFixed(1)} dB，前面空 ${m.leadMs} 毫秒，${m.attackMs} 毫秒到峰值`;
}

async function pick(list) {
  mkdirSync(outDir, { recursive: true });
  const metaFile = join(outDir, 'meta.json');
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : { doc: '每个名字：提示词、试过的种子和读数、挑了哪个、为什么。没有人听过，全凭读数。', sounds: {} };
  const browser = await puppeteer.launch({ executablePath: findBrowser(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  await page.goto('about:blank');
  try {
    for (const k of Object.keys(meta.sounds)) if (SPEC[k] === undefined) delete meta.sounds[k];
    for (const name of list) {
      const s = SPEC[name];
      const dir = join(cache, name);
      if (!existsSync(dir)) {
        console.log(`${name}：还没有候选（先 gen）`);
        continue;
      }
      const cands = [];
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.ogg')).sort()) {
        const m = await page.evaluate(measureInPage, readFileSync(join(dir, f)).toString('base64'));
        cands.push({ id: f.replace('.ogg', ''), file: join(dir, f), m, score: score(s.kind, m, s) });
      }
      cands.sort((a, b) => a.score - b.score);
      const chosen = cands.filter((c) => Number.isFinite(c.score)).slice(0, s.variants);
      console.log(`\n${name}（${s.kind}）`);
      for (const c of cands) {
        const m = c.m;
        console.log(`  ${chosen.includes(c) ? '✓' : ' '} ${c.id}  ${m.seconds.toFixed(2)}s  峰 ${m.peak.toFixed(2)}  rms ${m.rmsDb.toFixed(1)}dB  空 ${m.leadMs}ms  起 ${m.attackMs}ms  尾 ${m.tailMs}ms  底 ${m.floorDb.toFixed(0)}dB  稳 ${(m.steadiness * 100).toFixed(0)}%  重心 ${m.centroid.toFixed(0)}Hz  带 ${m.bands.join('/')}`);
      }
      const files = [];
      chosen.forEach((c, i) => {
        const out = `${name}${s.variants > 1 ? `_${i + 1}` : ''}.ogg`;
        writeFileSync(join(outDir, out), readFileSync(c.file));
        files.push(out);
      });
      meta.sounds[name] = {
        kind: s.kind,
        prompt: s.prompt,
        seconds: s.seconds,
        model: 'stable_audio_3_medium（8 步 lcm，cfg 1），存成 Opus 128k',
        picked: chosen.map((c, i) => ({ file: files[i], seed: Number(c.id.slice(1)), why: why(s.kind, c.m), readings: c.m })),
        rejected: cands.filter((c) => !chosen.includes(c)).map((c) => ({ seed: Number(c.id.slice(1)), score: Number.isFinite(c.score) ? Number(c.score.toFixed(1)) : '不能用（没声音或削波）', attackMs: c.m.attackMs, steadiness: Number(c.m.steadiness.toFixed(2)) })),
      };
    }
  } finally {
    await browser.close();
  }
  writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
  // 游戏读的那份：名字 → 文件
  const manifest = {};
  for (const [name, v] of Object.entries(meta.sounds)) if (SPEC[name] !== undefined && v.picked.length > 0) manifest[name] = v.picked.map((p) => p.file);
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`\n写了 ${Object.keys(manifest).length} 个名字到 assets/audio/manifest.json`);
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'gen') await gen(names(arg));
else if (cmd === 'pick') await pick(names(arg));
else if (cmd === 'all') {
  await gen(names(arg));
  await pick(names(arg));
} else console.log('用法：node tools/assets/make-audio.mjs gen|pick|all [名字,名字|all]');
