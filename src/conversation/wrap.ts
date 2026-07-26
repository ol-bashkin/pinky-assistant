/**
 * Сворачивание беседы: дословный лог + выжимка в vault, статусы в БД.
 * Центр архитектуры — знает только интерфейсы (`LLMProvider`, срез `MemoryStore`,
 * `VaultSync`), не импортирует ни grammY, ни SDK провайдера, ни better-sqlite3
 * (docs/architecture.md, «Правила зависимостей»). Порядок шагов и отличия от
 * питон-референса (bot/conversation/wrapping.py) — design stage-3 §2, §5, §6.
 */

import type { Settings } from "../config.js";
import type { LLMProvider } from "../llm/types.js";
import { logger } from "../logger.js";
import { reindex } from "../memory/index.js";
import type { ConversationMessage } from "../memory/store.js";
import type { VaultSync } from "../orchestrator.js";
import { VaultWriter } from "../vault/writer.js";
import { renderTranscript } from "./transcript.js";

const log = logger.child({ module: "conversation" });

// Промпт выжимки — из bot/conversation/wrapping.py дословно (design §9): он уже
// русский, и в нём есть важная деталь — трактовка маркера «[записано: …]»,
// который оркестратор дописывает в историю после записи в vault.
export const SUMMARY_SYSTEM_PROMPT =
	"Ты сворачиваешь беседу в краткую выжимку для долгой памяти ассистента. " +
	"Напиши по-русски: о чём говорили, к каким выводам пришли, важные мысли и факты " +
	"о пользователе. Только суть, без воды, 5–12 предложений. Пометки вида " +
	"«[записано: …]» означают, что ассистент уже сохранил это в заметки — учитывай " +
	"по смыслу, но не дублируй дословно.";

/**
 * Узкий срез `MemoryStore`, нужный сворачиванию: центр не знает SQLite, а тесты
 * подставляют фейк. `MemoryStore` удовлетворяет этому интерфейсу структурно.
 */
export interface WrapMemory {
	getConversationMessages(conversationId: number): ConversationMessage[];
	getConversationPaths(
		conversationId: number,
	): { log_path: string | null; summary_path: string | null } | undefined;
	claimForWrap(conversationId: number): boolean;
	markLog(conversationId: number, logPath: string): void;
	markSummaryDone(conversationId: number, summaryPath: string): void;
	markSummaryFailedAttempt(conversationId: number, maxAttempts: number): void;
	markSkipped(conversationId: number): void;
	lastWrapAt(): string | null;
}

/** Зависимости сворачивания; собираются в composition root и передаются замыканием. */
export interface WrapDeps {
	settings: Pick<Settings, "vaultPath" | "timezone" | "session">;
	memory: WrapMemory;
	llm: LLMProvider;
	vaultGit: VaultSync;
}

/** Вердикт гарда: пускать ли сворачивание по сигналу «смена темы». */
export interface WrapGuardVerdict {
	allowed: boolean;
	/** Причина отказа — уходит модели как tool_result, чтобы она не била вслепую. */
	reason?: string;
}

/** Что нужно гарду антидребезга — меньше, чем полному сворачиванию. */
export interface WrapGuardDeps {
	settings: Pick<Settings, "session">;
	memory: Pick<WrapMemory, "lastWrapAt">;
}

const ZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/;

/**
 * Таймстемпы БД приходят от `CURRENT_TIMESTAMP` — «YYYY-MM-DD HH:MM:SS» без
 * зоны, и это UTC (питон делает ту же подстановку `tzinfo=UTC`).
 */
function parseStoredTimestamp(raw: string): Date {
	const iso = raw.replace(" ", "T");
	return new Date(ZONE_SUFFIX.test(iso) ? iso : `${iso}Z`);
}

/**
 * Антидребезг триггера «смена темы» (design §5): предыдущее сворачивание моложе
 * `session.minWrapIntervalMinutes` → отказ. Состояние живёт в БД, поэтому гард
 * переживает рестарт. Тишина и `/end` через него не проходят: первая не задевает
 * его по построению, вторая — явная воля владельца.
 */
