import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionConfig } from "../../src/config.js";
import type { WrapGuardDeps } from "../../src/conversation/index.js";
import type { SettingsMutator } from "../../src/settings-store.js";
import { formatDate } from "../../src/time.js";
import { buildTools } from "../../src/tools/definitions.js";
import { NOTE_FOLDERS, VaultWriter } from "../../src/vault/writer.js";

const TZ = "UTC";

/**
 * Референсные JSON Schema — дословно из bot/tools/definitions.py питон-версии.
 * Эквивалентность держим по properties/enum/required; служебные добавки zod
 * ($schema, additionalProperties) допустимы.
 */
const REFERENCE: Record<string, { properties: unknown; required: string[] }> = {
	create_note: {
		properties: {
			title: { type: "string", description: "Заголовок заметки" },
			content: {
				type: "string",
				description: "Markdown-содержимое; ссылки на связанные заметки — [[wikilinks]]",
			},
			type: {
				type: "string",
				enum: ["general", "people", "project", "topic"],
				description:
					"general — мысль/идея, people — человек, project — проект, topic — тема для развития",
			},
			tags: {
				type: "array",
				items: { type: "string" },
				description: "Теги (опционально)",
			},
		},
		required: ["title", "content", "type"],
	},
	daily_append: {
		properties: {
			content: { type: "string", description: "Запись для дневника (markdown)" },
		},
		required: ["content"],
	},
	save_media: {
		properties: {
			title: {
				type: "string",
				description: "Название тайтла (оригинальное или общепринятое)",
			},
			kind: { type: "string", enum: ["anime", "series", "book", "manga", "film"] },
			status: {
				type: "string",
				enum: ["want", "watching", "done", "dropped"],
				description: "По умолчанию want («хочу посмотреть/прочитать»)",
			},
			source_url: { type: "string", description: "Откуда пришла рекомендация (ссылка)" },
			notes: {
				type: "string",
				description: "Заметки: почему заинтересовало, кто посоветовал",
			},
		},
		required: ["title", "kind"],
	},
};

const SESSION: SessionConfig = {
	idleSeconds: 14400,
	checkIntervalMinutes: 15,
	minMessagesForSummary: 4,
	minWrapIntervalMinutes: 15,
	summaryMaxAttempts: 5,
};

let vault: string;
let writer: VaultWriter;
let settingsStore: SettingsMutator;

function tool(name: string) {
	const found = buildTools(writer, settingsStore).find((t) => t.name === name);
	if (!found) throw new Error(`нет инструмента ${name}`);
	return found;
}

/** Создать WrapGuardDeps с возможностью переопределения полей сессии. */
function makeGuardDeps(overrides: Partial<SessionConfig> = {}): WrapGuardDeps {
	return {
		settings: { session: { ...SESSION, ...overrides } },
		memory: { lastWrapAt: () => null },
	};
}

function enumOf(schema: Record<string, unknown>, property: string): string[] {
	const properties = schema.properties as Record<string, { enum?: string[] }>;
	return properties[property]?.enum ?? [];
}

beforeEach(() => {
	vault = mkdtempSync(join(tmpdir(), "pinky-tools-"));
	for (const name of ["notes", "people", "projects", "topics", "media", "daily"]) {
		mkdirSync(join(vault, name));
	}
	writer = new VaultWriter(vault, TZ);
	// Mock SettingsMutator для тестов
	settingsStore = {
		apply: (alias: string, raw: string) => `Готово: ${alias} — теперь ${raw}.`,
		describe: () => "Текущие настройки:\n• context — 15 сообщений\n• idle — 4 ч",
	};
});

afterEach(() => {
	rmSync(vault, { recursive: true, force: true });
});

