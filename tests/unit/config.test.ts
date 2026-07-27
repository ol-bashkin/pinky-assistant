import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSettings, resolvePaths } from "../../src/config.js";

let dir: string;

function writeConfig(content: string): string {
	const path = join(dir, "config.yaml");
	writeFileSync(path, content, "utf8");
	return path;
}

const MISSING = join("nonexistent", "personality.md");

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pinky-config-"));
	vi.stubEnv("TELEGRAM_TOKEN", "tg-token");
	vi.stubEnv("ANTHROPIC_API_KEY", "api-key");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

describe("loadSettings", () => {
	it("читает полный конфиг", () => {
		const path = writeConfig(
			[
				"owner_id: 123456789",
				'bot_name: "Юкки"',
				'vault_path: "/custom-vault"',
				"llm:",
				"  model: claude-opus-4-8",
				"  max_context_messages: 30",
				"  max_tokens: 2048",
			].join("\n"),
		);
		const personalityPath = join(dir, "personality.md");
		writeFileSync(personalityPath, "Ты — Юкки.", "utf8");

		const s = loadSettings(path, personalityPath);
		expect(s.ownerId).toBe(123456789);
		expect(s.botName).toBe("Юкки");
		expect(s.vaultPath).toBe("/custom-vault");
		expect(s.llm).toEqual({
			model: "claude-opus-4-8",
			maxContextMessages: 30,
			maxTokens: 2048,
		});
		expect(s.personality).toBe("Ты — Юкки.");
		expect(s.telegramToken).toBe("tg-token");
		expect(s.anthropicApiKey).toBe("api-key");
	});

	it("подставляет дефолты для необязательных полей", () => {
		const s = loadSettings(writeConfig("owner_id: 1"), MISSING);
		expect(s.botName).toBe("Pinky");
		expect(s.vaultPath).toBe("/vault");
		expect(s.timezone).toBe("UTC");
		expect(s.llm).toEqual({
			model: "claude-sonnet-4-6",
			maxContextMessages: 15,
			maxTokens: 4096,
		});
		expect(s.vault).toEqual({ pullIntervalSeconds: 300 });
		expect(s.personality).toBe("");
	});

	it("пустая секция llm: даёт дефолты, а не падение", () => {
		const s = loadSettings(writeConfig("owner_id: 1\nllm:"), MISSING);
		expect(s.llm.model).toBe("claude-sonnet-4-6");
	});

	it("читает timezone и vault.pull_interval_seconds", () => {
		const s = loadSettings(
			writeConfig(
				["owner_id: 1", "timezone: Europe/Moscow", "vault:", "  pull_interval_seconds: 60"].join(
					"\n",
				),
			),
			MISSING,
		);
		expect(s.timezone).toBe("Europe/Moscow");
		expect(s.vault).toEqual({ pullIntervalSeconds: 60 });
	});

	it("пустая секция vault: даёт дефолты, а не падение", () => {
		const s = loadSettings(writeConfig("owner_id: 1\nvault:"), MISSING);
		expect(s.vault.pullIntervalSeconds).toBe(300);
	});

	it("дефолты session при отсутствующей секции", () => {
		const s = loadSettings(writeConfig("owner_id: 1"), MISSING);
		expect(s.session).toEqual({
			idleSeconds: 14400,
			checkIntervalMinutes: 15,
			minMessagesForSummary: 4,
			minWrapIntervalMinutes: 15,
			summaryMaxAttempts: 5,
		});
	});

	it("пустая секция session: даёт дефолты, а не падение", () => {
		const s = loadSettings(writeConfig("owner_id: 1\nsession:"), MISSING);
		expect(s.session).toEqual({
			idleSeconds: 14400,
			checkIntervalMinutes: 15,
			minMessagesForSummary: 4,
			minWrapIntervalMinutes: 15,
			summaryMaxAttempts: 5,
		});
	});

	it("читает session с некоторыми заданными ключами", () => {
		const path = writeConfig(
			["owner_id: 1", "session:", "  idle_seconds: 3600", "  min_messages_for_summary: 2"].join(
				"\n",
			),
		);
		const s = loadSettings(path, MISSING);
		expect(s.session.idleSeconds).toBe(3600);
		expect(s.session.checkIntervalMinutes).toBe(15); // дефолт
		expect(s.session.minMessagesForSummary).toBe(2);
		expect(s.session.minWrapIntervalMinutes).toBe(15); // дефолт
		expect(s.session.summaryMaxAttempts).toBe(5); // дефолт
	});

	it("падает на нулевом значении session.idle_seconds", () => {
		const path = writeConfig("owner_id: 1\nsession:\n  idle_seconds: 0");
		expect(() => loadSettings(path, MISSING)).toThrow(/idle_seconds/);
		expect(() => loadSettings(path, MISSING)).toThrow(path);
	});

	it("падает на отрицательном значении session.check_interval_minutes", () => {
		const path = writeConfig("owner_id: 1\nsession:\n  check_interval_minutes: -1");
		expect(() => loadSettings(path, MISSING)).toThrow(/check_interval_minutes/);
		expect(() => loadSettings(path, MISSING)).toThrow(path);
	});

	it("принимает session.check_interval_minutes равное 60 (максимальное значение)", () => {
		const s = loadSettings(
			writeConfig("owner_id: 1\nsession:\n  check_interval_minutes: 60"),
			MISSING,
		);
		expect(s.session.checkIntervalMinutes).toBe(60);
	});

	it("падает на session.check_interval_minutes равном 61 (свыше максимума)", () => {
		const path = writeConfig("owner_id: 1\nsession:\n  check_interval_minutes: 61");
		expect(() => loadSettings(path, MISSING)).toThrow(/check_interval_minutes/);
		expect(() => loadSettings(path, MISSING)).toThrow(path);
		expect(() => loadSettings(path, MISSING)).toThrow(/60/);
	});

	it("падает на строке в session.min_messages_for_summary", () => {
		const path = writeConfig('owner_id: 1\nsession:\n  min_messages_for_summary: "abc"');
		expect(() => loadSettings(path, MISSING)).toThrow(/min_messages_for_summary/);
		expect(() => loadSettings(path, MISSING)).toThrow(path);
	});

	it("падает на невалидной timezone с полем и файлом в ошибке", () => {
		const path = writeConfig("owner_id: 1\ntimezone: Mars/Olympus");
		expect(() => loadSettings(path, MISSING)).toThrow(/timezone: .*IANA/);
		expect(() => loadSettings(path, MISSING)).toThrow(path);
	});

	it("owner_id строкой приводится к числу", () => {
		const s = loadSettings(writeConfig('owner_id: "42"'), MISSING);
		expect(s.ownerId).toBe(42);
	});

	it("падает без owner_id с внятной ошибкой", () => {
		expect(() => loadSettings(writeConfig("bot_name: X"), MISSING)).toThrow(
			/нет owner_id.*@userinfobot/s,
		);
	});

	it("падает на нечисловом owner_id", () => {
		expect(() => loadSettings(writeConfig('owner_id: "abc"'), MISSING)).toThrow(
			/owner_id .* должен быть числом.*"abc"/,
		);
	});

	it("падает на пустом YAML", () => {
		expect(() => loadSettings(writeConfig(""), MISSING)).toThrow(
			/пуст или не является YAML-словарём/,
		);
	});

	it("терпит BOM в конфиге и personality", () => {
		const path = writeConfig("\uFEFFowner_id: 7");
		const personalityPath = join(dir, "personality.md");
		writeFileSync(personalityPath, "\uFEFFХарактер.", "utf8");
		const s = loadSettings(path, personalityPath);
		expect(s.ownerId).toBe(7);
		expect(s.personality).toBe("Характер.");
	});

	it("падает без TELEGRAM_TOKEN", () => {
		vi.stubEnv("TELEGRAM_TOKEN", "");
		expect(() => loadSettings(writeConfig("owner_id: 1"), MISSING)).toThrow(/TELEGRAM_TOKEN/);
	});
});

describe("resolvePaths", () => {
	it("контейнерные дефолты без PINKY_*", () => {
		vi.stubEnv("PINKY_DB_PATH", "");
		expect(resolvePaths().configPath).toBe("/app/config.yaml");
	});

	it("PINKY_* переопределяют пути", () => {
		vi.stubEnv("PINKY_DB_PATH", "./local/memory.db");
		vi.stubEnv("PINKY_CONFIG_PATH", "./local/config.yaml");
		vi.stubEnv("PINKY_PERSONALITY_PATH", "./local/personality.md");
		expect(resolvePaths()).toEqual({
			dbPath: "./local/memory.db",
			configPath: "./local/config.yaml",
			personalityPath: "./local/personality.md",
		});
	});
});
