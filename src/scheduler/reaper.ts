/**
 * Idle-reaper: фоновый проход сворачивания затихших и недосвёрнутых бесед.
 * Кандидаты: беседы не свёрнутые, с сообщениями, молчащие дольше idle_seconds
 * либо уже закрытые. Плюс беседы со статусом pending (ретрай выжимки).
 *
 * Падение обработки одной беседы логируется и не прерывает проход.
 * Сворачивание молчаливое — в Telegram ничего не отправляется.
 *
 * Зависимости передаются замыканием из composition root (design §8),
 * без персистентного jobstore нет модульной переменной.
 */

import type { Settings } from "../config.js";
import { retrySummary, wrapConversation } from "../conversation/index.js";
import type { WrapMemory } from "../conversation/wrap.js";
import type { LLMProvider } from "../llm/types.js";
import { logger } from "../logger.js";
import type { VaultSync } from "../orchestrator.js";
import type { SettingsReader } from "../settings-store.js";

const log = logger.child({ module: "scheduler/reaper" });

/**
 * Узкий срез памяти для реапера: расширяет WrapMemory методами поиска кандидатов.
 * Потребитель (реапер) объявляет свой интерфейс, а не меняет поставщика.
 * MemoryStore удовлетворяет этому интерфейсу структурно (имеет оба метода).
 */
export interface ReaperMemory extends WrapMemory {
	/** Беседы, требующие сворачивания (тишина > idle_seconds или закрыты). */
	findConversationsToWrap(idleSeconds: number): Array<{ id: number; last_message_at: string }>;
	/** Беседы со статусом pending, не исчерпавшие лимит попыток. */
	findPendingSummaries(maxAttempts: number): Array<{ id: number; summary_attempts: number }>;
}

/**
 * Узкий срез зависимостей для реапера: центр не знает об источниках,
 * тесты подставляют фейки.
 */
export interface ReaperDeps {
	settings: Pick<Settings, "session" | "vaultPath" | "timezone">;
	memory: ReaperMemory;
	llm: LLMProvider;
	vaultGit: VaultSync;
	settingsStore: SettingsReader;
}

/**
 * Свернуть все затихшие/несвёрнутые беседы и переретраить pending выжимки.
 * Проход начинается с кандидатов на сворачивание, затем ретрай.
 * Падение одной беседы не прерывает остальных.
 *
 * Порог тишины читается из настроек на каждом проходе (эффективное значение),
 * а не фиксируется при инициализации — изменение действует без рестарта.
 */
export async function runIdleReaper(deps: ReaperDeps): Promise<void> {
	const { settings, memory, llm, vaultGit, settingsStore } = deps;
	const idleSeconds = settingsStore.getEffective("session_idle_seconds");
	const maxAttempts = settings.session.summaryMaxAttempts;

	const wrapDeps = {
		settings,
		memory,
		llm,
		vaultGit,
	};

	// Основной проход: кандидаты на сворачивание (тишина или закрытые)
	const candidates = memory.findConversationsToWrap(idleSeconds);
	for (const candidate of candidates) {
		try {
			const success = await wrapConversation(candidate.id, wrapDeps);
			if (success) {
				log.info({ conversationId: candidate.id }, "wrapped conversation");
			}
		} catch (err) {
			log.error({ err, conversationId: candidate.id }, "failed to wrap conversation");
		}
	}

	// Ретрай: беседы со статусом pending (не более maxAttempts попыток)
	const pending = memory.findPendingSummaries(maxAttempts);
	for (const item of pending) {
		try {
			const success = await retrySummary(item.id, wrapDeps);
			if (success) {
				log.info({ conversationId: item.id }, "retried summary");
			}
		} catch (err) {
			log.error({ err, conversationId: item.id }, "failed to retry summary");
		}
	}
}
