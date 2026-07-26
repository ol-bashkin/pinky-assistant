import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionConfig } from "../../src/config.js";
import {
	checkWrapDebounce,
	renderTranscript,
	retrySummary,
	type WrapDeps,
	wrapConversation,
} from "../../src/conversation/index.js";
import type { ChatMessage, LLMProvider } from "../../src/llm/types.js";
import type { ConversationMessage } from "../../src/memory/store.js";
import { initVault } from "../../src/vault/init.js";
import { VaultWriter } from "../../src/vault/writer.js";

/** Состояние беседы у фейка — ровно те колонки, которые трогает сворачивание. */
interface FakeConversation {
	messages: ConversationMessage[];
	wrappedAt: string | null;
	logPath: string | null;
	summaryPath: string | null;
	status: string | null;
	attempts: number;
}

/**
 * Фейк памяти: повторяет семантику SQL из src/memory/store.ts (клейм по
 * `wrapped_at IS NULL`, инкремент попыток с переходом в `failed` на потолке),
 * но без SQLite — центр тестируется фейками (docs/architecture.md).
 */
class FakeMemory {
	readonly conversations = new Map<number, FakeConversation>();
	readonly calls: string[] = [];

	seed(id: number, messages: ConversationMessage[], patch: Partial<FakeConversation> = {}): void {
		this.conversations.set(id, {
			messages,
			wrappedAt: null,
			logPath: null,
			summaryPath: null,
			status: null,
			attempts: 0,
			...patch,
		});
	}

	private row(id: number): FakeConversation | undefined {
		return this.conversations.get(id);
	}

	getConversationMessages(id: number): ConversationMessage[] {
		return this.row(id)?.messages ?? [];
	}

	getConversationPaths(
		id: number,
	): { log_path: string | null; summary_path: string | null } | undefined {
		const row = this.row(id);
		return row ? { log_path: row.logPath, summary_path: row.summaryPath } : undefined;
	}

	claimForWrap(id: number): boolean {
		const row = this.row(id);
		if (!row || row.wrappedAt !== null) {
			return false;
		}
		row.wrappedAt = "2026-07-25 15:00:00";
		row.status = "pending";
		this.calls.push(`claim:${id}`);
		return true;
	}

	markLog(id: number, logPath: string): void {
		const row = this.row(id);
		if (row) {
			row.logPath = logPath;
		}
		this.calls.push(`markLog:${id}`);
	}

	markSummaryDone(id: number, summaryPath: string): void {
		const row = this.row(id);
		if (row) {
			row.summaryPath = summaryPath;
			row.status = "done";
		}
		this.calls.push(`markSummaryDone:${id}`);
	}

	markSummaryFailedAttempt(id: number, maxAttempts: number): void {
		const row = this.row(id);
		if (row) {
			row.attempts += 1;
			row.status = row.attempts >= maxAttempts ? "failed" : "pending";
		}
		this.calls.push(`markSummaryFailedAttempt:${id}`);
	}

	markSkipped(id: number): void {
		const row = this.row(id);
		if (row) {
			row.status = "skipped";
		}
		this.calls.push(`markSkipped:${id}`);
	}

	lastWrapAt(): string | null {
		let latest: string | null = null;
		for (const row of this.conversations.values()) {
			if (row.wrappedAt !== null && (latest === null || row.wrappedAt > latest)) {
				latest = row.wrappedAt;
			}
		}
		return latest;
	}

	state(id: number): FakeConversation {
		const row = this.row(id);
		if (!row) {
			throw new Error(`нет беседы ${id}`);
		}
		return row;
	}
}

const SESSION: SessionConfig = {
	idleSeconds: 14400,
	checkIntervalMinutes: 15,
	minMessagesForSummary: 4,
	minWrapIntervalMinutes: 15,
	summaryMaxAttempts: 5,
};

let vault: string;
let memory: FakeMemory;
let chat: ReturnType<typeof vi.fn<LLMProvider["chat"]>>;
let commitTurn: ReturnType<typeof vi.fn<(message: string) => Promise<boolean>>>;

