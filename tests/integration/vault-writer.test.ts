import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatDate } from "../../src/time.js";
import { VaultWriter } from "../../src/vault/writer.js";

const TZ = "UTC";

let vault: string;
let writer: VaultWriter;

function today(): string {
	return formatDate(new Date(), TZ);
}

/** Сырой текст файла vault'а по пути относительно корня. */
function readRaw(rel: string): string {
	return readFileSync(join(vault, rel), "utf8");
}

/** Parse-back тем же читателем, что у этапа 4 (design stage-2-vault, §3). */
function readNote(rel: string): { data: Record<string, unknown>; content: string; raw: string } {
	const raw = readRaw(rel);
	const { data, content } = matter(raw);
	return { data, content, raw };
}

/** Ключи frontmatter в порядке появления — для ассертов порядка полей. */
function frontmatterKeys(raw: string): string[] {
	const fm = raw.split("\n---\n")[0] ?? "";
	return [...fm.matchAll(/^(\w+):/gm)].map((m) => m[1] ?? "");
}

/** `created` из frontmatter: gray-matter отдаёт его то Date, то строкой. */
function createdDate(data: Record<string, unknown>): string {
	const created = data.created;
	return created instanceof Date ? (created.toISOString().split("T")[0] ?? "") : String(created);
}

beforeEach(() => {
	vault = mkdtempSync(join(tmpdir(), "pinky-writer-"));
	for (const name of ["notes", "people", "projects", "topics", "media", "daily"]) {
		mkdirSync(join(vault, name));
	}
	writer = new VaultWriter(vault, TZ);
});

afterEach(() => {
	rmSync(vault, { recursive: true, force: true });
});

describe("createNote", () => {
	it("general → notes/, frontmatter в каноне, wikilinks в теле сохранены", () => {
		const rel = writer.createNote("Свобода воли", "Мысль с [[wikilink]]", "general", [
			"philosophy",
		]);
		expect(rel).toBe("notes/svoboda-voli.md");
		const { data, content, raw } = readNote(rel);
		expect(data.title).toBe("Свобода воли");
		expect(data.type).toBe("general");
		expect(data.tags).toEqual(["philosophy"]);
		expect(data.created).toBeInstanceOf(Date); // parse-back видит дату, не строку
		expect(raw).toContain(`created: ${today()}`); // дата без кавычек, как пишет питон
		expect(content).toContain("[[wikilink]]");
	});

	it("порядок полей frontmatter: title, created, type, tags", () => {
		const rel = writer.createNote("Тест", "текст", "general");
		expect(frontmatterKeys(readNote(rel).raw)).toEqual(["title", "created", "type", "tags"]);
	});

	it.each([
		["people", "people"],
		["project", "projects"],
		["topic", "topics"],
	])("тип %s → папка %s/", (noteType, folder) => {
		const rel = writer.createNote("Иван", "текст", noteType);
		expect(rel.startsWith(`${folder}/`)).toBe(true);
	});

	it("неизвестный type — ошибка с перечнем допустимых, запись не засчитана", () => {
		expect(() => writer.createNote("x", "y", "diary")).toThrow(
			/Неизвестный type: .*general, people, project, topic/,
		);
		expect(writer.dirty).toBe(false);
	});

	it("коллизия имён — суффикс -2, первый файл не перезаписан", () => {
		const first = writer.createNote("Тест", "a", "general");
		const second = writer.createNote("Тест", "b", "general");
		expect(first).toBe("notes/test.md");
		expect(second).toBe("notes/test-2.md");
		expect(readNote(first).content.trim()).toBe("a");
	});

	it("без tags — пустой список", () => {
		const rel = writer.createNote("Тест", "текст", "general");
		expect(readNote(rel).data.tags).toEqual([]);
	});
});

describe("dailyAppend", () => {
	it("первая запись дня создаёт файл с заголовком", () => {
		const rel = writer.dailyAppend("первая мысль");
		expect(rel).toBe(`daily/${today()}.md`);
		const text = readRaw(rel);
		expect(text.startsWith(`# ${today()}\n`)).toBe(true);
		expect(text).toMatch(/\n\*\*\d{2}:\d{2}\*\* — первая мысль\n/);
	});

	it("вторая запись дописывается в конец, прежние не тронуты", () => {
		writer.dailyAppend("раз");
		const rel = writer.dailyAppend("два");
		const text = readRaw(rel);
		expect(text.indexOf("раз")).toBeGreaterThan(-1);
		expect(text.indexOf("раз")).toBeLessThan(text.indexOf("два"));
		expect(text.match(new RegExp(`^# ${today()}$`, "m"))).toHaveLength(1); // заголовок один
	});
});

