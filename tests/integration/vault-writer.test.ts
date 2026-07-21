import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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

/** Parse-back тем же читателем, что у этапа 4 (design stage-2-vault, §3). */
function readNote(rel: string): { data: Record<string, unknown>; content: string; raw: string } {
	const raw = readFileSync(join(vault, rel), "utf8");
	const { data, content } = matter(raw);
	return { data, content, raw };
}

/** Ключи frontmatter в порядке появления — для ассертов порядка полей. */
function frontmatterKeys(raw: string): string[] {
	const fm = raw.split("\n---\n")[0] ?? "";
	return [...fm.matchAll(/^(\w+):/gm)].map((m) => m[1] ?? "");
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
		const text = readFileSync(join(vault, rel), "utf8");
		expect(text.startsWith(`# ${today()}\n`)).toBe(true);
		expect(text).toMatch(/\n\*\*\d{2}:\d{2}\*\* — первая мысль\n/);
	});

	it("вторая запись дописывается в конец, прежние не тронуты", () => {
		writer.dailyAppend("раз");
		const rel = writer.dailyAppend("два");
		const text = readFileSync(join(vault, rel), "utf8");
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