beforeEach(() => {
	vault = mkdtempSync(join(tmpdir(), "pinky-conv-"));
	initVault(vault, "UTC");
	memory = new FakeMemory();
	chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("Выжимка беседы.");
	commitTurn = vi.fn<(message: string) => Promise<boolean>>().mockResolvedValue(true);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(vault, { recursive: true, force: true });
});

/** Падение записи в vault — ENOSPC/EACCES на любом шаге сворачивания. */
function breakWrite(
	method: "saveConversationLog" | "dailyAppend" | "saveConversationSummary",
): void {
	vi.spyOn(VaultWriter.prototype, method).mockImplementation(() => {
		throw new Error("ENOSPC: no space left on device");
	});
}

function makeDeps(overrides: Partial<SessionConfig> = {}, timezone = "UTC"): WrapDeps {
	return {
		settings: {
			vaultPath: vault,
			timezone,
			session: { ...SESSION, ...overrides },
		},
		memory,
		llm: { chat },
		vaultGit: { commitTurn },
	};
}

/** Реплики беседы: created_at — как в БД, «YYYY-MM-DD HH:MM:SS» в UTC. */
function messages(count: number, startedAt = "2026-07-25 11:32:05"): ConversationMessage[] {
	return Array.from({ length: count }, (_, i) => ({
		role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
		content: `реплика ${i + 1}`,
		created_at: i === 0 ? startedAt : "2026-07-25 11:40:00",
	}));
}

function conversationsDir(): string[] {
	const dir = join(vault, "conversations");
	return existsSync(dir) ? readdirSync(dir).sort() : [];
}

describe("renderTranscript", () => {
	it("метит роли и разделяет реплики пустой строкой", () => {
		const rendered = renderTranscript([
			{ role: "user", content: "привет" },
			{ role: "assistant", content: "здравствуй" },
		]);

		expect(rendered).toBe("**Пользователь:** привет\n\n**Ассистент:** здравствуй");
	});

	it("многострочную реплику переносит дословно", () => {
		const rendered = renderTranscript([
			{ role: "user", content: "первая строка\nвторая строка" },
			{ role: "assistant", content: "ответ" },
		]);

		expect(rendered).toBe("**Пользователь:** первая строка\nвторая строка\n\n**Ассистент:** ответ");
	});

	it("неизвестную роль рендерит сырым значением", () => {
		expect(renderTranscript([{ role: "system", content: "тех" }])).toBe("**system:** тех");
	});

	it("пустой список — пустая строка", () => {
		expect(renderTranscript([])).toBe("");
	});
});

