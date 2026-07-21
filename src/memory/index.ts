import { logger } from "../logger.js";

const log = logger.child({ module: "memory" });

/**
 * Точка реиндекса записанных файлов vault — порт bot/memory/index.py.
 * Заглушка до этапа 4 (design stage-2-vault, §8): тело заменится реальным
 * индексом, сигнатура — нет. Вызывается оркестратором после commit.
 */
export function reindex(paths: string[]): void {
	log.debug({ paths }, "reindex (no-op until stage 4)");
}
