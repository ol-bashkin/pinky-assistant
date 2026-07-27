import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionConfig } from "../../src/config.js";
import type { LLMProvider } from "../../src/llm/types.js";
import type { ConversationMessage } from "../../src/memory/store.js";
import { type ReaperDeps, runIdleReaper } from "../../src/scheduler/reaper.js";
import type { SettingsReader, TunableKey } from "../../src/settings-store.js";
import { initVault } from "../../src/vault/init.js";

/** Состояние беседы у фейка. */
interface FakeConversation {
	messages: ConversationMessage[];
	endedAt: string | null;
	wrappedAt: string | null;
	logPath: string | null;
	summaryPath: string | null;
	status: string | null;
	attempts: number;
	lastMessageAt: string | null;
}

/**
 * Фейк памяти для тестов реапера: методы работают как в SQL.
 */
class FakeReaperMemory {
	readonly conversations = new Map<number, FakeConversation>();
	readonly wrapCalls: string[] = [];
	/** Текущее время для расчета idle (может переопределяться в тестах). */
	testNow = new Date();

	seed(id: number, messages: ConversationMessage[], patch: Partial<FakeConversation> = {}): void {
		this.conversations.set(id, {
			messages,
			endedAt: null,
			wrappedAt: null,
			logPath: null,
			summaryPath: null,
			status: null,
			attempts: 0,
			lastMessageAt: messages.at(-1)?.created_at ?? null,
			...patch,
		});
	}

	private row(id: number): FakeConversation | undefined {
		return this.conversations.get(id);
	}

	/**
	 * Кандидаты на сворачивание: не свёрнуты, имеют сообщения,
	 * закрыты или молчат дольше idle_seconds.
	 */
	findConversationsToWrap(idleSeconds: number): Array<{ id: number; last_message_at: string }> {
		const candidates: Array<{ id: number; last_message_at: string }> = [];
		for (const [id, row] of this.conversations) {
			if (row.wrappedAt === null && row.lastMessageAt !== null) {
				const isClosed = row.endedAt !== null;
				const lastMsgDate = new Date(`${row.lastMessageAt.replace(" ", "T")}Z`);
				const isIdle = (this.testNow.getTime() - lastMsgDate.getTime()) / 1000 > idleSeconds;
				if (isClosed || isIdle) {
					candidates.push({ id, last_message_at: row.lastMessageAt });
				}
			}
		}
		return candidates.sort((a, b) => a.id - b.id);
	}

	/**
	 * Кандидаты на ретрай: статус pending, попытки < maxAttempts.
	 */
	findPendingSummaries(maxAttempts: number): Array<{ id: number; summary_attempts: number }> {
		const candidates: Array<{ id: number; summary_attempts: number }> = [];
		for (const [id, row] of this.conversations) {
			if (row.status === "pending" && row.attempts < maxAttempts) {
				candidates.push({ id, summary_attempts: row.attempts });
			}
		}
		return candidates.sort((a, b) => a.id - b.id);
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
		row.endedAt = row.endedAt ?? "2026-07-25 15:00:00";
		row.status = "pending";
		this.wrapCalls.push(`claim:${id}`);
		return true;
	}

	markLog(id: number, logPath: string): void {
		const row = this.row(id);
		if (row) {
			row.logPath = logPath;
		}
		this.wrapCalls.push(`markLog:${id}`);
	}

	markSummaryDone(id: number, summaryPath: string): void {
		const row = this.row(id);
		if (row) {
			row.summaryPath = summaryPath;
			row.status = "done";
		}
		this.wrapCalls.push(`markSummaryDone:${id}`);
	}

	markSummaryFailedAttempt(id: number, maxAttempts: number): void {
		const row = this.row(id);
		if (row) {
			row.attempts += 1;
			row.status = row.attempts >= maxAttempts ? "failed" : "pending";
		}
		this.wrapCalls.push(`markSummaryFailedAttempt:${id}`);
	}