describe("saveMedia", () => {
	it("полный frontmatter в каноничном порядке полей", () => {
		const rel = writer.saveMedia("Attack on Titan", "anime", "want", "https://t.me/x", "мрачное");
		expect(rel).toBe("media/attack-on-titan.md");
		const { data, content, raw } = readNote(rel);
		expect(data.type).toBe("media");
		expect(data.kind).toBe("anime");
		expect(data.status).toBe("want");
		expect(data.title).toBe("Attack on Titan");
		expect(data.rating).toBeNull();
		expect(data.added).toBeInstanceOf(Date);
		expect(data.source).toBe("https://t.me/x");
		expect(data.anilist_id).toBeNull();
		expect(data.tags).toEqual(["anime"]);
		expect(content).toContain("мрачное");
		expect(frontmatterKeys(raw)).toEqual([
			"type",
			"kind",
			"status",
			"title",
			"rating",
			"added",
			"source",
			"anilist_id",
			"tags",
		]);
	});

	it("без sourceUrl и notes — null-поля и пустое тело, статус по умолчанию want", () => {
		const rel = writer.saveMedia("Тест", "book");
		const { data, content, raw } = readNote(rel);
		expect(data.status).toBe("want");
		expect(data.source).toBeNull();
		expect(raw).toContain("rating: null");
		expect(raw).toContain("source: null");
		expect(raw).toContain("anilist_id: null");
		expect(content.trim()).toBe("");
	});

	it("неизвестный kind — ошибка с перечнем допустимых", () => {
		expect(() => writer.saveMedia("x", "podcast")).toThrow(
			/Неизвестный kind: .*anime, book, film, manga, series/,
		);
	});

	it("неизвестный status — ошибка с перечнем допустимых", () => {
		expect(() => writer.saveMedia("x", "anime", "someday")).toThrow(
			/Неизвестный status: .*done, dropped, want, watching/,
		);
	});
});

describe("учёт записей turn'а", () => {
	it("одна запись — простое сообщение и след", () => {
		writer.createNote("Тест", "a", "general");
		expect(writer.commitMessage()).toBe("add note: Тест");
		expect(writer.actionsSummary()).toBe("заметка «Тест»");
	});

	it("несколько записей — составное сообщение с префиксом bot:", () => {
		writer.createNote("Тест", "a", "general");
		writer.dailyAppend("мысль");
		expect(writer.commitMessage()).toBe(`bot: add note: Тест; daily: ${today()}`);
	});

	it("daily дважды за turn — часть и след дедуплицируются, written копит оба", () => {
		writer.dailyAppend("раз");
		writer.dailyAppend("два");
		expect(writer.commitMessage()).toBe(`daily: ${today()}`);
		expect(writer.actionsSummary().match(/дневник/g)).toHaveLength(1);
		expect(writer.written).toHaveLength(2); // на реиндекс — обе записи
	});

	it("actionsSummary перечисляет заметки и тайтлы через «; »", () => {
		writer.createNote("Свобода воли", "текст", "general");
		writer.saveMedia("Attack on Titan", "anime");
		expect(writer.actionsSummary()).toBe("заметка «Свобода воли»; тайтл «Attack on Titan»");
	});

	it("turn без записей: dirty false, пустой summary", () => {
		expect(writer.dirty).toBe(false);
		expect(writer.actionsSummary()).toBe("");
	});

	it("после записи dirty становится true", () => {
		writer.dailyAppend("x");
		expect(writer.dirty).toBe(true);
	});
});

