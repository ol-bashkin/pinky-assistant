import type { Context, NextFunction } from "grammy";

/**
 * Единственная граница доверия бота: апдейты не от владельца молча
 * отбрасываются. Вешается на bot.use() до любых обработчиков, поэтому
 * новые хендлеры защищены автоматически.
 */
export function ownerOnly(ownerId: number) {
	return async (ctx: Context, next: NextFunction): Promise<void> => {
		if (ctx.from?.id !== ownerId) {
			return;
		}
		await next();
	};
}
