import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
import type { SettingsMutator, SettingsReader, TunableKey } from "../../src/settings-store.js";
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
	vi.restoreAllMocks(); // тесты сворачивания подменяют методы реального стора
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
		session: {
			idleSeconds: 14400,
			checkIntervalMinutes: 15,
			minMessagesForSummary: 4,
			minWrapIntervalMinutes: 15,
			summaryMaxAttempts: 5,
		},
		personality: "Ты — Юкки.",
	};
}

function makeFakeSettingsStore(
	settings: Settings,
	overrides: Partial<Record<TunableKey, number>> = {},
): SettingsReader & SettingsMutator {
	const defaults: Record<TunableKey, number> = {
		max_context_messages: settings.llm.maxContextMessages,
		session_idle_seconds: settings.session.idleSeconds,
	};
	return {
		getEffective(key: TunableKey): number {
			return overrides[key] ?? defaults[key];
		},
		apply(alias: string, raw: string): string {
			return `mock apply: ${alias} = ${raw}`;
		},
		describe(): string {
			return "mock describe";
		},
	};
}

function makeOrchestrator(chat: LLMProvider["chat"], settings = makeSettings()): Orchestrator {
	return new Orchestrator(settings, memory, { chat }, vaultGit, makeFakeSettingsStore(settings));
}

function lastStored(): string | undefined {
	return memory.getRecentMessages().at(-1)?.content;
}

interface WrapRow {
	wrapped_at: string | null;
	ended_at: string | null;
	summary_status: string | null;
	log_path: string | null;
	summary_path: string | null;
}

/** Состояние сворачивания беседы прямо из БД — оркестратор его не отдаёт. */
function wrapRow(conversationId: number): WrapRow {
	return db
		.prepare(
			`SELECT wrapped_at, ended_at, summary_status, log_path, summary_path
			 FROM conversations WHERE id = ?`,
		)
		.get(conversationId) as WrapRow;
}

/**
 * Фейк модели, зовущей `end_conversation`: вызов выжимки узнаём по отсутствию
 * инструментов (сворачивание ходит к LLM без них), tool_result'ы копим наружу.
 */