export function checkWrapDebounce(deps: WrapGuardDeps, now = new Date()): WrapGuardVerdict {
	const last = deps.memory.lastWrapAt();
	if (last === null) {
		return { allowed: true };
	}
	const intervalMinutes = deps.settings.session.minWrapIntervalMinutes;
	const passedMinutes = (now.getTime() - parseStoredTimestamp(last).getTime()) / 60_000;
	if (passedMinutes < intervalMinutes) {
		const ago = Math.max(0, Math.round(passedMinutes));
		return {
			allowed: false,
			reason:
				`предыдущее сворачивание было ${ago} мин назад, ` +
				`минимальный интервал — ${intervalMinutes} мин`,
		};
	}
	return { allowed: true };
}

/** Всё, что нужно, чтобы дописать выжимку к уже записанному логу. */
interface SummaryJob {
	conversationId: number;
	transcript: string;
	/** Путь лога относительно vault — на него сошлётся выжимка. */
	logRelPath: string;
	startedAt: Date;
	writer: VaultWriter;
}

/**
 * Единственная точка, которая двигает беседу к терминальному состоянию:
 * счётчик попыток вперёд, статус `pending` либо `failed` на потолке
 * (design §5, «Потолок ретраев»). Ею закрыта КАЖДАЯ ветка отказа после клейма —
 * иначе беседа с отобранным клеймом осталась бы вечным кандидатом реапера.
 * Логирует вызывающий: одна неудачная попытка — одно сообщение в логе.
 */
function recordFailedAttempt(conversationId: number, deps: WrapDeps): false {
	deps.memory.markSummaryFailedAttempt(conversationId, deps.settings.session.summaryMaxAttempts);
	return false;
}

/**
 * Общий хвост первого прохода и ретрая: запрос выжимки без инструментов и
 * пометка исхода. Ни одна неудача не пробрасывается наружу — лог уже на диске,
 * а беседа тратит попытку и остаётся `pending` до потолка (design §6).
 * Три ветки отказа: исключение провайдера, пустой ответ, падение записи файла.
 */
async function extractSummary(job: SummaryJob, deps: WrapDeps): Promise<boolean> {
	const { conversationId, transcript, logRelPath, startedAt, writer } = job;
	const { memory, llm } = deps;

	let summary: string;
	try {
		// без tools: на этом пути модель писать в vault не может
		summary = await llm.chat(SUMMARY_SYSTEM_PROMPT, [{ role: "user", content: transcript }]);
	} catch (err) {
		log.error({ err, conversationId, logRelPath }, "conversation summary extraction failed");
		return recordFailedAttempt(conversationId, deps);
	}

	if (!summary.trim()) {
		// пустой ответ — тоже неудачная попытка: пустая заметка ломает трассировку
		log.warn({ conversationId, logRelPath }, "conversation summary came back empty");
		return recordFailedAttempt(conversationId, deps);
	}

	try {
		const summaryPath = writer.saveConversationSummary(summary, logRelPath, startedAt);
		memory.markSummaryDone(conversationId, summaryPath);
		log.info({ conversationId, summaryPath, logRelPath }, "conversation summarized");
		return true;
	} catch (err) {
		// тот же инвариант, что у записи лога: без траты попытки беседа ходила бы к
		// LLM каждый проход реапера вечно (design §5, ровно то, от чего потолок)
		log.error({ err, conversationId, logRelPath }, "conversation summary write failed");
		return recordFailedAttempt(conversationId, deps);
	}
}

/**
 * Коммит vault выполняется в обеих ветках сворачивания; его падение не отменяет
 * пометок — файлы уже на диске, их подберёт `git add -A` следующего коммита
 * (тот же пайплайн, что в оркестраторе).
 */
async function commitVault(writer: VaultWriter, deps: WrapDeps): Promise<void> {
	if (!writer.dirty) {
		return;
	}
	try {
		await deps.vaultGit.commitTurn(writer.commitMessage());
		reindex(writer.written);
	} catch (err) {
		log.error({ err }, "conversation wrap commit pipeline failed");
	}
}

/**
 * Свернуть беседу. `false` — сворачивать нечего (беседа пуста), клейм проиграл
 * конкуренту либо запись в vault упала; `true` — проход выполнен.
 *
 * Порядок (design §2, §5, §6): сообщения → пусто? → короче порога? → клейм →
 * ЛОГ на диск и в БД → выжимка → коммит. Клейм закрывает беседу до обращения к
 * LLM, поэтому сообщение, пришедшее во время экстракции, откроет новую беседу.
 *
 * Инвариант: после успешного клейма любая ветка выхода либо доводит беседу до
 * терминального статуса, либо тратит попытку через `recordFailedAttempt` —
 * вечного `pending` не остаётся ни при какой ошибке диска или БД.
 */
