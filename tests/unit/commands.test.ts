import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "better-sqlite3";
import { Api, type Composer, Context } from "grammy";
import type { Update, UserFromGetMe } from "grammy/types";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { Settings } from "../../src/config.js";
import { makeCommands } from "../../src/handlers/commands.js";
import type { ChatMessage, LLMProvider } from "../../src/llm/types.js";
import { openDb, runMigrations } from "../../src/memory/db.js";
import { MemoryStore } from "../../src/memory/store.js";
import type { SettingsMutator } from "../../src/settings-store.js";
import { initVault } from "../../src/vault/init.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

// Интенты из bot/handlers/commands.py дословно — тест их и пиннит.
const GREETING_INTENT = "Поздоровайся со мной коротко и тепло, в своём стиле.";
const FAREWELL_INTENT =
	"Мы закончили беседу на сегодня. Попрощайся коротко и тепло, в своём стиле.";

const BOT_INFO = {
	id: 42,
	is_bot: true,
	first_name: "Pinky",
	username: "pinky_bot",
	can_join_groups: false,
	can_read_all_group_messages: false,
	supports_inline_queries: false,
	can_connect_to_business: false,
	has_main_web_app: false,
} as UserFromGetMe;

let db: Database;
let memory: MemoryStore;
let vault: string;
let vaultGit: { commitTurn: Mock<(message: string) => Promise<boolean>> };

