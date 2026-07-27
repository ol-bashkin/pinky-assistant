/**
 * Планировщик: croner-задачи на сворачивание и другие фоновые работы.
 * Композиция: зависимости передаются замыканием из composition root.
 * При старте реапер прогоняется один раз синхронно (досворачивание хвоста),
 * затем включается периодическая задача.
 *
 * design §8: croner даёт защиту от overrun из коробки, версия через Context7.
 */

import { Cron } from "croner";
import { logger } from "../logger.js";
import { type ReaperDeps, runIdleReaper } from "./reaper.js";

const log = logger.child({ module: "scheduler" });

/**
 * Запустить фоновый реапер: один раз синхронно при старте,
 * затем периодически на croner.
 *
 * @returns функция остановки для graceful shutdown
 */
export async function initializeScheduler(deps: ReaperDeps): Promise<() => void> {
	const { settings, settingsStore } = deps;
	const intervalMinutes = settings.session.checkIntervalMinutes;
	const timezone = settings.timezone;

	// Досворачивание хвоста: одна синхронная итерация до приёма сообщений
	log.info(
		{ idleSeconds: settingsStore.getEffective("session_idle_seconds"), intervalMinutes },
		"running initial reaper pass",
	);
	try {
		await runIdleReaper(deps);
	} catch (err) {
		log.error({ err }, "initial reaper pass failed");
		// Ошибка стартового прохода НЕ мешает боту подняться (design §3)
	}

	// Периодическая задача: паттерн каждые N минут в таймзоне бота
	// Паттерн croner: */15 * * * * = каждые 15 минут
	const pattern = `*/${intervalMinutes} * * * *`;

	const job = new Cron(
		pattern,
		{
			timezone,
			// Защита от наложения: не запускать новый проход, пока предыдущий не закончился
			protect: (self) => {
				log.warn(
					{ at: self.currentRun()?.toISOString() },
					"reaper run blocked (previous run still in progress)",
				);
			},
		},
		async () => {
			try {
				await runIdleReaper(deps);
			} catch (err) {
				log.error({ err }, "periodic reaper run failed");
				// Падение одного цикла не должно убить планировщик
			}
		},
	);

	log.info({ pattern, timezone, intervalMinutes }, "idle reaper scheduled");

	// Возвращаем функцию остановки для graceful shutdown
	return () => {
		log.info("stopping idle reaper");
		job.stop();
	};
}
