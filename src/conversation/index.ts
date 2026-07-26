/**
 * Сворачивание бесед — узкий публичный вход модуля (docs/architecture.md:
 * «фича переросла файл → становится папкой с узким публичным входом»).
 * Наружу торчат ровно четыре функции: проход сворачивания, ретрай выжимки,
 * гард антидребезга для сигнала «смена темы» и рендер транскрипта.
 */

export type { TranscriptMessage } from "./transcript.js";
export { renderTranscript } from "./transcript.js";
export type { WrapDeps, WrapGuardDeps, WrapGuardVerdict, WrapMemory } from "./wrap.js";
export { checkWrapDebounce, retrySummary, wrapConversation } from "./wrap.js";
