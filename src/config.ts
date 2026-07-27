import { existsSync, readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

export interface ResolvedPaths {
	dbPath: string;
	configPath: string;
	personalityPath: string;
}

/** Пути с контейнерными дефолтами; PINKY_* позволяют запуск без Docker. */
export function resolvePaths(): ResolvedPaths {
	return {
		dbPath: process.env.PINKY_DB_PATH ?? "/data/memory.db",
		configPath: process.env.PINKY_CONFIG_PATH ?? "/app/config.yaml",
		personalityPath: process.env.PINKY_PERSONALITY_PATH ?? "/app/personality.md",
	};
}

export interface LLMConfig {
	model: string;
	maxContextMessages: number;
	maxTokens: number;
}

export interface VaultConfig {
	pullIntervalSeconds: number;
}

export interface SessionConfig {
	idleSeconds: number;
	checkIntervalMinutes: number;
	minMessagesForSummary: number;
	minWrapIntervalMinutes: number;
	summaryMaxAttempts: number;
}

export interface Settings {
	telegramToken: string;
	anthropicApiKey: string;
	webhookHost: string;
	webhookSecret: string;
	ownerId: number;
	botName: string;
	vaultPath: string;
	timezone: string;
	llm: LLMConfig;
	vault: VaultConfig;
	session: SessionConfig;
	personality: string;
}

const llmSchema = z.object({
	model: z.string().default("claude-sonnet-4-6"),
	max_context_messages: z.number().int().positive().default(15),
	max_tokens: z.number().int().positive().default(4096),
});

const vaultSchema = z.object({
	pull_interval_seconds: z.number().int().positive().default(300),
});

const sessionSchema = z.object({
	idle_seconds: z.number().int().positive().default(14400),
	check_interval_minutes: z
		.number()
		.int()
		.positive()
		.max(60, { message: "должно быть не больше 60 (croner не поддерживает шаги > 60)" })
		.default(15),
	min_messages_for_summary: z.number().int().positive().default(4),
	min_wrap_interval_minutes: z.number().int().positive().default(15),
	summary_max_attempts: z.number().int().positive().default(5),
});

function isValidTimezone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone });
		return true;
	} catch {
		return false;
	}
}

const configSchema = z.object({
	owner_id: z.coerce.number().int(),
	bot_name: z.string().default("Pinky"),
	vault_path: z.string().default("/vault"),
	timezone: z
		.string()
		.refine(isValidTimezone, "не является валидной IANA-таймзоной (пример: Europe/Moscow)")
		.default("UTC"),
	// пустой ключ секции (`llm:`/`vault:`/`session:`) в YAML даёт null — считаем его отсутствием
	llm: z.preprocess((v) => v ?? {}, llmSchema).prefault({}),
	vault: z.preprocess((v) => v ?? {}, vaultSchema).prefault({}),
	session: z.preprocess((v) => v ?? {}, sessionSchema).prefault({}),
});

/** Конфиги, отредактированные на Windows, могут содержать BOM (utf-8-sig). */
function readTextTolerant(path: string): string {
	return readFileSync(path, "utf8").replace(/^\uFEFF/, "");
}

function requireEnv(name: string): string {
	const value = process.env[name];
	if (!value) {
		throw new Error(`Переменная окружения ${name} не задана (см. instances/template/.env.example)`);
	}
	return value;
}

export function loadSettings(configPath: string, personalityPath: string): Settings {
	const raw: unknown = parseYaml(readTextTolerant(configPath));
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		throw new Error(
			`Конфиг ${configPath} пуст или не является YAML-словарём; ` +
				`минимум нужен owner_id (см. instances/template/config.yaml.example)`,
		);
	}

	// owner_id проверяется до zod — ради внятных ошибок с путём файла
	const ownerIdRaw = (raw as Record<string, unknown>).owner_id;
	if (ownerIdRaw === undefined || ownerIdRaw === null) {
		throw new Error(
			`В ${configPath} нет owner_id — Telegram user ID владельца ` +
				`(узнать можно у @userinfobot)`,
		);
	}
	if (!Number.isInteger(Number(ownerIdRaw))) {
		throw new Error(
			`owner_id в ${configPath} должен быть числом, получено: ${JSON.stringify(ownerIdRaw)}`,
		);
	}

	let cfg: z.infer<typeof configSchema>;
	try {
		cfg = configSchema.parse(raw);
	} catch (err) {
		if (err instanceof z.ZodError) {
			const details = err.issues
				.map((issue) => `${issue.path.join(".") || "(корень)"}: ${issue.message}`)
				.join("; ");
			throw new Error(`Невалидный конфиг ${configPath}: ${details}`);
		}
		throw err;
	}

	const personality = existsSync(personalityPath) ? readTextTolerant(personalityPath) : "";

	return {
		telegramToken: requireEnv("TELEGRAM_TOKEN"),
		anthropicApiKey: requireEnv("ANTHROPIC_API_KEY"),
		webhookHost: process.env.WEBHOOK_HOST ?? "",
		webhookSecret: process.env.WEBHOOK_SECRET ?? "",
		ownerId: cfg.owner_id,
		botName: cfg.bot_name,
		vaultPath: cfg.vault_path,
		timezone: cfg.timezone,
		llm: {
			model: cfg.llm.model,
			maxContextMessages: cfg.llm.max_context_messages,
			maxTokens: cfg.llm.max_tokens,
		},
		vault: {
			pullIntervalSeconds: cfg.vault.pull_interval_seconds,
		},
		session: {
			idleSeconds: cfg.session.idle_seconds,
			checkIntervalMinutes: cfg.session.check_interval_minutes,
			minMessagesForSummary: cfg.session.min_messages_for_summary,
			minWrapIntervalMinutes: cfg.session.min_wrap_interval_minutes,
			summaryMaxAttempts: cfg.session.summary_max_attempts,
		},
		personality,
	};
}
