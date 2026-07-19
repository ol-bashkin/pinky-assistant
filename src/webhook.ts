import { createHash, randomBytes } from "node:crypto";

export interface WebhookTarget {
	secret: string;
	path: string;
}

/**
 * Секрет верифицирует апдейты (X-Telegram-Bot-Api-Secret-Token).
 *
 * Путь — производный слаг, а не сам секрет: URL попадает в access-логи
 * nginx, и знание пути не должно позволять подделать запрос.
 */
export function resolveWebhookSecretAndPath(configuredSecret: string): WebhookTarget {
	const secret = configuredSecret || randomBytes(32).toString("base64url");
	const slug = createHash("sha256").update(secret).digest("hex").slice(0, 32);
	return { secret, path: `/webhook/${slug}` };
}
