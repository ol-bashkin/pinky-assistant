import type { Api } from "grammy";

/**
 * Показывает «печатает…» в чате на время выполнения work.
 * Индикатор Telegram гаснет через ~5 с — продлеваем каждые 4 с.
 */
export async function withTyping<T>(api: Api, chatId: number, work: () => Promise<T>): Promise<T> {
	// сбой индикатора не должен ронять обработку сообщения
	const send = (): void => {
		api.sendChatAction(chatId, "typing").catch(() => {});
	};
	send();
	const timer = setInterval(send, 4000);
	try {
		return await work();
	} finally {
		clearInterval(timer);
	}
}