describe("wrapConversation", () => {
	it("пустая беседа: false, ни клейма, ни файлов, ни вызова LLM", async () => {
		memory.seed(1, []);

		await expect(wrapConversation(1, makeDeps())).resolves.toBe(false);

		expect(memory.calls).toEqual([]);
		expect(memory.state(1).status).toBeNull();
		expect(conversationsDir()).toEqual([]);
		expect(chat).not.toHaveBeenCalled();
		expect(commitTurn).not.toHaveBeenCalled();
	});

	it("беседа короче порога: транскрипт в daily, skipped, LLM не зовётся", async () => {
		memory.seed(1, messages(2));

		await expect(wrapConversation(1, makeDeps())).resolves.toBe(true);

		expect(chat).not.toHaveBeenCalled();
		expect(conversationsDir()).toEqual([]);
		expect(memory.state(1).status).toBe("skipped");
		expect(memory.state(1).logPath).toBeNull();
		expect(memory.state(1).summaryPath).toBeNull();
		expect(memory.calls).toEqual(["claim:1", "markSkipped:1"]);

		const daily = readdirSync(join(vault, "daily"));
		expect(daily).toHaveLength(1);
		const entry = readFileSync(join(vault, "daily", daily[0] as string), "utf8");
		expect(entry).toContain("**Пользователь:** реплика 1");
		expect(entry).toContain("**Ассистент:** реплика 2");
		expect(commitTurn).toHaveBeenCalledTimes(1);
	});

	it("беседа ровно на пороге сворачивается обычным путём", async () => {
		memory.seed(1, messages(4));

		await expect(wrapConversation(1, makeDeps())).resolves.toBe(true);

		expect(chat).toHaveBeenCalledTimes(1);
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md", "2026-07-25-1132-summary.md"]);
	});

	it("обычное сворачивание: лог + выжимка + done + коммит, LLM без инструментов", async () => {
		memory.seed(7, messages(10));

		await expect(wrapConversation(7, makeDeps())).resolves.toBe(true);

		// системный промпт и транскрипт единственным сообщением, tools не передаются
		expect(chat).toHaveBeenCalledTimes(1);
		const [system, sent, tools] = chat.mock.calls[0] as [string, ChatMessage[], unknown];
		expect(system).toContain("Ты сворачиваешь беседу в краткую выжимку");
		expect(system).toContain("«[записано: …]»");
		expect(sent).toHaveLength(1);
		expect(sent[0]?.role).toBe("user");
		expect(sent[0]?.content).toContain("**Пользователь:** реплика 1");
		expect(tools).toBeUndefined();

		const row = memory.state(7);
		expect(row.status).toBe("done");
		expect(row.logPath).toBe("conversations/2026-07-25-1132-log.md");
		expect(row.summaryPath).toBe("conversations/2026-07-25-1132-summary.md");
		expect(row.attempts).toBe(0);
		// лог помечен до выжимки — порядок пометок из design §6
		expect(memory.calls).toEqual(["claim:7", "markLog:7", "markSummaryDone:7"]);

		const summary = readFileSync(join(vault, row.summaryPath as string), "utf8");
		expect(summary).toContain("type: conversation");
		expect(summary).toContain("Выжимка беседы.");
		expect(summary).toContain("Дословный лог: [[conversations/2026-07-25-1132-log]]");

		expect(commitTurn).toHaveBeenCalledTimes(1);
		expect(commitTurn).toHaveBeenCalledWith("conversation: 2026-07-25-1132");
	});

	it("штамп имени — время начала беседы в таймзоне бота", async () => {
		memory.seed(1, messages(4, "2026-07-25 11:32:05"));

		await wrapConversation(1, makeDeps({}, "Europe/Moscow"));

		expect(conversationsDir()).toEqual(["2026-07-25-1432-log.md", "2026-07-25-1432-summary.md"]);
	});

	it("падение экстракции: лог записан и закоммичен, pending, попытка засчитана", async () => {
		chat.mockRejectedValue(new Error("api down"));
		memory.seed(3, messages(6));

		await expect(wrapConversation(3, makeDeps())).resolves.toBe(true);

		const row = memory.state(3);
		expect(row.status).toBe("pending");
		expect(row.attempts).toBe(1);
		expect(row.logPath).toBe("conversations/2026-07-25-1132-log.md");
		expect(row.summaryPath).toBeNull();
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md"]);
		expect(commitTurn).toHaveBeenCalledTimes(1);
		expect(commitTurn).toHaveBeenCalledWith("conversation: 2026-07-25-1132");
	});

	it("пустой ответ модели — тоже неудачная попытка, пустой заметки не появляется", async () => {
		chat.mockResolvedValue("   ");
		memory.seed(3, messages(6));

		await wrapConversation(3, makeDeps());

		expect(memory.state(3).status).toBe("pending");
		expect(memory.state(3).attempts).toBe(1);
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md"]);
	});

	it("проигравший клейм: ничего не пишет, ошибки не поднимает", async () => {
		memory.seed(5, messages(6), { wrappedAt: "2026-07-25 12:00:00", status: "pending" });

		await expect(wrapConversation(5, makeDeps())).resolves.toBe(false);

		expect(chat).not.toHaveBeenCalled();
		expect(commitTurn).not.toHaveBeenCalled();
		expect(conversationsDir()).toEqual([]);
		expect(memory.calls).toEqual([]);
	});

	it("проигравший клейм на коротышке тоже молчит", async () => {
		memory.seed(5, messages(2), { wrappedAt: "2026-07-25 12:00:00" });

		await expect(wrapConversation(5, makeDeps())).resolves.toBe(false);

		expect(readdirSync(join(vault, "daily"))).toEqual([]);
		expect(memory.calls).toEqual([]);
	});

	it("падение записи лога: попытка израсходована, беседа не вечный кандидат", async () => {
		breakWrite("saveConversationLog");
		memory.seed(3, messages(6));

		// сворачивания не случилось — но клейм отобран, значит счётчик обязан двинуться
		await expect(wrapConversation(3, makeDeps())).resolves.toBe(false);

		const row = memory.state(3);
		expect(row.attempts).toBe(1);
		expect(row.status).toBe("pending");
		expect(row.logPath).toBeNull();
		expect(memory.calls).toEqual(["claim:3", "markSummaryFailedAttempt:3"]);
		expect(chat).not.toHaveBeenCalled(); // до LLM дело не дошло
		expect(commitTurn).not.toHaveBeenCalled();
		expect(conversationsDir()).toEqual([]);
	});

	it("падение записи лога при потолке 1 сразу даёт терминальный failed", async () => {
		breakWrite("saveConversationLog");
		memory.seed(3, messages(6));

		await wrapConversation(3, makeDeps({ summaryMaxAttempts: 1 }));

		expect(memory.state(3).status).toBe("failed");
		expect(memory.state(3).attempts).toBe(1);
	});

	it("падение dailyAppend на коротышке: попытка израсходована, не skipped", async () => {
		breakWrite("dailyAppend");
		memory.seed(1, messages(2));

		await expect(wrapConversation(1, makeDeps())).resolves.toBe(false);

		const row = memory.state(1);
		expect(row.attempts).toBe(1);
		expect(row.status).toBe("pending"); // «skipped» солгал бы: в дневник ничего не легло
		expect(memory.calls).toEqual(["claim:1", "markSummaryFailedAttempt:1"]);
		expect(chat).not.toHaveBeenCalled();
		expect(commitTurn).not.toHaveBeenCalled();
		expect(readdirSync(join(vault, "daily"))).toEqual([]);
	});

	it("падение записи выжимки: лог на месте, попытка израсходована", async () => {
		breakWrite("saveConversationSummary");
		memory.seed(3, messages(6));

		// лог первичен: он записан и закоммичен, поэтому проход считается выполненным
		await expect(wrapConversation(3, makeDeps())).resolves.toBe(true);

		const row = memory.state(3);
		expect(row.attempts).toBe(1);
		expect(row.status).toBe("pending");
		expect(row.logPath).toBe("conversations/2026-07-25-1132-log.md");
		expect(row.summaryPath).toBeNull();
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md"]);
		expect(commitTurn).toHaveBeenCalledTimes(1);
	});

	it("падение коммита не отменяет пометок и не роняет проход", async () => {
		commitTurn.mockRejectedValue(new Error("git down"));
		memory.seed(9, messages(6));

		await expect(wrapConversation(9, makeDeps())).resolves.toBe(true);

		const row = memory.state(9);
		expect(row.status).toBe("done");
		expect(row.logPath).not.toBeNull();
		expect(row.summaryPath).not.toBeNull();
		// файлы остались на диске — их подберёт следующий `git add -A`
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md", "2026-07-25-1132-summary.md"]);
	});
});

