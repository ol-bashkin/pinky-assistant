import { Composer, type Context } from "grammy";
import { logger } from "../logger.js";
import type { Orchestrator, TurnResult } from "../orchestrator.js";
import { withTyping } from "./typing.js";

const log = logger.child({ module: "handlers" });

export function makeMessages(orchestrator: Orchestrator): Composer<Context> {
	const composer = new Composer<Context>();

	// сообщения без текста (стикеры, фото, голос) не матчатся и молча игнорируются

	composer.on("message:text", async (ctx) => {
		const text = ctx.message.text;

		let turn: TurnResult;
		try {
			turn = await withTyping(ctx.api, ctx.chat.id, () => orchestrator.handleTurn(text));
		} catch (err) {
			log.error({ err }, "LLM call failed");
			await ctx.reply("Что-то пошло не так, попробуй ещё раз.");
			return;
		}

		for (const chunk of turn.chunks) {
			await ctx.reply(chunk);
		}
		// хвост turn'а — после доставки ответа: коммит vault и, если модель
		// просигналила конец беседы, сворачивание; свои ошибки flush логирует сам
		await turn.flush();
	});

	return composer;
}
