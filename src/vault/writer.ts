/**
 * VaultWriter — записи одного turn'а, порт bot/vault/writer.py.
 * Форматы и порядок полей frontmatter — docs/vault-format.md. Сериализация —
 * js-yaml dump + врапер `---` (design stage-2-vault, §3): CORE_SCHEMA, чтобы
 * даты-строки `YYYY-MM-DD` оставались без кавычек (в YAML11-схеме дампер
 * квотил бы их как потенциальный timestamp); null для пустых полей.
 */

import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { CORE_SCHEMA, dump } from "js-yaml";
import { formatDate, formatTime } from "../time.js";
import { makeSlug, uniquePath } from "./slug.js";

// Единый источник допустимых значений: zod-схемы tools строят по ним enum'ы
export const NOTE_FOLDERS: Readonly<Record<string, string>> = {
	general: "notes",
	people: "people",
	project: "projects",
	topic: "topics",
};
export const MEDIA_KINDS = ["anime", "series", "book", "manga", "film"] as const;
export const MEDIA_STATUSES = ["want", "watching", "done", "dropped"] as const;

function dumpNote(metadata: Record<string, unknown>, body: string): string {
	const fm = dump(metadata, { schema: CORE_SCHEMA }).trim();
	return `---\n${fm}\n---\n\n${body.trim()}\n`;
}

/**
 * Штамп времени начала беседы: YYYY-MM-DD-HHMM (без двоеточия в часах).
 * Используется в именах файлов conversations/.
 */
function formatConversationStamp(date: Date, timeZone: string): string {
	const datePart = formatDate(date, timeZone);
	const timePart = formatTime(date, timeZone).replace(":", "");
	return `${datePart}-${timePart}`;
}

/** Записи одного turn'а: пишет файлы сразу, копит пути и части commit message. */
export class VaultWriter {
	/** Абсолютные пути записанных файлов — на реиндекс. */
	readonly written: string[] = [];
	private readonly messageParts: string[] = [];
	private readonly actions: string[] = [];

	constructor(
		private readonly vault: string,
		private readonly timeZone: string,
	) {}

	get dirty(): boolean {
		return this.written.length > 0;
	}

	commitMessage(): string {
		if (this.messageParts.length === 1) {
			return this.messageParts[0] ?? "";
		}
		return `bot: ${this.messageParts.join("; ")}`;
	}

	/**
	 * Человекочитаемый след записей этого turn'а — для working memory.
	 * Дописывается к сохраняемому ответу ассистента, чтобы на следующем
	 * turn'е модель видела, что уже записала, и не плодила дубли.
	 */
	actionsSummary(): string {
		return this.actions.join("; ");
	}

	/** Возвращает путь относительно vault (с прямыми слэшами на любой ОС). */
	private record(filePath: string, messagePart: string, action: string): string {
		this.written.push(filePath);
		if (!this.messageParts.includes(messagePart)) {
			// daily дважды за turn — одна часть
			this.messageParts.push(messagePart);
		}
		if (!this.actions.includes(action)) {
			// та же дедупликация для следа в контексте
			this.actions.push(action);
		}
		return relative(this.vault, filePath).split(sep).join("/");
	}

	createNote(title: string, content: string, noteType: string, tags?: string[]): string {
		const folder = NOTE_FOLDERS[noteType];
		if (folder === undefined) {
			const allowed = Object.keys(NOTE_FOLDERS).sort().join(", ");
			throw new Error(`Неизвестный type: ${JSON.stringify(noteType)}, ожидается ${allowed}`);
		}
		const meta = {
			title,
			created: formatDate(new Date(), this.timeZone),
			type: noteType,
			tags: tags ?? [],
		};
		const path = uniquePath(join(this.vault, folder), makeSlug(title));
		writeFileSync(path, dumpNote(meta, content), "utf8");
		return this.record(path, `add note: ${title}`, `заметка «${title}»`);
	}

