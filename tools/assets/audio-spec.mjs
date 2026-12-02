// 提示词表：要生成哪些声音。改提示词、加声音改这里；make-audio.mjs 不带任何内容。
//   kind   hit  一下子的（落锁、放下东西、一步脚步）：起音要快，挑起音最快、不拖泥带水的
//          soft 一小段的（绒布、闪光、收钱）：挑有内容、不削波的
//          bed  垫在底下的环境声：挑最平稳的（没有突然的一下），游戏里做成无缝循环
//   variants 入库几个（游戏里轮着放）；seeds 试几个种子
// 只有"不带信息"的声音用生成的：环境、绒布、落锁、脚步、拾取时垫的一层质感、收钱。
// 读箱的声音（撞击、晃荡、空腔、共鸣、滴答）一律现合成——它们得由内核的事件逐个驱动。
const DRY = 'close microphone, dry small room, no music, no voice';

export const SPEC = {
  amb_rain: { kind: 'bed', seconds: 24, variants: 1, seeds: 8, minCentroid: 600, prompt: 'Constant steady light rain, even continuous rain noise with no changes, heard from indoors, soft and smooth, no thunder, no drips, no voices, no music, no sudden sounds. Length: 24 seconds' },
  amb_site: { kind: 'bed', seconds: 24, variants: 1, seeds: 4, prompt: 'Low continuous room tone of an empty concrete basement at night, faint electrical hum and distant ventilation, very quiet and steady, constant level, no voices, no music, no sudden sounds. Length: 24 seconds' },
  cloth: { kind: 'soft', seconds: 1.5, variants: 2, seeds: 5, prompt: `A thick velvet cloth pulled quickly off a wooden box, one soft fabric whoosh and rustle, ${DRY}. Length: 1.5 seconds` },
  lock_open: { kind: 'hit', seconds: 1.5, variants: 1, seeds: 5, prompt: `A heavy brass safe lock bolt sliding open with one solid mechanical clunk and a short metallic ring, ${DRY}. Length: 1.5 seconds` },
  step: { kind: 'hit', seconds: 1.2, variants: 3, seeds: 7, prompt: 'One single slow footstep of a leather boot on a concrete floor heard through a closed wooden door, muffled, dull, low, single step only, no reverb, no music, no voice. Length: 1 second' },
  pick_coin: { kind: 'hit', seconds: 1.2, variants: 2, seeds: 5, prompt: `A few gold coins dropped onto a velvet lined tray, bright metallic clinking, short, ${DRY}. Length: 1 second` },
  pick_cash: { kind: 'hit', seconds: 1.0, variants: 2, seeds: 5, prompt: `A thick bundle of paper banknotes placed down on a felt table, soft papery thud with a slight rustle, short, ${DRY}. Length: 1 second` },
  pick_glass: { kind: 'hit', seconds: 1.2, variants: 2, seeds: 5, prompt: `A small crystal glass object gently set down on a wooden tray, one delicate bright glass ting with a short shimmer, ${DRY}. Length: 1 second` },
  pick_bullion: { kind: 'hit', seconds: 1.0, variants: 2, seeds: 5, prompt: `A heavy solid metal bar set down on a felt covered table, one deep dense thud, short, ${DRY}. Length: 1 second` },
  pick_liquid: { kind: 'hit', seconds: 1.2, variants: 2, seeds: 5, prompt: `A small glass bottle half full of liquid set down on felt, soft glass clink and a little liquid slosh, short, ${DRY}. Length: 1 second` },
  big_find: { kind: 'soft', seconds: 2.5, variants: 1, seeds: 5, prompt: 'A shimmering sparkle chime swell, glittering small bells rising, warm and rewarding, short, no melody, no voice, no drums. Length: 2.5 seconds' },
  cash: { kind: 'soft', seconds: 2.0, variants: 1, seeds: 5, prompt: `Many coins and banknotes swept into a wooden cash drawer, cascading coin clinks, ${DRY}. Length: 2 seconds` },
};
