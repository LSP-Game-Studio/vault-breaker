// 本机 ComfyUI 的驱动：提交一张工作流图、等它跑完、把输出经 HTTP 取回来。
// 不碰 ComfyUI 的磁盘目录（输出走 /view 接口下载），所以不需要知道它装在哪。
//   COMFYUI_URL   ComfyUI 的地址，缺省 http://127.0.0.1:8188
// 这里不带任何内容（提示词在 audio-spec.mjs）。

export const BASE = (process.env.COMFYUI_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 提交一张图，等结果。返回 history 里这一次的 outputs */
export async function run(graph, { timeoutMs = 600000 } = {}) {
  const res = await fetch(`${BASE}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: graph, client_id: 'vault-assets' }) });
  const body = await res.json();
  if (!res.ok || !body.prompt_id) throw new Error(`ComfyUI 不收这张图：${JSON.stringify(body).slice(0, 600)}`);
  const t0 = Date.now();
  for (;;) {
    await sleep(500);
    const h = await (await fetch(`${BASE}/history/${body.prompt_id}`)).json();
    const entry = h[body.prompt_id];
    if (entry !== undefined) {
      if (entry.status?.status_str === 'error') throw new Error(`ComfyUI 跑这张图出错了：${JSON.stringify(entry.status.messages ?? '').slice(0, 800)}`);
      if (entry.status?.completed || Object.keys(entry.outputs ?? {}).length > 0) return entry.outputs;
    }
    if (Date.now() - t0 > timeoutMs) throw new Error('等 ComfyUI 等超时了');
  }
}

/** 把一个输出文件取回来（字节） */
export async function download(file) {
  const q = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder ?? '', type: file.type ?? 'output' });
  const res = await fetch(`${BASE}/view?${q}`);
  if (!res.ok) throw new Error(`取不回 ${file.filename}：${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** 某个节点的输入长什么样（写图之前对一下名字） */
export async function nodeInfo(name) {
  const d = await (await fetch(`${BASE}/object_info/${encodeURIComponent(name)}`)).json();
  return d[name]?.input ?? null;
}

/**
 * 文字 → 声音（Stable Audio 3 Medium，8 步 lcm）。返回 Opus 文件的字节。
 * 提示词直接写成"声源、材质、空间、起落"的一段英文；cfg 缺省 1（这时反向提示词不起作用，要压的东西写进正向）。
 * 存之前压 6 dB：解码出来的波形常常超过 1.0，直接存会削波。
 */
export async function textToAudio({ prompt, negative = '', seconds = 2, seed = 1, cfg = 1, headroom = 6, prefix = 'vault/sfx' }) {
  const g = {
    ckpt: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'stable_audio_3_medium.safetensors' } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 't5gemma_b_b_ul2.safetensors', type: 'stable_audio', device: 'default' } },
    pos: { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['clip', 0] } },
    neg: { class_type: 'CLIPTextEncode', inputs: { text: negative, clip: ['clip', 0] } },
    latent: { class_type: 'EmptyLatentAudio', inputs: { seconds, batch_size: 1 } },
    sample: { class_type: 'KSampler', inputs: { seed, steps: 8, cfg, sampler_name: 'lcm', scheduler: 'simple', denoise: 1, model: ['ckpt', 0], positive: ['pos', 0], negative: ['neg', 0], latent_image: ['latent', 0] } },
    decode: { class_type: 'VAEDecodeAudio', inputs: { samples: ['sample', 0], vae: ['ckpt', 2] } },
    quiet: { class_type: 'AudioAdjustVolume', inputs: { audio: ['decode', 0], volume: -headroom } },
    save: { class_type: 'SaveAudioOpus', inputs: { audio: ['quiet', 0], filename_prefix: prefix, quality: '128k' } },
  };
  const outputs = await run(g);
  const files = Object.values(outputs).flatMap((o) => o.audio ?? []);
  if (files.length === 0) throw new Error(`没有拿到音频输出：${JSON.stringify(outputs).slice(0, 300)}`);
  return download(files[0]);
}

/**
 * 文字 → 图（Qwen Image 2.1，25 步 euler）。返回 PNG 的字节。宽高要是 16 的倍数。
 * 不走"让大模型改写提示词"那一步：提示词原样用。
 */
export async function textToImage({ prompt, negative = '', width = 1024, height = 1024, seed = 1, prefix = 'vault/img' }) {
  const g = {
    unet: { class_type: 'UNETLoader', inputs: { unet_name: 'qwen_image_2.1_int8_convrot.safetensors', weight_dtype: 'default' } },
    cache: { class_type: 'QwenImage21Cache', inputs: { device: 'auto', dtype: 'default', model: ['unet', 0] } },
    clip: { class_type: 'CLIPLoader', inputs: { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image', device: 'default' } },
    vae: { class_type: 'VAELoader', inputs: { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' } },
    text: { class_type: 'TextEncodeQwenImage21', inputs: { prompt, negative_prompt: negative, resolution: 1024, clip: ['clip', 0] } },
    latent: { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    sample: { class_type: 'KSampler', inputs: { seed, steps: 25, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1, model: ['cache', 0], positive: ['text', 0], negative: ['text', 1], latent_image: ['latent', 0] } },
    decode: { class_type: 'VAEDecode', inputs: { samples: ['sample', 0], vae: ['vae', 0] } },
    save: { class_type: 'SaveImage', inputs: { images: ['decode', 0], filename_prefix: prefix } },
  };
  const outputs = await run(g, { timeoutMs: 900000 });
  const files = Object.values(outputs).flatMap((o) => o.images ?? []);
  if (files.length === 0) throw new Error(`没有拿到图片输出：${JSON.stringify(outputs).slice(0, 300)}`);
  return download(files[0]);
}
