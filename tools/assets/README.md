# tools/assets：生成的素材

用本机的 ComfyUI 出素材。**游戏没有这些素材也照常跑**（声音全部现合成、画面全部程序化）；有了就垫在上面。

> **没有人听过、也没有人逐张挑过。** 挑的依据全是读数（声音）和我自己看图（图片）；每一条挑了谁、为什么写在各目录的 `meta.json` 里。

不带任何个人路径：ComfyUI 的地址走环境变量 `COMFYUI_URL`（缺省 `http://127.0.0.1:8188`），输出经它的 HTTP 接口取回来，不需要知道它装在哪。

## 声音

| | |
|---|---|
| `audio-spec.mjs` | 提示词表：每个名字的提示词、时长、种类、试几个种子、入库几个。**改提示词、加声音改这里** |
| `comfy.mjs` | ComfyUI 的驱动：提交工作流图、等结果、下载输出。`textToAudio` 用 Stable Audio 3 Medium（8 步 lcm） |
| `make-audio.mjs` | 出候选 → 在无头 Chrome 里解码量读数 → 自动挑 → 拷进 `assets/audio/`、写清单 |
| `assets/audio/manifest.json` | 游戏读的那份：名字 → 文件（轮着放） |
| `assets/audio/meta.json` | 每个名字的提示词、种子、读数、挑了哪个、为什么、没挑的那些的读数 |
| `.cache/audio-candidates/` | 候选（不入库） |

```sh
node tools/assets/make-audio.mjs gen all          # 每个名字出几个种子（101 起），已有的不重出
node tools/assets/make-audio.mjs pick all         # 量、挑、入库、重写 manifest.json 和 meta.json
node tools/assets/make-audio.mjs all step,cloth   # 两步一起，只做这几个
node apps/web/qa/samples.mjs                      # 开着声音跑一单，看游戏读进来几条、放过几次
```

**只有"不带信息"的声音用生成的**：环境声（雨、空屋子的低鸣）、掀绒布、落锁、隔着门的脚步、拾取时垫的一层质感、收钱、稀世货的那一下闪光。
**读箱的声音（撞击、晃荡、空腔、共鸣、滴答）一律现合成**——它们是信息，得由规则内核的撞击事件逐个驱动，而且量得出分不分得清（`pnpm qa:audio`）。

怎么挑（听不到，就看这些）：

- `hit`（一下子的）：从出声到峰值最快的；尾巴太长的扣分。
- `soft`（一小段的）：有内容（均方根不太低）、不削波、开头的空白短。
- `bed`（垫底的环境声）：包络起伏最小的；起伏超过六成的不要（宁可用合成的）；雨声另外要求频谱重心在 600 Hz 以上（重心太低的是一团低频的轰轰声，不是雨）。

游戏读进来之后自己做的事（`packages/game/src/audio.ts`）：把每条的峰值拉平到同一个响度、跳过开头的空白；环境声把开头两秒等功率叠到结尾上做成无缝循环。
所以入库的文件就是 ComfyUI 的原始输出（Opus 128k），没有另外的后处理。

## 贴图

| | |
|---|---|
| `make-images.mjs` | 提示词（在文件开头）、出候选、入库（压成 JPG）。`comfy.mjs` 的 `textToImage` 用 Qwen Image 2.1（25 步 euler） |
| `assets/tex/bench.jpg` | 台面的木头（1792×800，俯拍的旧胡桃木板） |
| `assets/tex/pad.jpg` | 箱子底下的皮垫（1344×928，墨绿皮面、一圈缝线） |
| `assets/tex/meta.json` | 每张的提示词、种子、为什么挑它 |

```sh
node tools/assets/make-images.mjs gen all                    # 每张出 3 个种子到 .cache/image-candidates/
node tools/assets/make-images.mjs pick bench 201 "为什么"    # 看过之后入库
```

图是我自己逐张看过挑的（`.cache/image-candidates/<名字>/s<种子>.small.jpg`）。没有这两张图时，场景用画布现画一张木纹和一张皮垫。

所有二进制文件走 Git LFS（`.gitattributes`）。
