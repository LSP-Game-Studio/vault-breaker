// 出贴图：台面的木头、箱子底下的皮垫。每张出几个种子的候选到 .cache/image-candidates/，看过之后用 pick 入库（压成 JPG）。
//   node tools/assets/make-images.mjs gen [名字|all]
//   node tools/assets/make-images.mjs pick <名字> <种子> "<为什么挑它>"
// 没有这些图游戏照常跑（场景自己用画布画一张木纹和一张皮垫）。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { textToImage } from './comfy.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const cache = join(root, '.cache', 'image-candidates');
const outDir = join(root, 'assets', 'tex');

export const SPEC = {
  bench: {
    width: 1792,
    height: 800,
    seeds: 3,
    prompt: 'Top-down orthographic photograph of an old dark walnut workbench surface filling the whole frame, long wooden planks running left to right, worn varnish, fine scratches, a few old stains and tool marks, rich warm brown, even flat diffuse lighting with no shadows and no highlights, nothing on the table, no objects, no text, seamless texture, highly detailed',
  },
  pad: {
    width: 1344,
    height: 928,
    seeds: 3,
    prompt: 'Top-down orthographic photograph of a dark green leather desk blotter pad filling the whole frame edge to edge, fine leather grain, slightly worn, a row of neat tan stitching running parallel close to all four edges, even flat diffuse lighting with no shadows, nothing on it, no objects, no text, highly detailed texture',
  },
};

const [cmd, a, b, c] = process.argv.slice(2);
if (cmd === 'gen') {
  for (const name of !a || a === 'all' ? Object.keys(SPEC) : a.split(',')) {
    const s = SPEC[name];
    mkdirSync(join(cache, name), { recursive: true });
    for (let i = 0; i < s.seeds; i++) {
      const seed = 201 + i;
      const file = join(cache, name, `s${seed}.png`);
      if (existsSync(file)) continue;
      const t0 = Date.now();
      writeFileSync(file, await textToImage({ prompt: s.prompt, width: s.width, height: s.height, seed, prefix: `vault/${name}` }));
      // 另存一张小的，方便看
      await sharp(file).resize({ width: 896 }).jpeg({ quality: 80 }).toFile(join(cache, name, `s${seed}.small.jpg`));
      console.log(`${name} s${seed}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
  }
} else if (cmd === 'pick' && SPEC[a] !== undefined && b) {
  mkdirSync(outDir, { recursive: true });
  const src = join(cache, a, `s${b}.png`);
  await sharp(src).jpeg({ quality: 86 }).toFile(join(outDir, `${a}.jpg`));
  const metaFile = join(outDir, 'meta.json');
  const meta = existsSync(metaFile) ? JSON.parse(readFileSync(metaFile, 'utf8')) : { doc: '每张贴图：提示词、种子、为什么挑它。模型：Qwen Image 2.1（25 步 euler），压成 JPG 86。', images: {} };
  meta.images[a] = { file: `${a}.jpg`, prompt: SPEC[a].prompt, width: SPEC[a].width, height: SPEC[a].height, seed: Number(b), why: c ?? '' };
  writeFileSync(metaFile, JSON.stringify(meta, null, 2) + '\n');
  console.log(`入库 assets/tex/${a}.jpg`);
} else console.log('用法：node tools/assets/make-images.mjs gen [名字|all]  |  pick <名字> <种子> "<为什么>"');
