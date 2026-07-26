import { Composer, type Context } from "grammy";
import type { Settings } from "../config.js";
import { type WrapMemory, wrapConversation } from "../conversation/index.js";
import type { LLMProvider } from "../llm/types.js";
import { logger } from "../logger.js";
import type { VaultSync } from "../orchestrator.js";
import { buildSystemPrompt } from "../prompt.js";
import { withTyping } from "./typing.js";

const log = logger.child({ module: "handlers/commands" });

// Короткие интенты для реплик голосом personality — из bot/handlers/commands.py
// дословно; сам тон задаёт system prompt (design stage-3, §10).
const GREETING_INTENT = "Поздоровайся со мной коротко и тепло, в своём стиле.";
const FAREWELL_INTENT =
	"Мы закончили беседу на сегодня. Попрощайся коротко и тепло, в своём стиле.";

const NOTHING_TO_WRAP = "Пока нечего сворачивать.";
const FAREWELL_FALLBACK = "На сегодня сворачиваюсь. До связи!";
const UNKNOWN_COMMAND = "Не знаю такую команду. Доступные: /start, /end";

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

	// ловим прочие /команды, чтобы они не уходили в LLM как обычный текст
	composer.hears(/^\//, async (ctx) => {
		await ctx.reply(UNKNOWN_COMMAND);
	});

	return composer;
}
