import "dotenv/config";
import { fileURLToPath } from "node:url";
import { Bot } from "grammy";
import { loadSettings, resolvePaths, type Settings } from "./config.js";
import { makeCommands } from "./handlers/commands.js";
import { makeMessages } from "./handlers/messages.js";
import { ClaudeAdapter } from "./llm/claude.js";
import { logger } from "./logger.js";
import { openDb, runMigrations } from "./memory/db.js";
import { MemoryStore } from "./memory/store.js";
import { ownerOnly } from "./middlewares.js";
import { Orchestrator } from "./orchestrator.js";
import { initializeScheduler } from "./scheduler/index.js";
import { createBotServer } from "./server.js";
import { SettingsStore } from "./settings-store.js";
import { periodicPull, VaultGit } from "./vault/git.js";
import { initVault } from "./vault/init.js";
import { resolveWebhookSecretAndPath } from "./webhook.js";

const log = logger.child({ module: "main" });

const MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

// crash-only (docs/dev.md): не продолжать в неопределённом состоянии,
// restart: unless-stopped поднимет процесс заново
process.on("unhandledRejection", (reason) => {
	log.fatal({ err: reason }, "unhandledRejection");
	process.exit(1);
});
process.on("uncaughtException", (err) => {
	log.fatal({ err }, "uncaughtException");
	process.exit(1);
});

async function main(): Promise<void> {
	const paths = resolvePaths();
	const settings = loadSettings(paths.configPath, paths.personalityPath);

	// скелет vault и git-репо — строго до приёма сообщений
	initVault(settings.vaultPath, settings.timezone);
	const vaultGit = new VaultGit(settings.vaultPath, settings.botName);
	await vaultGit.ensureRepo();
	log.info("Vault ready");

	const db = openDb(paths.dbPath);
	runMigrations(db, MIGRATIONS_DIR);
	log.info("Migrations applied");

	const memory = new MemoryStore(db);
	// рантайм-оверрайды настроек: строго после runMigrations (таблицу settings
	// заводит миграция) и до сборки роутеров, оркестратора и планировщика —
	// все трое получают один и тот же экземпляр (design §11)
	const settingsStore = new SettingsStore(db, {
		max_context_messages: settings.llm.maxContextMessages,
		session_idle_seconds: settings.session.idleSeconds,
	});
	const llm = new ClaudeAdapter(
		settings.anthropicApiKey,
		settings.llm.model,
		settings.llm.maxTokens,
	);
	const orchestrator = new Orchestrator(settings, memory, llm, vaultGit, settingsStore);

	const bot = new Bot(settings.telegramToken);
	// подсказки команд необязательны для работы: сбой регистрации (блип сети,
	// 5xx от Telegram) не должен ронять старт и зацикливать контейнер.
	// bot.api.* не требует bot.init()
	try {
		await bot.api.setMyCommands([
			{ command: "start", description: "Поздороваться и начать беседу" },
			{ command: "end", description: "Свернуть беседу в выжимку" },
			{ command: "set", description: "Настройки: память и тайм-аут сворачивания" },
			{ command: "help", description: "Список команд" },
		]);
	} catch (err) {
		log.warn({ err }, "setMyCommands failed; command hints unavailable");
	}
	bot.use(ownerOnly(settings.ownerId));
	bot.use(makeCommands(settings, memory, llm, vaultGit, settingsStore));
	bot.use(makeMessages(orchestrator));

	// фоновый pull правок из Obsidian; ошибки итерации в лог, цикл живёт
	periodicPull(vaultGit, settings.vault.pullIntervalSeconds);

	// досворачивание хвоста и периодическая задача — строго до приёма апдейтов:
	// стартовый проход initializeScheduler делает синхронно и сам ловит его ошибки
	// (design stage-3, §8), второго вызова реапера здесь быть не должно
	const stopScheduler = await initializeScheduler({
		settings,
		memory,
		llm,
		vaultGit,
		settingsStore,
	});

	try {
		if (settings.webhookHost) {
			await serveWebhook(settings, bot, stopScheduler);
		} else {
			await servePolling(bot, stopScheduler);
		}
	} finally {
		db.close();
	}
}

async function serveWebhook(
	settings: Settings,
	bot: Bot,
	stopScheduler: () => void,
): Promise<void> {
	const { secret, path } = resolveWebhookSecretAndPath(settings.webhookSecret);
	await bot.init(); // webhookCallback не делает init сам (в отличие от bot.start)
	await bot.api.setWebhook(`${settings.webhookHost}${path}`, {
		secret_token: secret,
	});
	log.info({ host: settings.webhookHost }, "Webhook set");

	const server = createBotServer(bot, path, secret);
	server.listen(8080, "0.0.0.0", () => log.info("Listening on :8080"));

	// SIGTERM приходит от docker stop; сервер дожидается активных запросов
	await new Promise<void>((resolve) => {
		const stop = (): void => {
			log.info("Shutdown signal received, cleaning up");
			// периодика останавливается рядом с сервером: незавершённая джоба
			// не должна держать процесс
			stopScheduler();
			server.close(() => resolve());
		};
		process.once("SIGTERM", stop);
		process.once("SIGINT", stop);
	});
}

async function servePolling(bot: Bot, stopScheduler: () => void): Promise<void> {
	log.info("WEBHOOK_HOST not set — using polling (development mode)");
	const stop = (): void => {
		stopScheduler();
		void bot.stop();
	};
	process.once("SIGTERM", stop);
	process.once("SIGINT", stop);
	await bot.start();
}

main().catch((err) => {
	log.fatal({ err }, "startup failed");
	process.exit(1);
});