describe("retrySummary", () => {
	it("дописывает выжимку рядом с существующим логом и не трогает лог", async () => {
		chat.mockRejectedValueOnce(new Error("api down"));
		memory.seed(4, messages(6));
		await wrapConversation(4, makeDeps());

		const logRel = memory.state(4).logPath as string;
		const logBefore = readFileSync(join(vault, logRel), "utf8");
		commitTurn.mockClear();

		await expect(retrySummary(4, makeDeps())).resolves.toBe(true);

		const row = memory.state(4);
		expect(row.status).toBe("done");
		expect(row.logPath).toBe(logRel); // лог не переписан и не переехал
		expect(readFileSync(join(vault, logRel), "utf8")).toBe(logBefore);
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md", "2026-07-25-1132-summary.md"]);

		const summary = readFileSync(join(vault, row.summaryPath as string), "utf8");
		expect(summary).toContain("Дословный лог: [[conversations/2026-07-25-1132-log]]");
		expect(commitTurn).toHaveBeenCalledTimes(1);
		expect(commitTurn).toHaveBeenCalledWith("conversation: 2026-07-25-1132");
	});

	it("попытки растут, на потолке беседа уходит в failed", async () => {
		chat.mockRejectedValue(new Error("api down"));
		const deps = makeDeps({ summaryMaxAttempts: 3 });
		memory.seed(2, messages(6));

		await wrapConversation(2, deps);
		expect(memory.state(2).attempts).toBe(1);
		expect(memory.state(2).status).toBe("pending");

		await expect(retrySummary(2, deps)).resolves.toBe(false);
		expect(memory.state(2).attempts).toBe(2);
		expect(memory.state(2).status).toBe("pending");

		await retrySummary(2, deps);
		expect(memory.state(2).attempts).toBe(3);
		expect(memory.state(2).status).toBe("failed");

		// лог всё это время один и на месте, выжимки нет
		expect(conversationsDir()).toEqual(["2026-07-25-1132-log.md"]);
	});

	it("неудачный ретрай ничего не коммитит — на диске ничего нового", async () => {
		chat.mockRejectedValue(new Error("api down"));
		memory.seed(2, messages(6));
		await wrapConversation(2, makeDeps());
		commitTurn.mockClear();

		await retrySummary(2, makeDeps());

		expect(commitTurn).not.toHaveBeenCalled();
	});

	it("pending без log_path тратит попытку и на потолке уходит в failed", async () => {
		const deps = makeDeps({ summaryMaxAttempts: 2 });
		memory.seed(6, messages(6), { wrappedAt: "2026-07-25 12:00:00", status: "pending" });

		await expect(retrySummary(6, deps)).resolves.toBe(false);
		expect(memory.state(6).attempts).toBe(1);
		expect(memory.state(6).status).toBe("pending");

		await expect(retrySummary(6, deps)).resolves.toBe(false);
		expect(memory.state(6).attempts).toBe(2);
		expect(memory.state(6).status).toBe("failed"); // терминальное состояние достигнуто

		expect(chat).not.toHaveBeenCalled(); // выжимку прикреплять не к чему
		expect(conversationsDir()).toEqual([]);
	});

	it("беседа с упавшей записью лога сходится к failed в пределах потолка", async () => {
		const deps = makeDeps({ summaryMaxAttempts: 2 });
		breakWrite("saveConversationLog");
		memory.seed(3, messages(6));

		await wrapConversation(3, deps); // клейм отобран, лог не записан
		vi.restoreAllMocks();

		// дальше беседу видит только ретрай (клейм занят) — и он доводит её до конца
		await retrySummary(3, deps);

		expect(memory.state(3).attempts).toBe(2);
		expect(memory.state(3).status).toBe("failed");
	});

	it("пустая беседа ретраю не подлежит и счётчик не двигает", async () => {
		memory.seed(8, []);

		await expect(retrySummary(8, makeDeps())).resolves.toBe(false);
		expect(chat).not.toHaveBeenCalled();
		// незаклеймленную беседу нельзя делать кандидатом: markSummaryFailedAttempt
		// выставил бы ей pending из ничего
		expect(memory.state(8).attempts).toBe(0);
		expect(memory.state(8).status).toBeNull();
	});
});

describe("checkWrapDebounce", () => {
	const now = new Date("2026-07-25T12:00:00Z");

	it("сворачиваний ещё не было — пускает", () => {
		expect(checkWrapDebounce(makeDeps(), now)).toEqual({ allowed: true });
	});

	it("предыдущее сворачивание свежее интервала — отказ с причиной", () => {
		memory.seed(1, messages(6), { wrappedAt: "2026-07-25 11:50:00" });

		const verdict = checkWrapDebounce(makeDeps(), now);

		expect(verdict.allowed).toBe(false);
		expect(verdict.reason).toContain("10 мин назад");
		expect(verdict.reason).toContain("15 мин");
	});

	it("интервал прошёл — пускает", () => {
		memory.seed(1, messages(6), { wrappedAt: "2026-07-25 11:40:00" });

		expect(checkWrapDebounce(makeDeps(), now)).toEqual({ allowed: true });
	});

	it("порог интервала берётся из конфига", () => {
		memory.seed(1, messages(6), { wrappedAt: "2026-07-25 11:40:00" });

		const verdict = checkWrapDebounce(makeDeps({ minWrapIntervalMinutes: 60 }), now);

		expect(verdict.allowed).toBe(false);
		expect(verdict.reason).toContain("60 мин");
	});
});
