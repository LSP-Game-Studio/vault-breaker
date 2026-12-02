// @vault/game：把规则内核接到画面、界面、声音、输入上。
export { Game, memoryKv } from './game';
export type { GameApi, GameOptions, KeyValue } from './game';
export { NullSound, SynthSound, featuresOf, playEvent, renderTraceFeatures, scheduleTrace } from './audio';
export type { Features, SampleManifest, Sound } from './audio';