function chatWithEndSignal(reply: string, toolResults: string[]): LLMProvider["chat"] {
	return async (_system: string, _messages: ChatMessage[], tools?: Tool[]) => {
		if (tools === undefined) {
			return "выжимка беседы";
		}
		const end = tools.find((t) => t.name === "end_conversation");
		toolResults.push(await (end?.handler({ reason: "сменили тему" }) ?? "инструмента нет"));
		return reply;
	};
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
		expect(call?.[2]?.map((t) => t.name)).toEqual([
			"create_note",
			"daily_append",
			"save_media",
			"update_setting",
			"end_conversation",
		]);

		expect(memory.getActiveConversationId()).not.toBeNull();
		expect(memory.getRecentMessages().map((m) => m.content)).toEqual([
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

	it("оверрайд лимита меняет число сообщений, запрошенных из памяти на turn'е", async () => {
		const spy = vi.spyOn(memory, "getRecentMessages");
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("ок");

		// дефолт: 15 сообщений
		const settings = makeSettings();
		const orchestrator1 = new Orchestrator(
			settings,
			memory,
			{ chat },
			vaultGit,
			makeFakeSettingsStore(settings),
		);
		await orchestrator1.handleTurn("первое");
		expect(spy).toHaveBeenLastCalledWith(15);

		// оверрайд: 25 сообщений
		const orchestrator2 = new Orchestrator(
			settings,
			memory,
			{ chat },
			vaultGit,
			makeFakeSettingsStore(settings, { max_context_messages: 25 }),
		);
		await orchestrator2.handleTurn("второе");
		expect(spy).toHaveBeenLastCalledWith(25);
	});

	it("пустой ответ LLM без записей не сохраняется и не отправляется", async () => {
		const orchestrator = makeOrchestrator(async () => "");

		const turn = await orchestrator.handleTurn("привет");

		expect(turn.chunks).toEqual([]);
		expect(memory.getRecentMessages().map((m) => m.role)).toEqual(["user"]);
	});

	it("ошибка LLM пробрасывается, но реплика владельца уже сохранена", async () => {
		const orchestrator = makeOrchestrator(async () => {
			throw new Error("api down");
		});

		await expect(orchestrator.handleTurn("привет")).rejects.toThrow("api down");
		expect(memory.getRecentMessages().map((m) => m.content)).toEqual(["привет"]);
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

describe("Orchestrator: отложенное сворачивание по сигналу модели", () => {
	/** Порог в 2 сообщения: один turn (реплика + ответ) уже даёт лог с выжимкой. */
	function settingsWithThreshold(minMessages: number): Settings {
		const settings = makeSettings();
		settings.session.minMessagesForSummary = minMessages;
		return settings;
	}

	it("turn без сигнала беседу не сворачивает (поведение этапа 2)", async () => {
		const orchestrator = makeOrchestrator(async () => "просто ответ");

		const turn = await orchestrator.handleTurn("привет");
		const conv = memory.getActiveConversationId() as number;
		await turn.flush();

		expect(wrapRow(conv)).toMatchObject({ wrapped_at: null, ended_at: null });
	});

	it("ответ доставлен первым, сворачивание — только во flush", async () => {
		const toolResults: string[] = [];
		const chat = vi.fn(chatWithEndSignal("Хорошо, закрываю тему.", toolResults));
		const orchestrator = makeOrchestrator(chat, settingsWithThreshold(2));

		const turn = await orchestrator.handleTurn("на этом всё, давай о другом");
		const conv = memory.getActiveConversationId() as number;

		expect(turn.chunks).toEqual(["Хорошо, закрываю тему."]);
		expect(toolResults).toEqual(["Беседа будет свёрнута после моего ответа."]);
		// ответ владельцу уже собран, а к выжимке ещё не ходили и беседу не тронули
		expect(chat).toHaveBeenCalledTimes(1);
		expect(wrapRow(conv).wrapped_at).toBeNull();

		await turn.flush();

		expect(chat).toHaveBeenCalledTimes(2); // второй вызов — выжимка, без инструментов
		const row = wrapRow(conv);
		expect(row.wrapped_at).not.toBeNull();
		expect(row.ended_at).not.toBeNull(); // клейм закрыл беседу
		expect(row.summary_status).toBe("done");
		expect(row.log_path).toMatch(/^conversations\/.+-log\.md$/);
		expect(row.summary_path).toMatch(/^conversations\/.+-summary\.md$/);
		expect(existsSync(join(vault, row.log_path as string))).toBe(true);
		expect(existsSync(join(vault, row.summary_path as string))).toBe(true);
		expect(vaultGit.commitTurn).toHaveBeenCalledWith(expect.stringMatching(/^conversation: /));
	});

	it("падение сворачивания не трогает уже доставленный ответ", async () => {
		const toolResults: string[] = [];
		const orchestrator = makeOrchestrator(
			chatWithEndSignal("Ага, сменим.", toolResults),
			settingsWithThreshold(2),
		);
		vi.spyOn(memory, "claimForWrap").mockImplementation(() => {
			throw new Error("db locked");
		});

		const turn = await orchestrator.handleTurn("закончили с этим");
		expect(turn.chunks).toEqual(["Ага, сменим."]);
		const storedBefore = lastStored();
		const conv = memory.getActiveConversationId() as number;

		await expect(turn.flush()).resolves.toBeUndefined();

		expect(lastStored()).toBe(storedBefore);
		// беседа осталась незакрытой — её подберёт фоновый проход
		expect(wrapRow(conv)).toMatchObject({ wrapped_at: null, log_path: null });
	});

	it("контекст следующего turn'а перешагивает границу свёрнутой беседы", async () => {
		const seen: ChatMessage[][] = [];
		let signalOnce = true;
		const chat = async (_system: string, messages: ChatMessage[], tools?: Tool[]) => {
			if (tools === undefined) {
				return "выжимка беседы";
			}
			seen.push(messages);
			if (signalOnce) {
				signalOnce = false;
				await tools.find((t) => t.name === "end_conversation")?.handler({});
			}
			return "ок";
		};
		const orchestrator = makeOrchestrator(chat, settingsWithThreshold(2));

		const first = await orchestrator.handleTurn("первое");
		const wrapped = memory.getActiveConversationId() as number;
		await first.flush();

		const second = await orchestrator.handleTurn("второе");
		await second.flush();

		// новая беседа, но слой 1 всё ещё видит реплики свёрнутой (design §4)
		expect(memory.getActiveConversationId()).not.toBe(wrapped);
		expect(wrapRow(wrapped).summary_status).toBe("done");
		expect(seen[1]?.map((m) => m.content)).toEqual(["первое", "ок", "второе"]);
	});

	it("антидребезг отказывает второму сигналу подряд, беседа остаётся живой", async () => {
		const toolResults: string[] = [];
		const orchestrator = makeOrchestrator(
			chatWithEndSignal("Как скажешь.", toolResults),
			settingsWithThreshold(2),
		);

		const first = await orchestrator.handleTurn("закончили с этим");
		await first.flush(); // время сворачивания легло в БД — гард его увидит

		const second = await orchestrator.handleTurn("и с этим тоже");
		const conv = memory.getActiveConversationId() as number;
		await second.flush();

		expect(toolResults[1]).toMatch(/^Не могу свернуть беседу: предыдущее сворачивание было/);
		expect(wrapRow(conv).wrapped_at).toBeNull();
	});
});
