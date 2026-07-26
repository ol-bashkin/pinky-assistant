import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import matter from "gray-matter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VaultWriter } from "../../src/vault/writer.js";

describe("VaultWriter — conversation methods", () => {
	let vaultDir: string;

	beforeEach(() => {
		// Создаём временный каталог для каждого теста
		vaultDir = join(tmpdir(), `vault-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(vaultDir, { recursive: true });
	});

	afterEach(() => {
		// Удаляем временный каталог после теста
		rmSync(vaultDir, { recursive: true, force: true });
	});

	describe("saveConversationLog", () => {
		it("создаёт файл лога без frontmatter с именем по штампу начала беседы", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0)); // 2026-07-25 14:32 UTC
			const transcript = "**Пользователь:** Привет!\n\n**Ассистент:** Привет!";

			const relPath = writer.saveConversationLog(transcript, startedAt);

			// Проверяем путь
			expect(relPath).toBe("conversations/2026-07-25-1432-log.md");

			// Проверяем содержимое файла
			const filePath = join(vaultDir, relPath);
			const content = readFileSync(filePath, "utf8");

			// Лог не должен содержать frontmatter
			expect(content).not.toContain("---");
			// Содержимое равно транскрипту
			expect(content).toBe(`${transcript}\n`);
		});

		it("гарантирует что лог заканчивается переводом строки", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const transcript = "**Пользователь:** Привет!";

			writer.saveConversationLog(transcript, startedAt);

			const filePath = join(vaultDir, "conversations/2026-07-25-1432-log.md");
			const content = readFileSync(filePath, "utf8");

			expect(content.endsWith("\n")).toBe(true);
		});

		it("гарантирует что лог заканчивается переводом строки даже если транскрипт уже его содержит", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const transcript = "**Пользователь:** Привет!\n";

			writer.saveConversationLog(transcript, startedAt);

			const filePath = join(vaultDir, "conversations/2026-07-25-1432-log.md");
			const content = readFileSync(filePath, "utf8");

			expect(content).toBe(transcript);
			expect(content.endsWith("\n")).toBe(true);
		});

		it("создаёт каталог conversations при отсутствии", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationLog("test", startedAt);

			const conversationsDir = join(vaultDir, "conversations");
			const entries = readdirSync(conversationsDir);
			expect(entries.length).toBeGreaterThan(0);
		});

		it("разрешает коллизии штампа через суффиксы", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			// Создаём первый лог
			const relPath1 = writer.saveConversationLog("first", startedAt);
			expect(relPath1).toBe("conversations/2026-07-25-1432-log.md");

			// Создаём второй лог с тем же штампом
			const writer2 = new VaultWriter(vaultDir, "UTC");
			const relPath2 = writer2.saveConversationLog("second", startedAt);

			// Второй должен иметь суффикс
			expect(relPath2).toBe("conversations/2026-07-25-1432-log-2.md");

			// Оба файла должны существовать и содержать свои данные
			const content1 = readFileSync(join(vaultDir, relPath1), "utf8");
			const content2 = readFileSync(join(vaultDir, relPath2), "utf8");
			expect(content1).toBe("first\n");
			expect(content2).toBe("second\n");
		});

		it("регистрирует запись в commit message как одну часть conversation: <штамп>", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationLog("test", startedAt);

			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("регистрирует запись в actions summary как выжимка беседы", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationLog("test", startedAt);

			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});
	});

	describe("saveConversationSummary", () => {
		it("создаёт файл выжимки с frontmatter и ссылкой на лог", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const summary = "Обсудили важные вопросы.";
			const logRelPath = "conversations/2026-07-25-1432-log.md";

			const relPath = writer.saveConversationSummary(summary, logRelPath, startedAt);

			expect(relPath).toBe("conversations/2026-07-25-1432-summary.md");

			// Проверяем содержимое файла
			const filePath = join(vaultDir, relPath);
			const content = readFileSync(filePath, "utf8");
			const parsed = matter(content);

			// Проверяем frontmatter
			// gray-matter может парсить дату как Date объект, поэтому проверяем строковое представление
			expect(parsed.data.type).toBe("conversation");
			// Если created это Date, то toISOString() вернёт 2026-07-25T00:00:00.000Z
			// Если это строка, то она будет "2026-07-25"
			const createdStr =
				parsed.data.created instanceof Date
					? parsed.data.created.toISOString().split("T")[0]
					: parsed.data.created;
			expect(createdStr).toBe("2026-07-25");

			// Проверяем тело выжимки и ссылку (gray-matter может добавлять пустые строки)
			expect(parsed.content.trim()).toBe(
				"Обсудили важные вопросы.\n\nДословный лог: [[conversations/2026-07-25-1432-log]]",
			);
		});

		it("использует дату начала беседы, а не момент записи, в имени и frontmatter", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			// Беседа началась в 14:32, но пишется сейчас (в другое время)
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const summary = "Выжимка";

			const relPath = writer.saveConversationSummary(
				summary,
				"conversations/2026-07-25-1432-log.md",
				startedAt,
			);

			// Имя файла должно быть по startedAt, а не по текущему времени
			expect(relPath).toContain("2026-07-25-1432");

			// Frontmatter also должно иметь дату startedAt
			const filePath = join(vaultDir, relPath);
			const content = readFileSync(filePath, "utf8");
			const parsed = matter(content);

			// gray-matter может парсить дату как Date объект
			const createdStr =
				parsed.data.created instanceof Date
					? parsed.data.created.toISOString().split("T")[0]
					: parsed.data.created;
			expect(createdStr).toBe("2026-07-25");
		});

		it("извлекает имя лога без расширения из logRelPath", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const summary = "Выжимка";

			// logRelPath может содержать путь и расширение
			writer.saveConversationSummary(summary, "conversations/2026-07-25-1432-log.md", startedAt);

			const filePath = join(vaultDir, "conversations/2026-07-25-1432-summary.md");
			const content = readFileSync(filePath, "utf8");

			// Ссылка должна быть правильной
			expect(content).toContain("[[conversations/2026-07-25-1432-log]]");
		});

		it("создаёт каталог conversations при отсутствии", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationSummary("test", "conversations/2026-07-25-1432-log.md", startedAt);

			const conversationsDir = join(vaultDir, "conversations");
			const entries = readdirSync(conversationsDir);
			expect(entries.length).toBeGreaterThan(0);
		});

		it("разрешает коллизии штампа через суффиксы", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			// Создаём первую выжимку
			const relPath1 = writer.saveConversationSummary(
				"first",
				"conversations/2026-07-25-1432-log.md",
				startedAt,
			);
			expect(relPath1).toBe("conversations/2026-07-25-1432-summary.md");

			// Создаём вторую выжимку с тем же штампом
			const writer2 = new VaultWriter(vaultDir, "UTC");
			const relPath2 = writer2.saveConversationSummary(
				"second",
				"conversations/2026-07-25-1432-log-2.md",
				startedAt,
			);

			// Вторая должна иметь суффикс
			expect(relPath2).toBe("conversations/2026-07-25-1432-summary-2.md");
		});

		it("дополняет лог дописанной выжимкой (файл лога не переписывается)", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			// Пишем лог
			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);

			// Пишем выжимку
			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			// Проверяем что лог не изменился
			const logContent = readFileSync(join(vaultDir, logPath), "utf8");
			expect(logContent).toBe("**Пользователь:** Тест\n");

			// Проверяем что выжимка указывает на лог
			const summaryContent = readFileSync(
				join(vaultDir, "conversations/2026-07-25-1432-summary.md"),
				"utf8",
			);
			expect(summaryContent).toContain("[[conversations/2026-07-25-1432-log]]");
		});

		it("регистрирует запись в commit message как одну часть conversation: <штамп>", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationSummary("test", "conversations/2026-07-25-1432-log.md", startedAt);

			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("регистрирует запись в actions summary как выжимка беседы", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			writer.saveConversationSummary("test", "conversations/2026-07-25-1432-log.md", startedAt);

			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});
	});

	describe("Оба метода вместе", () => {
		it("лог и выжимка одной беседы дают одну часть commit message conversation: <штамп>", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);
			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			// Commit message должен содержать одну часть conversation: <штамп>, не две
			expect(writer.commitMessage()).toBe("conversation: 2026-07-25-1432");
		});

		it("лог и выжимка дают один action в actionsSummary", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));

			const logPath = writer.saveConversationLog("**Пользователь:** Тест", startedAt);
			writer.saveConversationSummary("Выжимка", logPath, startedAt);

			// actionsSummary должна содержать одно "выжимка беседы", не два
			expect(writer.actionsSummary()).toBe("выжимка беседы");
		});

		it("разные штампы дают разные части commit message", () => {
			const writer = new VaultWriter(vaultDir, "UTC");
			const startedAt1 = new Date(Date.UTC(2026, 6, 25, 14, 32, 0));
			const startedAt2 = new Date(Date.UTC(2026, 6, 25, 15, 45, 0));

			writer.saveConversationLog("test1", startedAt1);
			writer.saveConversationLog("test2", startedAt2);

			// Commit message должен иметь обе части
			expect(writer.commitMessage()).toBe(
				"bot: conversation: 2026-07-25-1432; conversation: 2026-07-25-1545",
			);
		});
	});

	describe("таймзоны", () => {
		it("штамп в файле соответствует таймзоне бота", () => {
			// 2026-01-01 21:30 UTC в Москве (+3) — 2026-01-02 00:30
			const date = new Date(Date.UTC(2026, 0, 1, 21, 30, 0));

			const writer = new VaultWriter(vaultDir, "Europe/Moscow");
			const relPath = writer.saveConversationLog("test", date);

			// Штамп должен быть в Московской часовой зоне
			expect(relPath).toContain("2026-01-02-0030");
		});

		it("frontmatter created в таймзоне бота", () => {
			const date = new Date(Date.UTC(2026, 0, 1, 21, 30, 0));

			const writer = new VaultWriter(vaultDir, "Europe/Moscow");
			writer.saveConversationSummary("test", "conversations/2026-01-02-0030-log.md", date);

			const filePath = join(vaultDir, "conversations/2026-01-02-0030-summary.md");
			const content = readFileSync(filePath, "utf8");
			const parsed = matter(content);

			// Дата в frontmatter должна быть в Московской часовой зоне
			// gray-matter может парсить дату как Date объект
			const createdStr =
				parsed.data.created instanceof Date
					? parsed.data.created.toISOString().split("T")[0]
					: parsed.data.created;
			expect(createdStr).toBe("2026-01-02");
		});
	});
});
