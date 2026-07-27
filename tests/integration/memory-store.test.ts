import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDb, runMigrations } from "../../src/memory/db.js";
import { MemoryStore } from "../../src/memory/store.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

let dir: string;
let dbPath: string;
let db: Database;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pinky-memory-"));
	dbPath = join(dir, "memory.db");
	db = openDb(dbPath);
	runMigrations(db, MIGRATIONS_DIR);
});

afterEach(() => {
	db.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("runMigrations", () => {
	it("создаёт схему на пустой базе (версия 3)", () => {
		const tables = db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
			.all() as { name: string }[];
		const names = tables.map((t) => t.name);
		expect(names).toContain("schema_version");
		expect(names).toContain("conversations");
		expect(names).toContain("messages");
		expect(names).toContain("settings");

		// Три миграции (001, 002 и 003) должны быть применены
		const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number };
		expect(row.v).toBe(3);
	});

	it("повторный запуск ничего не применяет", () => {
		runMigrations(db, MIGRATIONS_DIR);
		const rows = db.prepare("SELECT version FROM schema_version").all();
		expect(rows).toHaveLength(3);
	});

	it("применяет 002 миграцию с правильными колонками", () => {
		const info = db.pragma("table_info(conversations)") as Array<{
			name: string;
			notnull: number;
		}>;
		const colNames = info.map((c) => c.name);
		expect(colNames).toContain("last_message_at");
		expect(colNames).toContain("wrapped_at");
		expect(colNames).toContain("summary_path");
		expect(colNames).toContain("log_path");
		expect(colNames).toContain("summary_status");
		expect(colNames).toContain("summary_attempts");

		// summary_attempts должна быть NOT NULL (notnull = 1)
		const attempts = info.find((c) => c.name === "summary_attempts");
		expect(attempts?.notnull).toBe(1);
	});
});

describe("MemoryStore", () => {
	it("ensureActiveConversation создаёт беседу и переиспользует её", () => {
		const store = new MemoryStore(db);
		expect(store.getActiveConversationId()).toBeNull();
		const id = store.ensureActiveConversation();
		expect(store.ensureActiveConversation()).toBe(id);
	});

	it("newConversation закрывает прежнюю беседу", () => {
		const store = new MemoryStore(db);
		const first = store.ensureActiveConversation();
		const second = store.newConversation();
		expect(second).not.toBe(first);
		expect(store.getActiveConversationId()).toBe(second);

		const row = db.prepare("SELECT ended_at FROM conversations WHERE id = ?").get(first) as {
			ended_at: string | null;
		};
		expect(row.ended_at).not.toBeNull();
	});

	it("getRecentMessages отдаёт последние N в хронологическом порядке", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		for (let i = 1; i <= 20; i++) {
			store.saveMessage(conv, i % 2 === 1 ? "user" : "assistant", `сообщение ${i}`);
		}
		const context = store.getRecentMessages(15);
		expect(context).toHaveLength(15);
		expect(context[0]?.content).toBe("сообщение 6");
		expect(context[14]?.content).toBe("сообщение 20");
	});

	it("getRecentMessages смешивает сообщения разных бесед без фильтра", () => {
		// getRecentMessages — глобальный (не привязан к беседе).
		// Для фильтрации по беседе используется getConversationMessages().
		const store = new MemoryStore(db);
		const first = store.ensureActiveConversation();
		store.saveMessage(first, "user", "из первой");
		const second = store.newConversation();
		store.saveMessage(second, "user", "из второй");

		// getRecentMessages возвращает сообщения из обеих бесед
		const recent = store.getRecentMessages();
		const contents = recent.map((m) => m.content);
		expect(contents).toContain("из первой");
		expect(contents).toContain("из второй");

		// getConversationMessages() фильтрует по беседе
		expect(store.getConversationMessages(first).map((m) => m.content)).toEqual(["из первой"]);
		expect(store.getConversationMessages(second).map((m) => m.content)).toEqual(["из второй"]);
	});

	it("буфер переживает переоткрытие базы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "до рестарта");
		store.saveMessage(conv, "assistant", "ответ до рестарта");
		db.close();

		db = openDb(dbPath);
		runMigrations(db, MIGRATIONS_DIR);
		const reopened = new MemoryStore(db);
		expect(reopened.getActiveConversationId()).toBe(conv);
		expect(reopened.getRecentMessages(2).map((m) => m.content)).toEqual([
			"до рестарта",
			"ответ до рестарта",
		]);
	});

	it("saveMessage двигает last_message_at беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();

		const before = db
			.prepare("SELECT last_message_at FROM conversations WHERE id = ?")
			.get(conv) as { last_message_at: string | null };
		expect(before.last_message_at).toBeNull();

		store.saveMessage(conv, "user", "первое сообщение");
		const after = db
			.prepare("SELECT last_message_at FROM conversations WHERE id = ?")
			.get(conv) as { last_message_at: string | null };
		expect(after.last_message_at).not.toBeNull();
	});

	it("getRecentMessages возвращает последние N сообщений глобально", () => {
		const store = new MemoryStore(db);
		const first = store.ensureActiveConversation();

		// Вставляем сообщения с явным временем, чтобы избежать timing issues
		for (let i = 1; i <= 5; i++) {
			const msg = db
				.prepare("INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)")
				.run(first, "user", `первая-${i}`);
			db.prepare(
				"UPDATE messages SET created_at = datetime('now', '+' || ? || ' seconds') WHERE id = ?",
			).run(i - 1, Number(msg.lastInsertRowid));
		}

		const second = store.newConversation();
		// Вставляем сообщения со смещением времени
		for (let i = 1; i <= 10; i++) {
			const msg = db
				.prepare("INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)")
				.run(second, "user", `вторая-${i}`);
			db.prepare(
				"UPDATE messages SET created_at = datetime('now', '+' || ? || ' seconds') WHERE id = ?",
			).run(4 + i, Number(msg.lastInsertRowid));
		}

		// getRecentMessages(8) должна вернуть последние 8 сообщений в хронологическом порядке
		const recent = store.getRecentMessages(8);
		expect(recent).toHaveLength(8);
		// Последнее сообщение должно быть вторая-10 (самое позднее)
		expect(recent.at(-1)?.content).toBe("вторая-10");
	});

	it("getRecentMessages не фильтрует по беседе (через границу)", () => {
		const store = new MemoryStore(db);
		const first = store.ensureActiveConversation();
		store.saveMessage(first, "user", "первая-1");
		store.saveMessage(first, "user", "первая-2");

		const second = store.newConversation();
		store.saveMessage(second, "user", "вторая-1");

		// Последние 3 должны включать из обеих бесед
		const recent = store.getRecentMessages(3);
		const contents = recent.map((m) => m.content);
		expect(contents).toContain("первая-2");
		expect(contents).toContain("вторая-1");
	});

	it("getConversationMessages возвращает все сообщения беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();

		for (let i = 1; i <= 30; i++) {
			store.saveMessage(conv, i % 2 === 1 ? "user" : "assistant", `сообщение ${i}`);
		}

		const messages = store.getConversationMessages(conv);
		expect(messages).toHaveLength(30);
		expect(messages[0]?.content).toBe("сообщение 1");
		expect(messages[29]?.content).toBe("сообщение 30");
		// Каждое сообщение должно иметь created_at
		expect(messages[0]?.created_at).not.toBeUndefined();
	});

	it("getConversationMessages возвращает пустой список для пустой беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		const messages = store.getConversationMessages(conv);
		expect(messages).toHaveLength(0);
	});

	it("findConversationsToWrap находит закрытые беседы", () => {
		const store = new MemoryStore(db);

		// Активная беседа (не найдётся)
		const active = store.ensureActiveConversation();
		store.saveMessage(active, "user", "активная");

		// Закрытая беседа (найдётся) — newConversation закрывает активную и создаёт новую
		const active2 = store.newConversation(); // теперь active2 активна, active закрыта
		store.saveMessage(active2, "user", "новая активная");

		const candidates = store.findConversationsToWrap(14400); // 4 часа
		expect(candidates).toContainEqual(expect.objectContaining({ id: active }));
		expect(candidates.map((c) => c.id)).not.toContain(active2);
	});

	it("findConversationsToWrap находит затихшие беседы", () => {
		const store = new MemoryStore(db);

		// Создаём беседу и сохраняем сообщение "давно" (подставляем в БД)
		const conv = store.ensureActiveConversation();
		db.prepare("INSERT INTO messages (conversation_id, role, content) VALUES (?, ?, ?)").run(
			conv,
			"user",
			"старое сообщение",
		);

		// Устанавливаем last_message_at на стародавнее время (более 4 часов назад)
		const pastTime = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
		db.prepare("UPDATE conversations SET last_message_at = ? WHERE id = ?").run(pastTime, conv);

		// findConversationsToWrap с порогом 14400 секунд (4 часа) должна найти её
		const candidates = store.findConversationsToWrap(14400);
		expect(candidates.map((c) => c.id)).toContain(conv);
	});

	it("findConversationsToWrap не возвращает уже свёрнутые беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.newConversation(); // закрываем первую

		// Помечаем как уже свёрнутую
		db.prepare("UPDATE conversations SET wrapped_at = datetime('now') WHERE id = ?").run(conv);

		const candidates = store.findConversationsToWrap(14400);
		expect(candidates.map((c) => c.id)).not.toContain(conv);
	});

	it("findConversationsToWrap не возвращает пустые беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		// Закрываем, но не добавляем сообщений

		const second = store.newConversation();
		store.saveMessage(second, "user", "в этой беседе есть");

		const candidates = store.findConversationsToWrap(0);
		expect(candidates.map((c) => c.id)).not.toContain(conv);
		expect(candidates.map((c) => c.id)).toContain(second);
	});

	it("findPendingSummaries находит беседы с статусом pending и попытками < потолка", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		// Помечаем как pending с 3 попытками
		db.prepare(
			"UPDATE conversations SET wrapped_at = datetime('now'), summary_status = 'pending', summary_attempts = ? WHERE id = ?",
		).run(3, conv);

		// Попытки < 5 — должна найтись
		const pending = store.findPendingSummaries(5);
		expect(pending.map((p) => p.id)).toContain(conv);

		// Попытки < 3 — не должна найтись
		const pending2 = store.findPendingSummaries(3);
		expect(pending2.map((p) => p.id)).not.toContain(conv);
	});

	it("claimForWrap успешен на первый раз", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		const success = store.claimForWrap(conv);
		expect(success).toBe(true);

		const row = db
			.prepare("SELECT wrapped_at, summary_status FROM conversations WHERE id = ?")
			.get(conv) as { wrapped_at: string | null; summary_status: string | null };
		expect(row.wrapped_at).not.toBeNull();
		expect(row.summary_status).toBe("pending");
	});

	it("claimForWrap возвращает false на повторный вызов", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		const first = store.claimForWrap(conv);
		expect(first).toBe(true);

		const second = store.claimForWrap(conv);
		expect(second).toBe(false);
	});

	it("claimForWrap закрывает беседу если она не закрыта", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		expect(store.getActiveConversationId()).toBe(conv);

		store.claimForWrap(conv);

		const row = db.prepare("SELECT ended_at FROM conversations WHERE id = ?").get(conv) as {
			ended_at: string | null;
		};
		expect(row.ended_at).not.toBeNull();
	});

	it("claimForWrap не переписывает существующий ended_at", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		// Вручную закрываем
		const oldTime = new Date(Date.now() - 1000 * 1000).toISOString();
		db.prepare("UPDATE conversations SET ended_at = ? WHERE id = ?").run(oldTime, conv);

		store.claimForWrap(conv);

		const row = db.prepare("SELECT ended_at FROM conversations WHERE id = ?").get(conv) as {
			ended_at: string;
		};
		expect(row.ended_at).toBe(oldTime);
	});

	it("markLog устанавливает log_path", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");

		store.markLog(conv, "conversations/2026-01-15-1430-log.md");

		const row = db.prepare("SELECT log_path FROM conversations WHERE id = ?").get(conv) as {
			log_path: string | null;
		};
		expect(row.log_path).toBe("conversations/2026-01-15-1430-log.md");
	});

	it("markSummaryDone устанавливает summary_path и статус done", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.claimForWrap(conv);

		store.markSummaryDone(conv, "conversations/2026-01-15-1430-summary.md");

		const row = db
			.prepare("SELECT summary_path, summary_status FROM conversations WHERE id = ?")
			.get(conv) as { summary_path: string; summary_status: string };
		expect(row.summary_path).toBe("conversations/2026-01-15-1430-summary.md");
		expect(row.summary_status).toBe("done");
	});

	it("markSummaryFailedAttempt инкрементирует счётчик и устанавливает pending", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.claimForWrap(conv);

		store.markSummaryFailedAttempt(conv, 5);

		const row = db
			.prepare("SELECT summary_attempts, summary_status FROM conversations WHERE id = ?")
			.get(conv) as { summary_attempts: number; summary_status: string };
		expect(row.summary_attempts).toBe(1);
		expect(row.summary_status).toBe("pending");
	});

	it("markSummaryFailedAttempt переходит в failed при достижении потолка", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.claimForWrap(conv);

		// Устанавливаем счётчик на 4 (max = 5)
		db.prepare("UPDATE conversations SET summary_attempts = ? WHERE id = ?").run(4, conv);

		store.markSummaryFailedAttempt(conv, 5);

		const row = db
			.prepare("SELECT summary_attempts, summary_status FROM conversations WHERE id = ?")
			.get(conv) as { summary_attempts: number; summary_status: string };
		expect(row.summary_attempts).toBe(5);
		expect(row.summary_status).toBe("failed");
	});

	it("markSkipped устанавливает статус skipped", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.claimForWrap(conv);

		store.markSkipped(conv);

		const row = db.prepare("SELECT summary_status FROM conversations WHERE id = ?").get(conv) as {
			summary_status: string;
		};
		expect(row.summary_status).toBe("skipped");
	});

	it("lastWrapAt возвращает время последнего сворачивания", () => {
		const store = new MemoryStore(db);

		// Изначально null
		expect(store.lastWrapAt()).toBeNull();

		// После сворачивания
		const conv = store.ensureActiveConversation();
		store.saveMessage(conv, "user", "текст");
		store.claimForWrap(conv);

		const lastWrap = store.lastWrapAt();
		expect(lastWrap).not.toBeNull();
	});

	it("getConversationPaths возвращает пути для беседы", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();

		// Для новой беседы оба пути null
		let paths = store.getConversationPaths(conv);
		expect(paths).toEqual({ log_path: null, summary_path: null });

		// После markLog log_path заполняется
		store.markLog(conv, "conversations/2026-01-15-1430-log.md");
		paths = store.getConversationPaths(conv);
		expect(paths).toEqual({
			log_path: "conversations/2026-01-15-1430-log.md",
			summary_path: null,
		});

		// После markSummaryDone оба пути заполнены
		store.claimForWrap(conv);
		store.markSummaryDone(conv, "conversations/2026-01-15-1430-summary.md");
		paths = store.getConversationPaths(conv);
		expect(paths).toEqual({
			log_path: "conversations/2026-01-15-1430-log.md",
			summary_path: "conversations/2026-01-15-1430-summary.md",
		});
	});

	it("getConversationPaths возвращает undefined для несуществующей беседы", () => {
		const store = new MemoryStore(db);
		const paths = store.getConversationPaths(999);
		expect(paths).toBeUndefined();
	});
});
