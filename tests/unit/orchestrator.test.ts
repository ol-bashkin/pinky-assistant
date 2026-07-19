import { fileURLToPath } from "node:url";
import type { Database } from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Settings } from "../../src/config.js";
import type { ChatMessage } from "../../src/llm/types.js";
import { openDb, runMigrations } from "../../src/memory/db.js";
import { MemoryStore } from "../../src/memory/store.js";
import { Orchestrator } from "../../src/orchestrator.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

function makeSettings(): Settings {
	return {
		telegramToken: "t",
		anthropicApiKey: "a",
		webhookHost: "",
		webhookSecret: "",
		ownerId: 1,
		botName: "Pinky",
		vaultPath: "/vault",
		llm: { model: "m", maxContextMessages: 15, maxTokens: 4096 },
		personality: "Ты — Юкки.",
	};
}

let db: Database;
let memory: MemoryStore;

beforeEach(() => {
	db = openDb(":memory:");
	runMigrations(db, MIGRATIONS_DIR);
	memory = new MemoryStore(db);
});

afterEach(() => {
	db.close();
});

describe("Orchestrator.handleTurn", () => {
	it("сохраняет реплики и передаёт LLM контекст с system-промптом", async () => {
		const chat = vi.fn().mockResolvedValue("ответ модели");
		const orchestrator = new Orchestrator(makeSettings(), memory, { chat });

		const chunks = await orchestrator.handleTurn("привет");

		expect(chunks).toEqual(["ответ модели"]);
		expect(chat).toHaveBeenCalledWith("Ты — Юкки.", [{ role: "user", content: "привет" }]);

		const conv = memory.getActiveConversationId();
		expect(conv).not.toBeNull();
		expect(memory.getContext(conv as number).map((m) => m.content)).toEqual([
			"привет",
			"ответ модели",
		]);
	});

	it("второй turn видит историю первого", async () => {
		const seen: ChatMessage[][] = [];
		const chat = vi.fn(async (_system: string, messages: ChatMessage[]) => {
			seen.push(messages);
			return "ок";
		});
		const orchestrator = new Orchestrator(makeSettings(), memory, { chat });

		await orchestrator.handleTurn("первое");
		await orchestrator.handleTurn("второе");

		expect(seen[1]?.map((m) => m.content)).toEqual(["первое", "ок", "второе"]);
	});

	it("контекст ограничен maxContextMessages", async () => {
		const settings = makeSettings();
		settings.llm.maxContextMessages = 3;
		let lastSeen: ChatMessage[] = [];
		const chat = vi.fn(async (_system: string, messages: ChatMessage[]) => {
			lastSeen = messages;
			return "ок";
		});
		const orchestrator = new Orchestrator(settings, memory, { chat });

		for (const text of ["один", "два", "три"]) {
			await orchestrator.handleTurn(text);
		}
		expect(lastSeen.map((m) => m.content)).toEqual(["два", "ок", "три"]);
	});

	it("пустой ответ LLM не сохраняется и не отправляется", async () => {
		const orchestrator = new Orchestrator(makeSettings(), memory, {
			chat: async () => "",
		});

		const chunks = await orchestrator.handleTurn("привет");

		expect(chunks).toEqual([]);
		const conv = memory.getActiveConversationId() as number;
		expect(memory.getContext(conv).map((m) => m.role)).toEqual(["user"]);
	});

	it("ошибка LLM пробрасывается, но реплика владельца уже сохранена", async () => {
		const orchestrator = new Orchestrator(makeSettings(), memory, {
			chat: async () => {
				throw new Error("api down");
			},
		});

		await expect(orchestrator.handleTurn("привет")).rejects.toThrow("api down");
		const conv = memory.getActiveConversationId() as number;
		expect(memory.getContext(conv).map((m) => m.content)).toEqual(["привет"]);
	});

	it("длинный ответ нарезается на куски", async () => {
		const long = "слово ".repeat(1500).trim();
		const orchestrator = new Orchestrator(makeSettings(), memory, {
			chat: async () => long,
		});

		const chunks = await orchestrator.handleTurn("расскажи длинно");
		expect(chunks.length).toBeGreaterThan(1);
		expect(chunks.join("")).toBe(long);
	});
});
