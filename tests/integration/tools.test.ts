import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionConfig } from "../../src/config.js";
import type { WrapGuardDeps } from "../../src/conversation/index.js";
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

function tool(name: string) {
	const found = buildTools(writer).find((t) => t.name === name);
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
});

afterEach(() => {
	rmSync(vault, { recursive: true, force: true });
});

describe("buildTools", () => {
	it("ровно четыре инструмента с русскими описаниями (end_conversation + три записи)", () => {
		const tools = buildTools(writer);
		expect(tools.map((t) => t.name)).toEqual([
			"create_note",
			"daily_append",
			"save_media",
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
		// buildTools(writer) вызывается без endConversationSetup
		const result = await tool("end_conversation").handler({});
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
		const tools = buildTools(writer, setup);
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
		const tools = buildTools(writer, setup);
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
		const tools = buildTools(writer, setup);
		const handler = tools.find((t) => t.name === "end_conversation")?.handler as (
			input: unknown,
		) => string | Promise<string>;

		const result = await handler({ reason: "скучно" });
		expect(result).toBe("Беседа будет свёрнута после моего ответа.");
	});
});
