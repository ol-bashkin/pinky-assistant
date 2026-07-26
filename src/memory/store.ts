import type { Database } from "better-sqlite3";

export type Role = "user" | "assistant";

export interface StoredMessage {
	role: Role;
	content: string;
}

export interface ConversationMessage extends StoredMessage {
	created_at: string;
}

export interface ConversationCandidate {
	id: number;
	last_message_at: string;
}

export interface PendingSummary {
	id: number;
	summary_attempts: number;
}

export class MemoryStore {
	constructor(private readonly db: Database) {}

	getActiveConversationId(): number | null {
		const row = this.db
			.prepare(
				"SELECT id FROM conversations WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
			)
			.get() as { id: number } | undefined;
		return row ? row.id : null;
	}

	newConversation(): number {
		this.db
			.prepare("UPDATE conversations SET ended_at = datetime('now') WHERE ended_at IS NULL")
			.run();
		const result = this.db
			.prepare("INSERT INTO conversations (started_at) VALUES (datetime('now'))")
			.run();
		return Number(result.lastInsertRowid);
	}

	ensureActiveConversation(): number {
		return this.getActiveConversationId() ?? this.newConversation();
	}

	saveMessage(conversationId: number, role: Role, content: string): void {
		this.db
			.prepare("INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)")
			.run(conversationId, role, content);
		// Движем отметку времени последнего сообщения беседы
		this.db
			.prepare("UPDATE conversations SET last_message_at = datetime('now') WHERE id = ?")
			.run(conversationId);
	}

	/**
	 * Последние N сообщений глобально (по времени, без привязки к беседе).
	 * Используется слоем 1 для контекста LLM после отвязки от границ беседы.
	 */
	getRecentMessages(limit = 15): StoredMessage[] {
		return this.db
			.prepare(
				`SELECT role, content FROM (
					SELECT id, role, content, created_at FROM messages
					ORDER BY created_at DESC, id DESC
					LIMIT ?
				)
				ORDER BY created_at ASC, id ASC`,
			)
			.all(limit) as StoredMessage[];
	}

	/**
	 * Все сообщения беседы в хронологическом порядке с временем создания.
	 * Источник дословного лога и отсчёта времени начала беседы.
	 */
	getConversationMessages(conversationId: number): ConversationMessage[] {
		return this.db
			.prepare(
				`SELECT role, content, created_at FROM messages
				 WHERE conversation_id = ?
				 ORDER BY created_at ASC, id ASC`,
			)
			.all(conversationId) as ConversationMessage[];
	}

	/**
	 * Беседы, требующие обработки сворачивания:
	 * - не свёрнуты (wrapped_at IS NULL)
	 * - имеют хотя бы одно сообщение (last_message_at IS NOT NULL)
	 * - закрыты (ended_at IS NOT NULL) ИЛИ молчат дольше порога
	 * Возвращает в порядке по возрастанию id.
	 */
	findConversationsToWrap(idleSeconds: number): ConversationCandidate[] {
		return this.db
			.prepare(
				`SELECT id, last_message_at FROM conversations
				 WHERE wrapped_at IS NULL
				 AND last_message_at IS NOT NULL
				 AND (ended_at IS NOT NULL
				      OR julianday('now') - julianday(last_message_at) > ?)
				 ORDER BY id ASC`,
			)
			.all(idleSeconds / 86400) as ConversationCandidate[];
	}

	/**
	 * Беседы в статусе pending (ретрай выжимки), исключая достигшие потолка попыток.
	 */
	findPendingSummaries(maxAttempts: number): PendingSummary[] {
		return this.db
			.prepare(
				`SELECT id, summary_attempts FROM conversations
				 WHERE summary_status = 'pending'
				 AND summary_attempts < ?
				 ORDER BY id ASC`,
			)
			.all(maxAttempts) as PendingSummary[];
	}

	/**
	 * Атомарный клейм беседы для сворачивания.
	 * Успех определяется по changes === 1.
	 * Проставляет wrapped_at, закрывает беседу (если ещё не закрыта),
	 * устанавливает статус pending.
	 */
	claimForWrap(conversationId: number): boolean {
		const stmt = this.db.prepare(
			`UPDATE conversations
			 SET wrapped_at = datetime('now'),
			     ended_at = COALESCE(ended_at, datetime('now')),
			     summary_status = 'pending'
			 WHERE id = ? AND wrapped_at IS NULL`,
		);
		const result = stmt.run(conversationId);
		return result.changes === 1;
	}

	/**
	 * Пометить беседу: записан дословный лог.
	 */
	markLog(conversationId: number, logPath: string): void {
		this.db
			.prepare("UPDATE conversations SET log_path = ? WHERE id = ?")
			.run(logPath, conversationId);
	}

	/**
	 * Пометить беседу: выжимка успешно создана.
	 */
	markSummaryDone(conversationId: number, summaryPath: string): void {
		this.db
			.prepare("UPDATE conversations SET summary_path = ?, summary_status = 'done' WHERE id = ?")
			.run(summaryPath, conversationId);
	}

	/**
	 * Пометить попытку выжимки неудачной: инкремент счётчика, статус pending или failed.
	 */
	markSummaryFailedAttempt(conversationId: number, maxAttempts: number): void {
		this.db
			.prepare(
				`UPDATE conversations
				 SET summary_attempts = summary_attempts + 1,
				     summary_status = CASE
				         WHEN summary_attempts + 1 >= ? THEN 'failed'
				         ELSE 'pending'
				     END
				 WHERE id = ?`,
			)
			.run(maxAttempts, conversationId);
	}

	/**
	 * Пометить беседу как пропущенную (ниже порога сообщений для сворачивания).
	 */
	markSkipped(conversationId: number): void {
		this.db
			.prepare("UPDATE conversations SET summary_status = 'skipped' WHERE id = ?")
			.run(conversationId);
	}

	/**
	 * Время последнего прохода сворачивания (для антидребезга).
	 */
	lastWrapAt(): string | null {
		const row = this.db
			.prepare("SELECT MAX(wrapped_at) AS t FROM conversations WHERE wrapped_at IS NOT NULL")
			.get() as { t: string | null } | undefined;
		return row?.t ?? null;
	}

	/**
	 * Получить пути логов беседы: дословный лог и выжимка.
	 * Возвращает undefined если беседы не существует,
	 * { log_path: null, summary_path: null } для новой беседы,
	 * иначе — оба пути по мере записи.
	 */
	getConversationPaths(
		id: number,
	): { log_path: string | null; summary_path: string | null } | undefined {
		const row = this.db
			.prepare(`SELECT log_path, summary_path FROM conversations WHERE id = ?`)
			.get(id) as { log_path: string | null; summary_path: string | null } | undefined;
		return row;
	}
}