describe("VaultWriter — conversation methods", () => {
	// Беседа началась 2026-07-25 14:32 UTC — отсюда штамп в именах файлов
	const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
	const logRel = "conversations/2026-07-25-1432-log.md";
	const summaryRel = "conversations/2026-07-25-1432-summary.md";

	describe("saveConversationLog", () => {
		it("создаёт файл лога без frontmatter с именем по штампу начала беседы", () => {
			const transcript = "**Пользователь:** Привет!\n\n**Ассистент:** Привет!";

			const relPath = writer.saveConversationLog(transcript, startedAt);

			expect(relPath).toBe(logRel);
			const content = readRaw(relPath);
			expect(content).not.toContain("---"); // лог — без frontmatter
			expect(content).toBe(`${transcript}\n`);
		});

		it("гарантирует что лог заканчивается переводом строки", () => {
			writer.saveConversationLog("**Пользователь:** Привет!", startedAt);

			expect(readRaw(logRel).endsWith("\n")).toBe(true);
		});

		it("гарантирует что лог заканчивается переводом строки даже если транскрипт уже его содержит", () => {
			const transcript = "**Пользователь:** Привет!\n";

			writer.saveConversationLog(transcript, startedAt);

			const content = readRaw(logRel);
			expect(content).toBe(transcript);
			expect(content.endsWith("\n")).toBe(true);
		});

		it("создаёт каталог conversations при отсутствии", () => {
			writer.saveConversationLog("test", startedAt);

			expect(readdirSync(join(vault, "conversations")).length).toBeGreaterThan(0);
		});

		it("разрешает коллизии штампа через суффиксы", () => {
			const relPath1 = writer.saveConversationLog("first", startedAt);
			expect(relPath1).toBe(logRel);

			// независимый инстанс с тем же штампом не перезаписывает чужой файл
			const other = new VaultWriter(vault, TZ);
			const relPath2 = other.saveConversationLog("second", startedAt);
			expect(relPath2).toBe("conversations/2026-07-25-1432-log-2.md");

			expect(readRaw(relPath1)).toBe("first\n");
			expect(readRaw(relPath2)).toBe("second\n");
		});

		it("регистрирует запись в commit message как одну часть conversation: <штамп>", () => {
			writer.saveConversationLog("test", startedAt);

			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("регистрирует запись в actions summary как выжимка беседы", () => {
			writer.saveConversationLog("test", startedAt);

			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});
	});

	describe("saveConversationSummary", () => {
		it("создаёт файл выжимки с frontmatter и ссылкой на лог", () => {
			const summary = "Обсудили важные вопросы.";

			const relPath = writer.saveConversationSummary(summary, logRel, startedAt);

			expect(relPath).toBe(summaryRel);
			const { data, content } = readNote(relPath);
			expect(data.type).toBe("conversation");
			expect(createdDate(data)).toBe("2026-07-25");
			// gray-matter может добавлять пустые строки — сравниваем по trim()
			expect(content.trim()).toBe(
				"Обсудили важные вопросы.\n\nДословный лог: [[conversations/2026-07-25-1432-log]]",
			);
		});

		it("использует дату начала беседы, а не момент записи, в имени и frontmatter", () => {
			const relPath = writer.saveConversationSummary("Выжимка", logRel, startedAt);

			expect(relPath).toContain("2026-07-25-1432");
			expect(createdDate(readNote(relPath).data)).toBe("2026-07-25");
		});

		it("извлекает имя лога без расширения из logRelPath", () => {
			writer.saveConversationSummary("Выжимка", logRel, startedAt);

			expect(readRaw(summaryRel)).toContain("[[conversations/2026-07-25-1432-log]]");
		});

		it("создаёт каталог conversations при отсутствии", () => {
			writer.saveConversationSummary("test", logRel, startedAt);

			expect(readdirSync(join(vault, "conversations")).length).toBeGreaterThan(0);
		});

		it("разрешает коллизии штампа через суффиксы", () => {
			const relPath1 = writer.saveConversationSummary("first", logRel, startedAt);
			expect(relPath1).toBe(summaryRel);

			// независимый инстанс с тем же штампом не перезаписывает чужой файл
			const other = new VaultWriter(vault, TZ);
			const relPath2 = other.saveConversationSummary(
				"second",
				"conversations/2026-07-25-1432-log-2.md",
				startedAt,
			);
			expect(relPath2).toBe("conversations/2026-07-25-1432-summary-2.md");
		});

		it("дополняет лог дописанной выжимкой (файл лога не переписывается)", () => {
			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);

			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			expect(readRaw(logPath)).toBe("**Пользователь:** Тест\n");
			expect(readRaw(summaryRel)).toContain("[[conversations/2026-07-25-1432-log]]");
		});

		it("регистрирует запись в commit message как одну часть conversation: <штамп>", () => {
			writer.saveConversationSummary("test", logRel, startedAt);

			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("регистрирует запись в actions summary как выжимка беседы", () => {
			writer.saveConversationSummary("test", logRel, startedAt);

			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});
	});

	describe("Оба метода вместе", () => {
		it("лог и выжимка одной беседы дают одну часть commit message conversation: <штамп>", () => {
			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);
			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			// одна часть conversation: <штамп>, не две
			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("лог и выжимка дают один action в actionsSummary", () => {
			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);
			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			// одно «выжимка беседы», не два
			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});

		it("разные штампы дают разные части commit message", () => {
			const startedAt2 = new Date(Date.UTC(2026, 6, 25, 15, 45, 0));

			writer.saveConversationLog("test1", startedAt);
			writer.saveConversationLog("test2", startedAt2);

			expect(writer.commitMessage()).toBe(
				"bot: conversation: 2026-07-25-1432; conversation: 2026-07-25-1545",
			);
		});
	});

	describe("таймзоны", () => {
		// 2026-01-01 21:30 UTC в Москве (+3) — уже 2026-01-02 00:30
		const nightUtc = new Date(Date.UTC(2026, 0, 1, 21, 30, 0));

		it("штамп в файле соответствует таймзоне бота", () => {
			const moscow = new VaultWriter(vault, "Europe/Moscow");

			expect(moscow.saveConversationLog("test", nightUtc)).toContain("2026-01-02-0030");
		});

		it("frontmatter created в таймзоне бота", () => {
			const moscow = new VaultWriter(vault, "Europe/Moscow");

			const relPath = moscow.saveConversationSummary(
				"test",
				"conversations/2026-01-02-0030-log.md",
				nightUtc,
			);

			expect(createdDate(readNote(relPath).data)).toBe("2026-01-02");
		});
	});
});
