import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Settings } from "../../src/config.js";
import { buildSystemPrompt } from "../../src/prompt.js";

let vault: string;

beforeEach(() => {
	vault = mkdtempSync(join(tmpdir(), "pinky-prompt-"));
});

afterEach(() => {
	rmSync(vault, { recursive: true, force: true });
});

function makeSettings(personality = "Ты — Юкки."): Settings {
	return {
		telegramToken: "t",
		anthropicApiKey: "k",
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
		personality,
	};
}

const DATE_LINE = /^Сейчас \d{4}-\d{2}-\d{2} \d{2}:\d{2}, [A-Z][a-z]+\.$/;

describe("buildSystemPrompt", () => {
	it("собирает полный порядок: personality, дата, профиль, правила tools", () => {
		writeFileSync(join(vault, "_profile.md"), "Владелец: Олег", "utf8");

		const prompt = buildSystemPrompt(makeSettings());
		const parts = prompt.split("\n\n");

		// TOOL_USAGE_RULES содержит \n\n внутри (разделение абзацев), так что parts будет 5
		expect(parts).toHaveLength(5);
		expect(parts[0]).toBe("Ты — Юкки.");
		expect(parts[1]).toMatch(DATE_LINE);
		expect(parts[2]).toBe("Профиль владельца:\nВладелец: Олег");
		// Правила tools разбиты на два абзаца из-за \n\n внутри TOOL_USAGE_RULES
		expect(parts[3]).toMatch(/^Как работать с записью \(create_note, daily_append, save_media\)/);
		expect(parts[3]).toContain("«[записано: …]»");
		expect(parts[4]).toMatch(/^end_conversation/);
		expect(parts[4]).toContain("явного завершения беседы");
		// Проверяем, что оба абзаца есть в полном промпте
		expect(prompt).toContain("Как работать с записью");
		expect(prompt).toContain("end_conversation");
	});

	it("пропускает блок профиля, когда _profile.md нет", () => {
		const parts = buildSystemPrompt(makeSettings()).split("\n\n");

		// parts: personality, date, rules-1, rules-2 = 4 (из-за \n\n внутри TOOL_USAGE_RULES)
		expect(parts).toHaveLength(4);
		expect(parts[0]).toBe("Ты — Юкки.");
		expect(parts[1]).toMatch(DATE_LINE);
		expect(parts[2]).toMatch(/^Как работать с записью/);
		expect(parts[3]).toMatch(/^end_conversation/);
	});

	it("BOM в _profile.md не попадает в prompt (trim срезает U+FEFF)", () => {
		writeFileSync(join(vault, "_profile.md"), "﻿Владелец: Олег", "utf8");

		const parts = buildSystemPrompt(makeSettings()).split("\n\n");

		expect(parts[2]).toBe("Профиль владельца:\nВладелец: Олег");
	});

	it("пропускает блок профиля, когда _profile.md пуст после trim", () => {
		writeFileSync(join(vault, "_profile.md"), "  \n\n\t ", "utf8");

		const parts = buildSystemPrompt(makeSettings()).split("\n\n");

		// parts: personality, date, rules-1, rules-2 = 4 (без профиля)
		expect(parts).toHaveLength(4);
		expect(parts.some((p) => p.startsWith("Профиль владельца:"))).toBe(false);
	});

	it("пропускает пустую personality", () => {
		const parts = buildSystemPrompt(makeSettings("")).split("\n\n");

		// parts: date, rules-1, rules-2 = 3 (без personality)
		expect(parts).toHaveLength(3);
		expect(parts[0]).toMatch(DATE_LINE);
		expect(parts[1]).toMatch(/^Как работать с записью/);
		expect(parts[2]).toMatch(/^end_conversation/);
	});
});