beforeEach(() => {
	db = openDb(":memory:");
	runMigrations(db, MIGRATIONS_DIR);
	memory = new MemoryStore(db);
	vault = mkdtempSync(join(tmpdir(), "pinky-cmd-"));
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
		ownerId: 777,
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

/** Перехваченный вызов Telegram Bot API — в сеть не уходит ни один. */
interface ApiCall {
	method: string;
	payload: Record<string, unknown>;
}

function makeApi(calls: ApiCall[]): Api {
	const api = new Api("42:TEST");
	// перехват на транспорте: хендлеры работают с настоящим grammY-контекстом
	api.config.use((_prev, method, payload) => {
		calls.push({ method, payload: payload as Record<string, unknown> });
		return Promise.resolve({ ok: true as const, result: true as never });
	});
	return api;
}

function textUpdate(text: string): Update {
	const message = {
		message_id: 1,
		date: 0,
		chat: { id: 777, type: "private" as const, first_name: "Owner" },
		from: { id: 777, is_bot: false, first_name: "Owner" },
		text,
		// bot_command-энтити — то, по чему grammY матчит команды
		// Энтити указывает только на саму команду (от / до первого пробела),
		// а не на весь текст с параметрами
		...(text.startsWith("/")
			? {
					entities: [
						{
							type: "bot_command" as const,
							offset: 0,
							length: text.indexOf(" ") > 0 ? text.indexOf(" ") : text.length,
						},
					],
				}
			: {}),
	};
	return { update_id: 1, message };
}

/** Прогнать апдейт через composer и вернуть перехваченные вызовы API. */
async function dispatch(composer: Composer<Context>, text: string): Promise<ApiCall[]> {
	const calls: ApiCall[] = [];
	const ctx = new Context(textUpdate(text), makeApi(calls), BOT_INFO);
	await composer.middleware()(ctx, () => Promise.resolve());
	return calls;
}

function replies(calls: ApiCall[]): unknown[] {
	return calls.filter((c) => c.method === "sendMessage").map((c) => c.payload.text);
}

function conversationFiles(): string[] {
	const dir = join(vault, "conversations");
	return existsSync(dir) ? readdirSync(dir) : [];
}

/** Беседа из четырёх реплик — выше порога min_messages_for_summary. */
function seedConversation(): number {
	const id = memory.ensureActiveConversation();
	memory.saveMessage(id, "user", "как дела с проектом?");
	memory.saveMessage(id, "assistant", "движется, осталась выжимка");
	memory.saveMessage(id, "user", "хорошо");
	memory.saveMessage(id, "assistant", "рада слышать");
	return id;
}

function wrappedAt(conversationId: number): string | null {
	const row = db
		.prepare("SELECT wrapped_at FROM conversations WHERE id = ?")
		.get(conversationId) as { wrapped_at: string | null };
	return row.wrapped_at;
}

function createMockSettingsStore(): SettingsMutator {
	return {
		apply: vi.fn((alias: string, raw: string) => {
			if (alias === "context") {
				if (raw === "25") {
					return "Готово: сколько последних сообщений помнить — теперь 25 сообщений.";
				}
			}
			if (alias === "idle") {
				if (raw === "6h") {
					return "Готово: через сколько тишины сворачивать беседу — теперь 6 ч.";
				}
				if (raw === "5m") {
					throw new Error("«idle» должно быть в диапазоне 10м–24ч");
				}
			}
			throw new Error(`не знаю настройку «${alias}». Доступны: context, idle`);
		}),
		describe: vi.fn(
			() =>
				"Текущие настройки:\n" +
				"• context — 15 сообщений (сколько последних сообщений помнить)\n" +
				"• idle — 4 ч (через сколько тишины сворачивать беседу)\n" +
				"\n" +
				"Изменить: /set context 25 · /set idle 6h",
		),
	};
}

function commands(chat: LLMProvider["chat"], settingsStore?: SettingsMutator): Composer<Context> {
	return makeCommands(
		makeSettings(),
		memory,
		{ chat },
		vaultGit,
		settingsStore || createMockSettingsStore(),
	);
}

describe("/start", () => {
	it("отвечает репликой модели и открывает беседу", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("Приветик! Я тут.");

		const calls = await dispatch(commands(chat), "/start");

		expect(replies(calls)).toEqual(["Приветик! Я тут."]);
		expect(calls.some((c) => c.method === "sendChatAction")).toBe(true);
		expect(memory.getActiveConversationId()).not.toBeNull();
		const [system, messages, tools] = chat.mock.calls[0] ?? [];
		expect(system).toMatch(/^Ты — Юкки\./); // реплика голосом personality
		expect(messages).toEqual([{ role: "user", content: GREETING_INTENT }]);
		expect(tools).toBeUndefined(); // без инструментов: команда в vault не пишет
	});

	it("фолбэк при ошибке LLM", async () => {
		const calls = await dispatch(
			commands(async () => {
				throw new Error("api down");
			}),
			"/start",
		);

		expect(replies(calls)).toEqual(["Привет! Я Pinky. Готов болтать."]);
		expect(memory.getActiveConversationId()).not.toBeNull();
	});

	it("фолбэк при пустом ответе LLM", async () => {
		const calls = await dispatch(
			commands(async () => "   "),
			"/start",
		);

		expect(replies(calls)).toEqual(["Привет! Я Pinky. Готов болтать."]);
	});
});

describe("/end", () => {
	it("сворачивает беседу и отвечает прощанием голосом personality", async () => {
		const conv = seedConversation();
		const chat = vi.fn(async (_system: string, messages: ChatMessage[]) =>
			messages[0]?.content === FAREWELL_INTENT ? "Спокойной ночи!" : "Говорили о проекте.",
		);

		const calls = await dispatch(commands(chat), "/end");

		expect(replies(calls)).toEqual(["Спокойной ночи!"]);
		expect(calls.some((c) => c.method === "sendChatAction")).toBe(true);
		expect(wrappedAt(conv)).not.toBeNull();
		// лог и выжимка на диске, коммит vault сделан
		expect(conversationFiles().sort()).toEqual([
			expect.stringMatching(/-log\.md$/),
			expect.stringMatching(/-summary\.md$/),
		]);
		expect(vaultGit.commitTurn).toHaveBeenCalledWith(expect.stringMatching(/^conversation: /));
		// два вызова: выжимка, затем прощание
		expect(chat).toHaveBeenCalledTimes(2);
	});

	it("фолбэк прощания при ошибке LLM — беседа всё равно свёрнута", async () => {
		const conv = seedConversation();
		const chat = vi.fn(async (_system: string, messages: ChatMessage[]) => {
			if (messages[0]?.content === FAREWELL_INTENT) {
				throw new Error("api down");
			}
			return "Говорили о проекте.";
		});

		const calls = await dispatch(commands(chat), "/end");

		expect(replies(calls)).toEqual(["На сегодня сворачиваюсь. До связи!"]);
		expect(wrappedAt(conv)).not.toBeNull();
	});

	it("без активной беседы не зовёт LLM", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/end");

		expect(replies(calls)).toEqual(["Пока нечего сворачивать."]);
		expect(chat).not.toHaveBeenCalled();
		expect(conversationFiles()).toEqual([]);
	});

	it("пустая беседа: прощания нет, LLM не зовётся", async () => {
		memory.ensureActiveConversation(); // беседа есть, сообщений в ней нет
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/end");

		expect(replies(calls)).toEqual(["Пока нечего сворачивать."]);
		expect(chat).not.toHaveBeenCalled();
		expect(vaultGit.commitTurn).not.toHaveBeenCalled();
	});
});

