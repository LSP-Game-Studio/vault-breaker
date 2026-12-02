// 声音分不分得清（验收 F）。没有人能替我们听，所以量：
//   造很多只"只装一种材质"的箱子（重量、件数、松紧、箱壳都随机），各做一次探查，把游戏真正会放的那段声音
//   在无头 Chrome 里离线渲染出来（OfflineAudioContext，走的就是游戏里那套合成），抽四个粗特征——
//   频谱重心、从峰值掉 20 分贝要多久、每秒几个起音、300 赫兹以下的能量占比——
//   然后用最朴素的分类器（最近质心，一半样本定质心、另一半检验）看五种材质互相认错多少。
//   另外量"敲箱底"：有暗格和没暗格的两类，靠这四个特征能分开多少。
// 认得越准，说明合成出来的声音之间差得越开；人耳比这四个数聪明得多，这是下限。
// 用法：node apps/web/qa/audio.mjs [每类多少个]
import { start } from './lib.mjs';

const N = Number(process.argv[2] ?? 60);
const q = await start({ width: 800, height: 450 });
const SHELLS = ['wood', 'steel', 'armored'];
const NAME = { coin: '金币', cash: '纸钞', glass: '玻璃', bullion: '金砖', liquid: '液体', hollow: '有暗格', solid: '实心' };

function vec(f) {
  return [Math.log(Math.max(30, f.centroid)), Math.log(Math.max(0.005, f.decay)), Math.log(1 + f.onsets), f.low];
}

function classify(samples) {
  // samples: { 类别: 特征向量[] }。标准化 → 前一半定质心 → 后一半检验
  const classes = Object.keys(samples);
  const all = classes.flatMap((c) => samples[c]);
  const dim = all[0].length;
  const mean = Array.from({ length: dim }, (_, d) => all.reduce((s, v) => s + v[d], 0) / all.length);
  const sd = Array.from({ length: dim }, (_, d) => Math.sqrt(all.reduce((s, v) => s + (v[d] - mean[d]) ** 2, 0) / all.length) || 1);
  const z = (v) => v.map((x, d) => (x - mean[d]) / sd[d]);
  const cent = {};
  for (const c of classes) {
    const tr = samples[c].slice(0, Math.floor(samples[c].length / 2)).map(z);
    cent[c] = Array.from({ length: dim }, (_, d) => tr.reduce((s, v) => s + v[d], 0) / tr.length);
  }
  const conf = {};
  let right = 0;
  let total = 0;
  for (const c of classes) {
    conf[c] = Object.fromEntries(classes.map((k) => [k, 0]));
    for (const v of samples[c].slice(Math.floor(samples[c].length / 2)).map(z)) {
      let best = classes[0];
      let bd = Infinity;
      for (const k of classes) {
        const d = cent[k].reduce((s, x, i) => s + (x - v[i]) ** 2, 0);
        if (d < bd) {
          bd = d;
          best = k;
        }
      }
      conf[c][best]++;
      total++;
      if (best === c) right++;
    }
  }
  return { conf, accuracy: right / total, classes };
}

function print(title, res, raw) {
  console.log(`\n${title}　认对 ${(res.accuracy * 100).toFixed(1)}%`);
  console.log('真实 ＼ 认成   ' + res.classes.map((c) => NAME[c].padStart(5)).join(''));
  for (const c of res.classes) {
    const row = res.conf[c];
    const n = Object.values(row).reduce((a, b) => a + b, 0);
    console.log(`${NAME[c].padEnd(6)}      ` + res.classes.map((k) => `${Math.round((row[k] / n) * 100)}%`.padStart(6)).join(''));
  }
  console.log('各类的平均读数（重心 Hz / 衰减 ms / 起音 每秒 / 低频占比 / 峰值）：');
  for (const c of res.classes) {
    const m = (k) => raw[c].reduce((s, f) => s + f[k], 0) / raw[c].length;
    console.log(`  ${NAME[c].padEnd(5)} ${m('centroid').toFixed(0).padStart(6)}  ${(m('decay') * 1000).toFixed(0).padStart(5)}  ${m('onsets').toFixed(1).padStart(5)}  ${m('low').toFixed(2)}  ${m('peak').toFixed(2)}`);
  }
}

let exit = 0;
try {
  await q.open('fresh=1&mute=1');
  for (const action of ['shake', 'tiltR']) {
    const mats = action === 'tiltR' ? ['coin', 'glass', 'bullion', 'liquid'] : ['coin', 'cash', 'glass', 'bullion', 'liquid'];
    const raw = {};
    const samples = {};
    let silent = 0;
    for (const mat of mats) {
      raw[mat] = [];
      for (let i = 0; i < N; i++) {
        const f = await q.page.evaluate((m, a, s, seed) => window.__audio.render(m, a, s, seed), mat, action, SHELLS[i % 3], 1000 + i * 7 + mats.indexOf(mat) * 131);
        if (f.events === 0 || f.peak < 1e-4) {
          silent++;
          continue;
        }
        raw[mat].push(f);
      }
      samples[mat] = raw[mat].map(vec);
    }
    const res = classify(samples);
    print(`【${action === 'shake' ? '摇一摇' : '倾斜'}】每类 ${N} 只（没出声的 ${silent} 只不算；纸钞倾斜时本来就不响，不在这张表里）`, res, raw);
    if (res.accuracy < 0.85) exit = 1;
  }
  {
    const raw = { hollow: [], solid: [] };
    for (let i = 0; i < N * 2; i++) {
      for (const [k, layers] of [['hollow', 2], ['solid', 1]]) raw[k].push(await q.page.evaluate((s, seed, l) => window.__audio.knock(s, seed, l), SHELLS[i % 3], 5000 + i * 13, layers));
    }
    const res = classify({ hollow: raw.hollow.map(vec), solid: raw.solid.map(vec) });
    print(`【敲箱底】各 ${N * 2} 只（内核本来就让一部分分不清：上面压着重物、厚壳、杂音）`, res, raw);
  }
  console.log(q.problems.length > 0 ? `\n问题：\n${q.problems.join('\n')}` : '\n量完了。');
} catch (e) {
  console.error(e);
  exit = 1;
} finally {
  await q.close();
  process.exit(exit);
}
