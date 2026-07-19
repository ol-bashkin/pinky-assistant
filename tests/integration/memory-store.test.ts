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
	it("создаёт схему на пустой базе", () => {
		const tables = db
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
			.all() as { name: string }[];
		const names = tables.map((t) => t.name);
		expect(names).toContain("schema_version");
		expect(names).toContain("conversations");
		expect(names).toContain("messages");

		const row = db.prepare("SELECT MAX(version) AS v FROM schema_version").get() as { v: number };
		expect(row.v).toBe(1);
	});

	it("повторный запуск ничего не применяет", () => {
		runMigrations(db, MIGRATIONS_DIR);
		const rows = db.prepare("SELECT version FROM schema_version").all();
		expect(rows).toHaveLength(1);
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

	it("getContext отдаёт последние N в хронологическом порядке", () => {
		const store = new MemoryStore(db);
		const conv = store.ensureActiveConversation();
		for (let i = 1; i <= 20; i++) {
			store.saveMessage(conv, i % 2 === 1 ? "user" : "assistant", `сообщение ${i}`);
		}
		const context = store.getContext(conv, 15);
		expect(context).toHaveLength(15);
		expect(context[0]?.content).toBe("сообщение 6");
		expect(context[14]?.content).toBe("сообщение 20");
	});

	it("контекст не мешает беседы между собой", () => {
		const store = new MemoryStore(db);
		const first = store.ensureActiveConversation();
		store.saveMessage(first, "user", "из первой");
		const second = store.newConversation();
		store.saveMessage(second, "user", "из второй");
		expect(store.getContext(first).map((m) => m.content)).toEqual(["из первой"]);
		expect(store.getContext(second).map((m) => m.content)).toEqual(["из второй"]);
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
		expect(reopened.getContext(conv).map((m) => m.content)).toEqual([
			"до рестарта",
			"ответ до рестарта",
		]);
	});
});
