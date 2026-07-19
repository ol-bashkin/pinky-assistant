import { createServer, type Server } from "node:http";
import { type Bot, webhookCallback } from "grammy";
import { logger } from "./logger.js";

const log = logger.child({ module: "server" });

/**
 * HTTP-сервер webhook-режима: POST на webhook-путь + GET /health.
 * Проверку X-Telegram-Bot-Api-Secret-Token делает webhookCallback.
 */
export function createBotServer(bot: Bot, webhookPath: string, secret: string): Server {
	// LLM-вызов живёт внутри webhook-запроса (паритет с питоном) — дефолтных
	// 10 с grammY не хватит, ждём обработку дольше худшего ответа модели
	const handleUpdate = webhookCallback(bot, "http", {
		secretToken: secret,
		timeoutMilliseconds: 90_000,
	});

	return createServer((req, res) => {
		if (req.method === "GET" && req.url === "/health") {
			res.writeHead(200, { "content-type": "text/plain" });
			res.end("ok");
			return;
		}
		if (req.method === "POST" && req.url === webhookPath) {
			handleUpdate(req, res).catch((err: unknown) => {
				// не логировать err целиком: BotError от grammY несёт ctx с токеном бота
				const safe = err instanceof Error ? { message: err.message, stack: err.stack } : err;
				log.error({ err: safe }, "webhook handler failed");
				if (!res.writableEnded) {
					res.statusCode = 500;
					res.end();
				}
			});
			return;
		}
		res.statusCode = 404;
		res.end();
	});
}
