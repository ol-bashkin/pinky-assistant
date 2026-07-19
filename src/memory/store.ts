import type { Database } from "better-sqlite3";

export type Role = "user" | "assistant";

export interface StoredMessage {
	role: Role;
	content: string;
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
	}

	getContext(conversationId: number, limit = 15): StoredMessage[] {
		return this.db
			.prepare(
				`SELECT role, content FROM (
					SELECT id, role, content FROM messages
					WHERE conversation_id = ?
					ORDER BY id DESC
					LIMIT ?
				)
				ORDER BY id ASC`,
			)
			.all(conversationId, limit) as StoredMessage[];
	}
}
