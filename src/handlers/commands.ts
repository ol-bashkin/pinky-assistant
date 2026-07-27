import { Composer, type Context } from "grammy";
import type { Settings } from "../config.js";
import { type WrapMemory, wrapConversation } from "../conversation/index.js";
import type { LLMProvider } from "../llm/types.js";
import { logger } from "../logger.js";
import type { VaultSync } from "../orchestrator.js";
import { buildSystemPrompt } from "../prompt.js";
import type { SettingsMutator } from "../settings-store.js";
import { withTyping } from "./typing.js";

const log = logger.child({ module: "handlers/commands" });

// Короткие интенты для реплик голосом personality — из bot/handlers/commands.py
// дословно; сам тон задаёт system prompt (design stage-3, §10).
const GREETING_INTENT = "Поздоровайся со мной коротко и тепло, в своём стиле.";
const FAREWELL_INTENT =
	"Мы закончили беседу на сегодня. Попрощайся коротко и тепло, в своём стиле.";

const NOTHING_TO_WRAP = "Пока нечего сворачивать.";
const FAREWELL_FALLBACK = "На сегодня сворачиваюсь. До связи!";
const UNKNOWN_COMMAND = "Не знаю такую команду. /help — список команд.";

const HELP_TEXT =
	"Что я умею:\n" +
	"• /start — поздороваться и начать беседу\n" +
	"• /end — свернуть беседу в выжимку (сохраню в заметки)\n" +
	"• /set — настройки на лету:\n" +
	"    /set context 25 — сколько последних сообщений помнить (1–100)\n" +
	"    /set idle 6h — через сколько тишины сворачивать беседу (10м–24ч)\n" +
	"    /set — показать текущие значения\n" +
	"• /help — этот список\n" +
	"\n" +
	"Настройки можно менять и словами — просто попроси.\n" +
	"Частоту проверки тишины менять только через config.yaml + перезапуск.";

/**
 * Срез памяти, нужный командам: активная беседа плюс всё, что просит
 * сворачивание. Потребитель объявляет свой интерфейс (как `ReaperMemory`),
 * поэтому край Telegram не завязан на SQLite, а тесты подставляют фейк.
 */
export interface CommandsMemory extends WrapMemory {
	getActiveConversationId(): number | null;
	ensureActiveConversation(): number;
}

export function makeCommands(
	settings: Settings,
	memory: CommandsMemory,
	llm: LLMProvider,
	vaultGit: VaultSync,
	settingsStore: SettingsMutator,
): Composer<Context> {
	const composer = new Composer<Context>();

	// доступ только владельцу гарантирует ownerOnly на боте

	/**
	 * Короткая реплика голосом personality; «» — если LLM не ответил. Пробелы
	 * срезаются: Telegram отвергает пустое сообщение, и такой ответ — тот же
	 * «модель не ответила», что и пустая строка (ср. проверку выжимки).
	 */
	async function sayInCharacter(intent: string): Promise<string> {
		try {
			// без инструментов: на этом пути модель в vault не пишет
			const reply = await llm.chat(buildSystemPrompt(settings), [
				{ role: "user", content: intent },
			]);
			return reply.trim();
		} catch (err) {
			log.error({ err }, "command reply LLM call failed");
			return "";
		}
	}

	composer.command("start", async (ctx) => {
		memory.ensureActiveConversation();
		const reply = await withTyping(ctx.api, ctx.chat.id, () => sayInCharacter(GREETING_INTENT));
		await ctx.reply(reply || `Привет! Я ${settings.botName}. Готов болтать.`);
	});

	composer.command("end", async (ctx) => {
		const conversationId = memory.getActiveConversationId();
		if (conversationId === null) {
			await ctx.reply(NOTHING_TO_WRAP);
			return;
		}
		// сворачивание зовёт LLM на выжимку — индикатор держим на всё время работы
		const farewell = await withTyping(ctx.api, ctx.chat.id, async () => {
			const wrapped = await wrapConversation(conversationId, {
				settings,
				memory,
				llm,
				vaultGit,
			});
			// `false` — беседа пуста, клейм проиграл реаперу или запись в vault упала:
			// прощаться нечем, обещать несуществующую выжимку нельзя
			if (!wrapped) {
				return null;
			}
			return (await sayInCharacter(FAREWELL_INTENT)) || FAREWELL_FALLBACK;
		});
		await ctx.reply(farewell ?? NOTHING_TO_WRAP);
	});

	composer.command("set", async (ctx) => {
		const text = ctx.message?.text ?? "";
		const parts = text.trim().split(/\s+/);
		if (parts.length < 3) {
			await ctx.reply(settingsStore.describe());
			return;
		}
		const alias = parts[1] ?? "";
		const value = parts[2] ?? "";
		try {
			const reply = settingsStore.apply(alias, value);
			await ctx.reply(reply);
		} catch (err) {
			const error = err instanceof Error ? err.message : String(err);
			await ctx.reply(`Не вышло: ${error}`);
		}
	});

	composer.command("help", async (ctx) => {
		await ctx.reply(HELP_TEXT);
	});

	// ловим прочие /команды, чтобы они не уходили в LLM как обычный текст
	composer.hears(/^\//, async (ctx) => {
		await ctx.reply(UNKNOWN_COMMAND);
	});

	return composer;
}
