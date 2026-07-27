import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionConfig } from "../../src/config.js";
import { initializeScheduler } from "../../src/scheduler/index.js";
import type { ReaperDeps, ReaperMemory } from "../../src/scheduler/reaper.js";
import type { SettingsReader, TunableKey } from "../../src/settings-store.js";

// Реапер подменяется целиком: здесь проверяется не он (это tests/unit/reaper.test.ts),
// а обвязка планировщика — расписание, защита от наложения, остановка.
const { runIdleReaper } = vi.hoisted(() => ({ runIdleReaper: vi.fn<() => Promise<void>>() }));
vi.mock("../../src/scheduler/reaper.js", () => ({ runIdleReaper }));

vi.mock("../../src/logger.js", () => {
	const log = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
		child: vi.fn(),
	};
	log.child.mockReturnValue(log);
	return { logger: log };
});

const SESSION: SessionConfig = {
	idleSeconds: 14400,
	// период 1 минута: паттерн croner `*/1 * * * *`, тик ровно на границе минуты
	checkIntervalMinutes: 1,
	minMessagesForSummary: 4,
	minWrapIntervalMinutes: 15,
	summaryMaxAttempts: 5,
};

/** Чуть больше минуты — гарантированно перешагивает границу тика. */
const TICK_MS = 61_000;

function makeDeps(): ReaperDeps {
	const fakeSettingsStore: SettingsReader = {
		getEffective: (key: TunableKey) => {
			if (key === "session_idle_seconds") {
				return SESSION.idleSeconds;
			}
			throw new Error(`неизвестный ключ: ${key}`);
		},
	};

	return {
		settings: { session: SESSION, vaultPath: "/vault", timezone: "UTC" },
		// реапер замокан и до зависимостей не доходит — им достаточно быть формой
		memory: {} as ReaperMemory,
		llm: { chat: vi.fn() },
		vaultGit: { commitTurn: vi.fn() },
		settingsStore: fakeSettingsStore,
	};
}

/** Остановки собираются здесь: незакрытая croner-задача переживёт тест. */
let stops: Array<() => void>;

beforeEach(() => {
	stops = [];
	runIdleReaper.mockReset();
	runIdleReaper.mockResolvedValue(undefined);
	vi.useFakeTimers();
	// croner считает следующий запуск от `new Date()`, поэтому время фиксируем:
	// ровно на границе минуты следующий тик наступает через 60 с
	vi.setSystemTime(new Date("2026-07-25T10:00:00Z"));
});

afterEach(() => {
	for (const stop of stops) {
		stop();
	}
	vi.useRealTimers();
});

async function start(): Promise<() => void> {
	const stop = await initializeScheduler(makeDeps());
	stops.push(stop);
	return stop;
}

describe("initializeScheduler", () => {
	it("прогоняет реапер один раз синхронно при старте", async () => {
		await start();

		expect(runIdleReaper).toHaveBeenCalledTimes(1);
	});

	it("падение стартового прохода не мешает планировщику подняться", async () => {
		runIdleReaper.mockRejectedValueOnce(new Error("реапер упал на старте"));

		// сам факт, что промис резолвится, и есть «бот поднялся»
		await start();

		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(2);
	});

	it("периодический запуск: следующий проход через check_interval_minutes", async () => {
		await start();
		expect(runIdleReaper).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(3);
	});

	it("проход длиннее интервала: тик пропускается, наложения нет", async () => {
		let release: (() => void) | undefined;
		// стартовый проход отпускаем сразу, следующий — подвешиваем
		runIdleReaper.mockResolvedValueOnce(undefined);
		runIdleReaper.mockImplementation(
			() =>
				new Promise<void>((resolve) => {
					release = resolve;
				}),
		);

		await start();
		expect(runIdleReaper).toHaveBeenCalledTimes(1);

		// второй проход стартовал и повис
		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(2);

		// два тика поверх незакончившегося прохода — новых вызовов быть не должно
		await vi.advanceTimersByTimeAsync(TICK_MS);
		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(2);

		// проход отпустили — расписание живо, следующий тик срабатывает
		release?.();
		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(3);
	});

	it("падение периодического прохода не убивает расписание", async () => {
		await start();
		runIdleReaper.mockRejectedValueOnce(new Error("реапер упал в цикле"));

		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(TICK_MS);
		expect(runIdleReaper).toHaveBeenCalledTimes(3);
	});

	it("остановка при shutdown: проходов больше нет и таймеры не висят", async () => {
		const stop = await start();
		expect(runIdleReaper).toHaveBeenCalledTimes(1);

		stop();

		await vi.advanceTimersByTimeAsync(TICK_MS * 5);
		expect(runIdleReaper).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});
});
