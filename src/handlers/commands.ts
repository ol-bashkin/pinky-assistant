import { Composer, type Context } from "grammy";
import type { Settings } from "../config.js";
import type { MemoryStore } from "../memory/store.js";

export function makeCommands(settings: Settings, memory: MemoryStore): Composer<Context> {
	const composer = new Composer<Context>();

	// доступ только владельцу гарантирует ownerOnly на боте

	composer.command("start", async (ctx) => {
		memory.ensureActiveConversation();
		await ctx.reply(`Привет! Я ${settings.botName}. Готов болтать.`);
	});

	composer.command("new", async (ctx) => {
		memory.newConversation();
		await ctx.reply("Начинаем новую беседу.");
	});

	// ловим прочие /команды, чтобы они не уходили в LLM как обычный текст
	composer.hears(/^\//, async (ctx) => {
		await ctx.reply("Не знаю такую команду. Доступные: /start, /new");
	});

	return composer;
}