	dailyAppend(content: string): string {
		const now = new Date();
		const day = formatDate(now, this.timeZone);
		const path = join(this.vault, "daily", `${day}.md`);
		const header = existsSync(path) ? "" : `# ${day}\n`;
		// строго append-only: безопасно при одновременной правке из Obsidian
		const entry = `\n**${formatTime(now, this.timeZone)}** — ${content.trim()}\n`;
		appendFileSync(path, header + entry, "utf8");
		return this.record(path, `daily: ${day}`, "запись в дневник");
	}

	saveMedia(
		title: string,
		kind: string,
		status = "want",
		sourceUrl?: string,
		notes?: string,
	): string {
		if (!(MEDIA_KINDS as readonly string[]).includes(kind)) {
			const allowed = [...MEDIA_KINDS].sort().join(", ");
			throw new Error(`Неизвестный kind: ${JSON.stringify(kind)}, ожидается ${allowed}`);
		}
		if (!(MEDIA_STATUSES as readonly string[]).includes(status)) {
			const allowed = [...MEDIA_STATUSES].sort().join(", ");
			throw new Error(`Неизвестный status: ${JSON.stringify(status)}, ожидается ${allowed}`);
		}
		const meta = {
			type: "media",
			kind,
			status,
			title,
			rating: null,
			added: formatDate(new Date(), this.timeZone),
			source: sourceUrl ?? null,
			anilist_id: null,
			tags: [kind],
		};
		const path = uniquePath(join(this.vault, "media"), makeSlug(title));
		writeFileSync(path, dumpNote(meta, notes ?? ""), "utf8");
		return this.record(path, `media: ${title}`, `тайтл «${title}»`);
	}

	/**
	 * Дословный лог беседы без frontmatter.
	 * Транскрипт — `**Пользователь:** …` / `**Ассистент:** …`, файл заканчивается `\n`.
	 * Имя файла — по времени начала беседы: conversations/YYYY-MM-DD-HHMM-log.md.
	 * Коллизии разрешаются суффиксом (-2, -3, …).
	 * Возврат — путь файла относительно vault.
	 */
	saveConversationLog(transcript: string, startedAt: Date): string {
		const dir = join(this.vault, "conversations");
		mkdirSync(dir, { recursive: true });

		const stamp = formatConversationStamp(startedAt, this.timeZone);
		const slug = `${stamp}-log`;
		const path = uniquePath(dir, slug);

		// Гарантированно завершается `\n`
		const body = transcript.endsWith("\n") ? transcript : `${transcript}\n`;
		writeFileSync(path, body, "utf8");

		return this.record(path, `conversation: ${stamp}`, "выжимка беседы");
	}

	/**
	 * Выжимка беседы с frontmatter и ссылкой на дословный лог.
	 * Frontmatter: `created` (дата начала беседы, YYYY-MM-DD), `type: conversation`.
	 * Тело: текст выжимки, затем пустая строка и строка `Дословный лог: [[conversations/<имя лога без .md>]]`.
	 * Возврат — путь файла относительно vault.
	 */
	saveConversationSummary(summary: string, logRelPath: string, startedAt: Date): string {
		const dir = join(this.vault, "conversations");
		mkdirSync(dir, { recursive: true });

		const stamp = formatConversationStamp(startedAt, this.timeZone);
		const datePart = formatDate(startedAt, this.timeZone);
		const slug = `${stamp}-summary`;
		const path = uniquePath(dir, slug);

		// Извлекаем имя лога без расширения из logRelPath (например, "conversations/2026-07-25-1432-log" → "2026-07-25-1432-log")
		const logNameWithoutExt = logRelPath.replace(/\.md$/, "").split("/").pop() ?? "log";

		const meta = {
			created: datePart,
			type: "conversation",
		};

		// Тело: выжимка, пустая строка, ссылка на лог
		const body = `${summary.trim()}\n\nДословный лог: [[conversations/${logNameWithoutExt}]]`;

		const content = dumpNote(meta, body);
		writeFileSync(path, content, "utf8");

		return this.record(path, `conversation: ${stamp}`, "выжимка беседы");
	}
}