describe("/set", () => {
	it("без аргументов даёт сводку текущих значений", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set");

		expect(replies(calls)).toEqual([
			"Текущие настройки:\n" +
				"• context — 15 сообщений (сколько последних сообщений помнить)\n" +
				"• idle — 4 ч (через сколько тишины сворачивать беседу)\n" +
				"\n" +
				"Изменить: /set context 25 · /set idle 6h",
		]);
		expect(chat).not.toHaveBeenCalled();
	});

	it("с одним аргументом даёт сводку", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set context");

		expect(replies(calls)).toEqual([
			"Текущие настройки:\n" +
				"• context — 15 сообщений (сколько последних сообщений помнить)\n" +
				"• idle — 4 ч (через сколько тишины сворачивать беседу)\n" +
				"\n" +
				"Изменить: /set context 25 · /set idle 6h",
		]);
		expect(chat).not.toHaveBeenCalled();
	});

	it("context 25 даёт подтверждение и вызывает apply", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set context 25");

		expect(replies(calls)).toEqual([
			"Готово: сколько последних сообщений помнить — теперь 25 сообщений.",
		]);
		expect(settingsStore.apply).toHaveBeenCalledWith("context", "25");
		expect(chat).not.toHaveBeenCalled();
	});

	it("idle 5m даёт ошибку диапазона", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set idle 5m");

		expect(replies(calls)).toEqual(["Не вышло: «idle» должно быть в диапазоне 10м–24ч"]);
		expect(chat).not.toHaveBeenCalled();
	});

	it("неизвестная настройка даёт ошибку", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set verbosity 3");

		expect(replies(calls)).toEqual([
			"Не вышло: не знаю настройку «verbosity». Доступны: context, idle",
		]);
		expect(chat).not.toHaveBeenCalled();
	});

	it("лишние части игнорируются", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set context 25 extra stuff");

		expect(replies(calls)).toEqual([
			"Готово: сколько последних сообщений помнить — теперь 25 сообщений.",
		]);
		expect(settingsStore.apply).toHaveBeenCalledWith("context", "25");
		expect(chat).not.toHaveBeenCalled();
	});

	it("двойной пробел обработан как одиночный (паритет с питоном)", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set  idle 6h");

		expect(replies(calls)).toEqual([
			"Готово: через сколько тишины сворачивать беседу — теперь 6 ч.",
		]);
		expect(settingsStore.apply).toHaveBeenCalledWith("idle", "6h");
		expect(chat).not.toHaveBeenCalled();
	});

	it("не перехватывается catch-all'ом", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");
		const settingsStore = createMockSettingsStore();

		const calls = await dispatch(commands(chat, settingsStore), "/set context 25");

		// Проверяем, что ответ от /set, а не от catch-all
		expect(replies(calls)).not.toEqual(["Не знаю такую команду. /help — список команд."]);
		expect(replies(calls)).toEqual([
			"Готово: сколько последних сообщений помнить — теперь 25 сообщений.",
		]);
	});
});

describe("/help", () => {
	it("отвечает полным списком команд", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/help");

		const reply = replies(calls)[0] as string;
		expect(reply).toContain("Что я умею:");
		expect(reply).toContain("/start — поздороваться и начать беседу");
		expect(reply).toContain("/end — свернуть беседу в выжимку");
		expect(reply).toContain("/set — настройки на лету:");
		expect(reply).toContain("/set context 25 — сколько последних сообщений помнить");
		expect(reply).toContain("/set idle 6h — через сколько тишины сворачивать беседу");
		expect(reply).toContain("/help — этот список");
		expect(reply).toContain("Настройки можно менять и словами — просто попроси.");
		expect(reply).toContain(
			"Частоту проверки тишины менять только через config.yaml + перезапуск.",
		);
		expect(chat).not.toHaveBeenCalled();
	});

	it("не перехватывается catch-all'ом", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/help");

		// Проверяем, что ответ от /help, а не от catch-all
		expect(replies(calls)).not.toEqual(["Не знаю такую команду. /help — список команд."]);
		const reply = replies(calls)[0] as string;
		expect(reply).toContain("Что я умею:");
	});
});

describe("неизвестная команда", () => {
	it("перехватывается подсказкой и не уходит в LLM", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/foo");

		expect(replies(calls)).toEqual(["Не знаю такую команду. /help — список команд."]);
		expect(chat).not.toHaveBeenCalled();
	});

	it("/new больше не поддерживается", async () => {
		const chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("не должно случиться");

		const calls = await dispatch(commands(chat), "/new");

		expect(replies(calls)).toEqual(["Не знаю такую команду. /help — список команд."]);
		expect(memory.getActiveConversationId()).toBeNull(); // беседу не открывает
		expect(chat).not.toHaveBeenCalled();
	});
});