describe("buildTools", () => {
	it("ровно пять инструментов с русскими описаниями (три записи, update_setting, end_conversation)", () => {
		const tools = buildTools(writer, settingsStore);
		expect(tools.map((t) => t.name)).toEqual([
			"create_note",
			"daily_append",
			"save_media",
			"update_setting",
			"end_conversation",
		]);
		for (const t of tools) {
			expect(t.inputSchema.type).toBe("object");
			expect(t.description).toMatch(/[а-яё]/i);
		}
	});

	it.each(Object.keys(REFERENCE))("JSON Schema %s эквивалентна референсной", (name) => {
		const schema = tool(name).inputSchema;
		expect(schema.properties).toEqual(REFERENCE[name]?.properties);
		expect(schema.required).toEqual(REFERENCE[name]?.required);
	});

	it("enum'ы схем совпадают с валидацией writer'а", () => {
		// type — из того же множества, что папки writer'а
		expect(enumOf(tool("create_note").inputSchema, "type")).toEqual(Object.keys(NOTE_FOLDERS));
		// каждый kind и status из схемы writer принимает без ошибки
		for (const kind of enumOf(tool("save_media").inputSchema, "kind")) {
			expect(() => writer.saveMedia(`kind ${kind}`, kind)).not.toThrow();
		}
		for (const status of enumOf(tool("save_media").inputSchema, "status")) {
			expect(() => writer.saveMedia(`status ${status}`, "anime", status)).not.toThrow();
		}
	});

	it("end_conversation имеет валидную схему с опциональным reason", () => {
		const schema = tool("end_conversation").inputSchema;
		expect(schema.type).toBe("object");
		expect(schema.properties).toHaveProperty("reason");
		// reason опциональный, так что может быть не в required (или required пусто)
		const reasonSchema = (schema.properties as Record<string, unknown>).reason;
		expect(reasonSchema).toBeTruthy();
	});
});

