import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Settings } from "../../src/config.js";
import type { ChatMessage, LLMProvider, Tool } from "../../src/llm/types.js";
import { openDb, runMigrations } from "../../src/memory/db.js";
import { MemoryStore } from "../../src/memory/store.js";
import { Orchestrator } from "../../src/orchestrator.js";
import { initVault } from "../../src/vault/init.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

let db: Database;
let memory: MemoryStore;
let vault: string;
let vaultGit: { commitTurn: Mock<(message: string) => Promise<boolean>> };

beforeEach(() => {
	db = openDb(":memory:");
	runMigrations(db, MIGRATIONS_DIR);
	memory = new MemoryStore(db);
	vault = mkdtempSync(join(tmpdir(), "pinky-orch-"));
	initVault(vault, "UTC");
	vaultGit = { commitTurn: vi.fn<(message: string) => Promise<boolean>>().mockResolvedValue(true) };
});

afterEach(() => {
	db.close();
	rmSync(vault, { recursive: true, force: true });
});

function makeSettings(): Settings {
	return {
		telegramToken: "t",
		anthropicApiKey: "a",
		webhookHost: "",
		webhookSecret: "",
		ownerId: 1,
		botName: "Pinky",
		vaultPath: vault,
		timezone: "UTC",
		llm: { model: "m", maxContextMessages: 15, maxTokens: 4096 },
		vault: { pullIntervalSeconds: 300 },
		personality: "Ты — Юкки.",
	};
}

function makeOrchestrator(chat: LLMProvider["chat"], settings = makeSettings()): Orchestrator {
	return new Orchestrator(settings, memory, { chat }, vaultGit);
}

function lastStored(): string | undefined {
	const conv = memory.getActiveConversationId() as number;
	return memory.getContext(conv).at(-1)?.content;
}

describe("Orchestrator.handleTurn", () => {
	it("сохраняет реплики и передаёт LLM контекст, собранный prompt и инструменты", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("ответ модели");
		const orchestrator = makeOrchestrator(chat);

		const turn = await orchestrator.handleTurn("привет");

		expect(turn.chunks).toEqual(["ответ модели"]);
		expect(chat).toHaveBeenCalledTimes(1);
		const call = chat.mock.calls[0];
		expect(call?.[0]).toMatch(/^Ты — Юкки\./); // system prompt начинается с personality
		expect(call?.[0]).toContain("Как работать с записью");
		expect(call?.[1]).toEqual([{ role: "user", content: "привет" }]);
		expect(call?.[2]?.map((t) => t.name)).toEqual(["create_note", "daily_append", "save_media"]);

		const conv = memory.getActiveConversationId();
		expect(conv).not.toBeNull();
		expect(memory.getContext(conv as number).map((m) => m.content)).toEqual([
			"привет",
			"ответ модели", // без tools-вызовов — без маркера, как на этапе 1
		]);
	});

	it("второй turn видит историю первого", async () => {
		const seen: ChatMessage[][] = [];
		const chat = vi.fn(async (_system: string, messages: ChatMessage[]) => {
			seen.push(messages);
			return "ок";
		});
		const orchestrator = makeOrchestrator(chat);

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
		const orchestrator = makeOrchestrator(chat, settings);

		for (const text of ["один", "два", "три"]) {
			await orchestrator.handleTurn(text);
		}
		expect(lastSeen.map((m) => m.content)).toEqual(["два", "ок", "три"]);
	});

	it("пустой ответ LLM без записей не сохраняется и не отправляется", async () => {
		const orchestrator = makeOrchestrator(async () => "");

		const turn = await orchestrator.handleTurn("привет");

		expect(turn.chunks).toEqual([]);
		const conv = memory.getActiveConversationId() as number;
		expect(memory.getContext(conv).map((m) => m.role)).toEqual(["user"]);
	});

	it("ошибка LLM пробрасывается, но реплика владельца уже сохранена", async () => {
		const orchestrator = makeOrchestrator(async () => {
			throw new Error("api down");
		});

		await expect(orchestrator.handleTurn("привет")).rejects.toThrow("api down");
		const conv = memory.getActiveConversationId() as number;
		expect(memory.getContext(conv).map((m) => m.content)).toEqual(["привет"]);
	});

	it("длинный ответ нарезается на куски", async () => {
		const long = "слово ".repeat(1500).trim();
		const orchestrator = makeOrchestrator(async () => long);

		const turn = await orchestrator.handleTurn("расскажи длинно");
		expect(turn.chunks.length).toBeGreaterThan(1);
		expect(turn.chunks.join("")).toBe(long);
	});

	it("turn с записью: чистый текст в chunks, маркер в памяти, коммит с сообщением writer'а", async () => {
		const chat = async (_system: string, _messages: ChatMessage[], tools?: Tool[]) => {
			const createNote = tools?.find((t) => t.name === "create_note");
			await createNote?.handler({ title: "Тест", content: "тело", type: "general" });
			return "Записала.";
		};
		const orchestrator = makeOrchestrator(chat);

		const turn = await orchestrator.handleTurn("запомни");

		expect(turn.chunks).toEqual(["Записала."]); // владельцу — без маркера
		expect(lastStored()).toBe("Записала.\n\n[записано: заметка «Тест»]");

		await turn.flush();
		expect(vaultGit.commitTurn).toHaveBeenCalledTimes(1);
		expect(vaultGit.commitTurn).toHaveBeenCalledWith("add note: Тест");
	});

	it("записи есть, текста нет → «✓» владельцу и в память с маркером", async () => {
		const chat = async (_system: string, _messages: ChatMessage[], tools?: Tool[]) => {
			const daily = tools?.find((t) => t.name === "daily_append");
			await daily?.handler({ content: "мысль дня" });
			return "";
		};
		const orchestrator = makeOrchestrator(chat);

		const turn = await orchestrator.handleTurn("запиши в дневник");

		expect(turn.chunks).toEqual(["✓"]);
		expect(lastStored()).toBe("✓\n\n[записано: запись в дневник]");
	});

	it("ошибка commitTurn не роняет flush и не трогает сохранённый ответ", async () => {
		vaultGit.commitTurn.mockRejectedValue(new Error("git down"));
		const chat = async (_system: string, _messages: ChatMessage[], tools?: Tool[]) => {
			const daily = tools?.find((t) => t.name === "daily_append");
			await daily?.handler({ content: "мысль" });
			return "Готово";
		};
		const orchestrator = makeOrchestrator(chat);

		const turn = await orchestrator.handleTurn("запиши");
		expect(turn.chunks).toEqual(["Готово"]);
		const storedBefore = lastStored();

		await expect(turn.flush()).resolves.toBeUndefined();
		expect(vaultGit.commitTurn).toHaveBeenCalledTimes(1);
		expect(lastStored()).toBe(storedBefore);
	});

	it("turn без записей — flush без коммита", async () => {
		const orchestrator = makeOrchestrator(async () => "просто ответ");

		const turn = await orchestrator.handleTurn("привет");
		await turn.flush();

		expect(vaultGit.commitTurn).not.toHaveBeenCalled();
	});
});