export async function wrapConversation(conversationId: number, deps: WrapDeps): Promise<boolean> {
	const { settings, memory } = deps;
	const messages = memory.getConversationMessages(conversationId);
	const first = messages[0];
	if (first === undefined) {
		return false; // пустую беседу не клеймим и файлов не плодим
	}

	const transcript = renderTranscript(messages);
	const startedAt = parseStoredTimestamp(first.created_at);
	const writer = new VaultWriter(settings.vaultPath, settings.timezone);

	// коротышка: транскрипт одной записью в дневник, LLM не зовём (design §5)
	if (messages.length < settings.session.minMessagesForSummary) {
		if (!memory.claimForWrap(conversationId)) {
			return false;
		}
		try {
			writer.dailyAppend(transcript);
		} catch (err) {
			// клейм уже отобран: без траты попытки беседа зависла бы в `pending` навсегда
			log.error({ err, conversationId }, "conversation daily append failed");
			return recordFailedAttempt(conversationId, deps);
		}
		memory.markSkipped(conversationId);
		await commitVault(writer, deps);
		log.info({ conversationId, messages: messages.length }, "conversation too short, went daily");
		return true;
	}

	if (!memory.claimForWrap(conversationId)) {
		return false; // клейм проиграл — беседу сворачивает кто-то другой, молча выходим
	}

	// лог первичен: он на диске и в БД до любого обращения к LLM (design §6).
	// Он же — самый защищаемый шаг: падение диска (ENOSPC, EACCES, недоступный
	// vault) здесь не должно оставлять заклеймленную беседу без движения счётчика
	let logRelPath: string;
	try {
		logRelPath = writer.saveConversationLog(transcript, startedAt);
		memory.markLog(conversationId, logRelPath);
	} catch (err) {
		log.error({ err, conversationId }, "conversation log write failed");
		return recordFailedAttempt(conversationId, deps);
	}

	await extractSummary({ conversationId, transcript, logRelPath, startedAt, writer }, deps);
	await commitVault(writer, deps);
	return true;
}

/**
 * Ретрай отложенной выжимки: транскрипт перерендеривается из сохранённых
 * сообщений, выжимка ложится рядом с уже записанным логом — лог не
 * перезаписывается (design §6). `false` — выжимки не появилось.
 */
export async function retrySummary(conversationId: number, deps: WrapDeps): Promise<boolean> {
	const { settings, memory } = deps;
	const messages = memory.getConversationMessages(conversationId);
	const first = messages[0];
	if (first === undefined) {
		// Сообщения не удаляются (спека memory), поэтому у заклеймленной беседы их не
		// может не быть — эта ветка означает вызов по чужому id. Попытку здесь НЕ
		// тратим: `markSummaryFailedAttempt` выставил бы `pending` и сделал бы
		// незаклеймленную беседу кандидатом реапера из ничего.
		log.warn({ conversationId }, "summary retry for conversation without messages");
		return false;
	}

	const logRelPath = memory.getConversationPaths(conversationId)?.log_path;
	if (!logRelPath) {
		// Лог первого прохода не записался (диск был недоступен): прикреплять выжимку
		// не к чему, а сам лог этой беседе уже не напишут — клейм отобран, в кандидаты
		// на сворачивание она не вернётся. Поэтому тратим попытку: беседа дойдёт до
		// `failed` в пределах потолка вместо вечного `pending` (design §5).
		log.error({ conversationId }, "summary retry without log path");
		return recordFailedAttempt(conversationId, deps);
	}

	const writer = new VaultWriter(settings.vaultPath, settings.timezone);
	const done = await extractSummary(
		{
			conversationId,
			transcript: renderTranscript(messages),
			logRelPath,
			startedAt: parseStoredTimestamp(first.created_at),
			writer,
		},
		deps,
	);
	// на неудаче писать нечего — коммит увидит чистый writer и промолчит
	await commitVault(writer, deps);
	return done;
}