describe("хендлеры", () => {
	it("create_note пишет файл и возвращает относительный путь", async () => {
		const result = await tool("create_note").handler({
			title: "Тест",
			content: "тело",
			type: "general",
		});
		expect(result).toBe("Заметка создана: notes/test.md");
		expect(existsSync(join(vault, "notes", "test.md"))).toBe(true);
	});

	it("daily_append пишет дневник, writer становится dirty", async () => {
		const today = formatDate(new Date(), TZ);
		const result = await tool("daily_append").handler({ content: "мысль" });
		expect(result).toBe(`Записано в дневник: daily/${today}.md`);
		expect(writer.dirty).toBe(true);
	});

	it("save_media без status — want по умолчанию", async () => {
		const result = await tool("save_media").handler({ title: "Attack on Titan", kind: "anime" });
		expect(result).toBe("Тайтл сохранён: media/attack-on-titan.md");
		const text = readFileSync(join(vault, "media", "attack-on-titan.md"), "utf8");
		expect(text).toContain("status: want");
	});

	it("невалидный вход — компактная однострочная ошибка, запись не сделана", () => {
		// текст исключения уходит модели в tool_result — не многострочный JSON issues
		expect(() => tool("create_note").handler({ title: "x", content: "y", type: "diary" })).toThrow(
			/^Невалидный вход: type: [^\n]+$/,
		);
		expect(writer.dirty).toBe(false);
	});

	it("ошибка writer'а пробрасывается из хендлера", () => {
		writer = new VaultWriter(join(vault, "нет-такого"), TZ);
		expect(() =>
			tool("create_note").handler({ title: "x", content: "y", type: "general" }),
		).toThrow();
	});

	it("end_conversation без setup возвращает ошибку интеграции", async () => {
		// buildTools(writer, settingsStore) вызывается без endConversationSetup
		const tools = buildTools(writer, settingsStore);
		const handler = tools.find((t) => t.name === "end_conversation")?.handler as (
			input: unknown,
		) => string | Promise<string>;
		const result = await handler({});
		expect(result).toContain("не интегрирована");
	});

	it("end_conversation с допущенным гардом поднимает флаг ровно один раз, не трогает writer.dirty", async () => {
		const guard = makeGuardDeps();
		let flagRaisedCount = 0;
		const setup = {
			guard,
			setWrapFlag: () => {
				flagRaisedCount += 1;
			},
		};
		const tools = buildTools(writer, settingsStore, setup);
		const handler = tools.find((t) => t.name === "end_conversation")?.handler as (
			input: unknown,
		) => string | Promise<string>;

		const result = await handler({});
		expect(result).toBe("Беседа будет свёрнута после моего ответа.");
		expect(flagRaisedCount).toBe(1); // флаг поднят ровно один раз
		expect(writer.dirty).toBe(false); // сигнал не пишет в vault
	});

	it("end_conversation с отказом гарда возвращает причину, флаг не поднимается", async () => {
		const now = new Date();
		const recentTime = new Date(now.getTime() - 5 * 60_000); // 5 мин назад
		const recentTimeStr = recentTime.toISOString().replace("T", " ").slice(0, 19);
		const guard: WrapGuardDeps = {
			settings: { session: { ...SESSION, minWrapIntervalMinutes: 60 } },
			memory: { lastWrapAt: () => recentTimeStr },
		};
		let flagRaised = false;
		const setup = {
			guard,
			setWrapFlag: () => {
				flagRaised = true;
			},
		};
		const tools = buildTools(writer, settingsStore, setup);
		const handler = tools.find((t) => t.name === "end_conversation")?.handler as (
			input: unknown,
		) => string | Promise<string>;

		const result = await handler({});
		expect(result).toContain("Не могу свернуть беседу");
		expect(result).toContain("минимальный интервал");
		expect(flagRaised).toBe(false); // флаг не поднят
		expect(writer.dirty).toBe(false);
	});

	it("end_conversation опциональный параметр reason парсится без ошибки", async () => {
		const guard = makeGuardDeps();
		const setup = { guard, setWrapFlag: () => {} };
		const tools = buildTools(writer, settingsStore, setup);
		const handler = tools.find((t) => t.name === "end_conversation")?.handler as (
			input: unknown,
		) => string | Promise<string>;

		const result = await handler({ reason: "скучно" });
		expect(result).toBe("Беседа будет свёрнута после моего ответа.");
	});

	it("update_setting с валидным алиасом и значением вызывает apply и возвращает подтверждение", async () => {
		let applyCallCount = 0;
		let appliedAlias = "";
		let appliedValue = "";
		const mockSettings: SettingsMutator = {
			apply: (alias: string, value: string) => {
				applyCallCount += 1;
				appliedAlias = alias;
				appliedValue = value;
				return `Готово: context — теперь ${value} сообщений.`;
			},
			describe: () => "Текущие настройки",
		};
		// Заменяю settingsStore на mock и вызываю handler
		const mockTools = buildTools(writer, mockSettings);
		const handler = mockTools.find((t) => t.name === "update_setting")?.handler as (
			input: unknown,
		) => string | Promise<string>;
		const mockResult = await handler({ setting: "context", value: 25 });
		expect(mockResult).toBe("Готово: context — теперь 25 сообщений.");
		expect(applyCallCount).toBe(1);
		expect(appliedAlias).toBe("context");
		expect(appliedValue).toBe("25");
	});

	it("update_setting числовой value приводится к строке", async () => {
		let receivedValue = "";
		const mockSettings: SettingsMutator = {
			apply: (_alias: string, value: string) => {
				receivedValue = value;
				return "Готово";
			},
			describe: () => "Текущие настройки",
		};
		const mockTools = buildTools(writer, mockSettings);
		const handler = mockTools.find((t) => t.name === "update_setting")?.handler as (
			input: unknown,
		) => string | Promise<string>;
		await handler({ setting: "idle", value: 3600 });
		expect(receivedValue).toBe("3600");
		expect(typeof receivedValue).toBe("string");
	});

	it("update_setting невалидный алиас пробрасывает ошибку валидации zod", () => {
		const mockSettings: SettingsMutator = {
			apply: (alias: string, _value: string) => {
				throw new Error(`не знаю настройку «${alias}». Доступны: context, idle`);
			},
			describe: () => "Текущие настройки",
		};
		const mockTools = buildTools(writer, mockSettings);
		const handler = mockTools.find((t) => t.name === "update_setting")?.handler as (
			input: unknown,
		) => string | Promise<string>;
		// Zod отвергает невалидный enum перед вызовом apply
		expect(() => handler({ setting: "verbosity", value: "high" })).toThrow("Невалидный вход");
	});

	it("update_setting ошибка apply пробрасывается как исключение", () => {
		const mockSettings: SettingsMutator = {
			apply: () => {
				throw new Error("«idle» должно быть в диапазоне 10 мин–24 ч");
			},
			describe: () => "Текущие настройки",
		};
		const mockTools = buildTools(writer, mockSettings);
		const handler = mockTools.find((t) => t.name === "update_setting")?.handler as (
			input: unknown,
		) => string | Promise<string>;
		expect(() => handler({ setting: "idle", value: "5m" })).toThrow(
			"«idle» должно быть в диапазоне",
		);
	});

	it('update_setting input_schema содержит enum ["context", "idle"] и required ["setting", "value"]', () => {
		const schema = tool("update_setting").inputSchema as Record<string, unknown>;
		const properties = schema.properties as Record<string, { enum?: string[] }>;
		expect(properties.setting?.enum).toEqual(["context", "idle"]);
		expect(schema.required).toEqual(["setting", "value"]);
	});

	it("update_setting поле value имеет type string и НЕ содержит anyOf", () => {
		const schema = tool("update_setting").inputSchema as Record<string, unknown>;
		const properties = schema.properties as Record<string, { type?: string; anyOf?: unknown }>;
		const valueSchema = properties.value;
		expect(valueSchema).toBeDefined();
		expect(valueSchema?.type).toBe("string");
		expect(valueSchema?.anyOf).toBeUndefined();
	});
});