	markSkipped(id: number): void {
		const row = this.row(id);
		if (row) {
			row.status = "skipped";
		}
		this.wrapCalls.push(`markSkipped:${id}`);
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
let memory: FakeReaperMemory;
let chat: ReturnType<typeof vi.fn<LLMProvider["chat"]>>;
let commitTurn: ReturnType<typeof vi.fn<(message: string) => Promise<boolean>>>;

beforeEach(() => {
	vault = mkdtempSync(join(tmpdir(), "pinky-reaper-"));
	initVault(vault, "UTC");
	memory = new FakeReaperMemory();
	chat = vi.fn<LLMProvider["chat"]>().mockResolvedValue("Выжимка беседы.");
	commitTurn = vi.fn<(message: string) => Promise<boolean>>().mockResolvedValue(true);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(vault, { recursive: true, force: true });
});

function makeDeps(
	overrides: Partial<SessionConfig> = {},
	tunableOverrides: Partial<Record<TunableKey, number>> = {},
): ReaperDeps {
	const fakeSettingsStore: SettingsReader = {
		getEffective: (key: TunableKey) => {
			const override = tunableOverrides[key];
			if (override !== undefined) {
				return override;
			}
			// Дефолты из config
			if (key === "session_idle_seconds") {
				return SESSION.idleSeconds;
			}
			throw new Error(`неизвестный ключ: ${key}`);
		},
	};

	return {
		settings: {
			vaultPath: vault,
			timezone: "UTC",
			session: { ...SESSION, ...overrides },
		},
		memory,
		llm: { chat },
		vaultGit: { commitTurn },
		settingsStore: fakeSettingsStore,
	};
}

function messages(count: number, lastMessageAt?: string): ConversationMessage[] {
	return Array.from({ length: count }, (_, i) => ({
		role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
		content: `реплика ${i + 1}`,
		created_at: i === 0 ? "2026-07-25 11:32:05" : (lastMessageAt ?? "2026-07-25 11:40:00"),
	}));
}

describe("runIdleReaper", () => {
	it("затихшая беседа свёртывается", async () => {
		// Беседа, последнее сообщение 2 дня назад (> 14400 секунд = 4 часа)
		const oldTime = "2026-07-23 11:00:00";
		memory.seed(1, messages(5, oldTime));
		memory.testNow = new Date("2026-07-25T15:00:00Z");
		const deps = makeDeps({ idleSeconds: 86400 }); // 1 день

		await runIdleReaper(deps);

		expect(memory.state(1).wrappedAt).not.toBeNull();
		expect(memory.state(1).status).not.toBeNull();
		expect(memory.wrapCalls).toContain("claim:1");
	});

	it("живая беседа не трогается", async () => {
		// Последнее сообщение 10 минут назад (< 14400 секунд = 4 часа)
		const recentTime = "2026-07-25 14:50:00";
		memory.seed(1, messages(5, recentTime));
		memory.testNow = new Date("2026-07-25T15:00:00Z");
		const deps = makeDeps({ idleSeconds: 14400 }); // 4 часа

		await runIdleReaper(deps);

		expect(memory.state(1).wrappedAt).toBeNull();
		expect(memory.wrapCalls).not.toContain("claim:1");
	});

	it("закрытая, но не свёрнутая, беседа свёртывается", async () => {
		// Беседа закрыта, но не свёрнута — независимо от времени
		memory.seed(1, messages(5), { endedAt: "2026-07-25 14:00:00" });
		const deps = makeDeps();

		await runIdleReaper(deps);

		expect(memory.state(1).wrappedAt).not.toBeNull();
		expect(memory.wrapCalls).toContain("claim:1");
	});

	it("пустая беседа пропускается", async () => {
		// Беседа без сообщений вообще не войдёт в кандидаты
		memory.seed(1, []);
		const deps = makeDeps();

		await runIdleReaper(deps);

		expect(memory.state(1).wrappedAt).toBeNull();
		expect(memory.wrapCalls).not.toContain("claim:1");
	});

	it("падение на одной беседе не мешает остальным", async () => {
		// Две беседы: первая падает на wrap, вторая успешна
		const oldTime = "2026-07-23 11:00:00";
		memory.seed(1, messages(5, oldTime));
		memory.seed(2, messages(5, oldTime));
		memory.testNow = new Date("2026-07-25T15:00:00Z");
		const deps = makeDeps({ idleSeconds: 86400 });

		// Заставим LLM упасть для беседы 1
		let callCount = 0;
		deps.llm.chat = vi.fn(async (_prompt: string, _messages: unknown[]) => {
			callCount += 1;
			if (callCount === 1) {
				throw new Error("LLM error for conversation 1");
			}
			return "Выжимка беседы.";
		});

		await runIdleReaper(deps);

		// Несмотря на падение беседы 1, беседа 2 должна быть обработана
		expect(memory.wrapCalls.filter((c) => c.includes("claim"))).toContain("claim:2");
		// Беседа 1 должна потратить попытку
		expect(memory.state(1).attempts).toBeGreaterThan(0);
	});

	it("pending беседа идёт в ретрай", async () => {
		// Беседа уже в статусе pending
		const msgs = messages(5);
		memory.seed(1, msgs, {
			wrappedAt: "2026-07-25 14:00:00",
			logPath: "conversations/2026-07-25-1132-log.md",
			status: "pending",
			attempts: 1,
		});
		const deps = makeDeps();

		await runIdleReaper(deps);

		// Ретрай должен произойти
		expect(memory.wrapCalls.filter((c) => c.includes("markSummary"))).toHaveLength(1);
	});

	it("failed беседа не берётся в ретрай", async () => {
		// Беседа уже исчерпала попытки
		memory.seed(1, messages(5), {
			wrappedAt: "2026-07-25 14:00:00",
			logPath: "conversations/2026-07-25-1132-log.md",
			status: "failed",
			attempts: 5,
		});
		const deps = makeDeps({ summaryMaxAttempts: 5 });

		await runIdleReaper(deps);

		// failed беседа не ретраится
		expect(memory.wrapCalls).toHaveLength(0);
	});

	it("skipped беседа игнорируется", async () => {
		// Беседа короче порога
		memory.seed(1, messages(2), {
			wrappedAt: "2026-07-25 14:00:00",
			status: "skipped",
		});
		const deps = makeDeps();

		await runIdleReaper(deps);

		// skipped беседа не ретраится
		expect(memory.wrapCalls).toHaveLength(0);
	});

	it("в Telegram ничего не отправляется", async () => {
		// Структурно реапер не имеет доступа к telegram API (design §3)
		const oldTime = "2026-07-23 11:00:00";
		memory.seed(1, messages(5, oldTime));
		memory.testNow = new Date("2026-07-25T15:00:00Z");
		const deps = makeDeps({ idleSeconds: 86400 });

		await runIdleReaper(deps);

		// Беседа свёртывается (значит, функционал работает), но молча
		expect(memory.state(1).wrappedAt).not.toBeNull();
	});

	it("один проход обрабатывает wrap и retry отдельно", async () => {
		// Одна беседа для wrap, одна для retry
		const oldTime = "2026-07-23 11:00:00";
		memory.seed(1, messages(5, oldTime));
		memory.seed(2, messages(5), {
			wrappedAt: "2026-07-25 14:00:00",
			logPath: "conversations/2026-07-25-1132-log.md",
			status: "pending",
			attempts: 1,
		});
		memory.testNow = new Date("2026-07-25T15:00:00Z");
		const deps = makeDeps({ idleSeconds: 86400 });

		await runIdleReaper(deps);

		// Обе должны быть обработаны в одном проходе
		expect(memory.wrapCalls.filter((c) => c.startsWith("claim"))).toContain("claim:1");
		expect(memory.wrapCalls.length).toBeGreaterThan(0);
	});

	it("оверрайд порога меняет состав кандидатов", async () => {
		// Беседа молчит 6 часов (21600 секунд)
		// Без оверрайда (дефолт 4 часа = 14400 сек) — кандидат
		// С оверрайдом 12 часов (43200 сек) — не кандидат
		const sixHoursAgo = "2026-07-25 09:00:00"; // текущее время 15:00
		memory.seed(1, messages(5, sixHoursAgo));
		memory.testNow = new Date("2026-07-25T15:00:00Z");

		// Первый проход: дефолт 14400 секунд (4 часа) — 6 часов > 4 часа → кандидат
		const deps1 = makeDeps();
		await runIdleReaper(deps1);
		expect(memory.state(1).wrappedAt).not.toBeNull();

		// Сбросим состояние беседы
		memory.seed(2, messages(5, sixHoursAgo));
		memory.testNow = new Date("2026-07-25T15:00:00Z");

		// Второй проход: оверрайд 43200 секунд (12 часов) — 6 часов < 12 часов → не кандидат
		const deps2 = makeDeps({}, { session_idle_seconds: 43200 });
		await runIdleReaper(deps2);
		expect(memory.state(2).wrappedAt).toBeNull();
	});

	it("порог перечитывается на каждом проходе", async () => {
		// Беседа молчит 2 часа (7200 секунд)
		// Первый проход: читаем 14400 (4 ч) → не кандидат
		// Второй проход: читаем 3600 (1 ч) → кандидат
		const twoHoursAgo = "2026-07-25 13:00:00"; // текущее время 15:00
		memory.seed(1, messages(5, twoHoursAgo));
		memory.testNow = new Date("2026-07-25T15:00:00Z");

		// Первый проход с дефолтом 14400 (4 часа)
		const deps1 = makeDeps();
		await runIdleReaper(deps1);
		expect(memory.state(1).wrappedAt).toBeNull();

		// Второй проход с новым значением 3600 (1 час)
		// Фейковый стор будет возвращать разное значение
		let callCount = 0;
		const fakeStore: SettingsReader = {
			getEffective: (_key: TunableKey) => {
				callCount += 1;
				if (callCount === 1) {
					return 3600; // 1 час
				}
				// если будет вызвано ещё раз — вернуть 86400 (не кандидат)
				return 86400;
			},
		};

		const deps2: ReaperDeps = {
			settings: {
				vaultPath: vault,
				timezone: "UTC",
				session: SESSION,
			},
			memory,
			llm: { chat },
			vaultGit: { commitTurn },
			settingsStore: fakeStore,
		};

		await runIdleReaper(deps2);
		// 2 часа > 1 часа → кандидат
		expect(memory.state(1).wrappedAt).not.toBeNull();
	});
});
