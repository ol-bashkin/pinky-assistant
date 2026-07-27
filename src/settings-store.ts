import type { Database } from "better-sqlite3";

export type TunableKey = "max_context_messages" | "session_idle_seconds";

/**
 * Алиасы whitelist'а — под ними настройку знают владелец (/set) и LLM-инструмент.
 * Порядок фиксирован: он же порядок строк в сводке, вариантов в enum'е схемы
 * инструмента и в тексте «Доступны: …».
 *
 * Список и таблица TUNABLES ниже сверяются компилятором через
 * Record<TunableAlias, Tunable>: забытая строка и лишний ключ — ошибки типов.
 */
export const TUNABLE_ALIASES = ["context", "idle"] as const;

type TunableAlias = (typeof TUNABLE_ALIASES)[number];

/**
 * Одна запись whitelist'а: канонический ключ хранения, парсер, границы,
 * форматтер человекочитаемого значения и подпись.
 */
interface Tunable {
	readonly key: TunableKey; // каноническое имя (совпадает с полем config и ключом в БД)
	readonly parse: (raw: string) => number; // проверка диапазона — уже в apply()
	readonly minimum: number;
	readonly maximum: number;
	readonly fmt: (value: number) => string; // человекочитаемое значение
	readonly label: string; // для подтверждений и сводки
}

/**
 * Whitelist рантайм-настроек — единственный источник правды: добавить настройку
 * значит дописать сюда строку (и её алиас в TUNABLE_ALIASES).
 */
const TUNABLES: Record<TunableAlias, Tunable> = {
	context: {
		key: "max_context_messages",
		parse: parseInteger,
		minimum: 1,
		maximum: 100,
		fmt: (n) => `${n} сообщений`,
		label: "сколько последних сообщений помнить",
	},
	idle: {
		key: "session_idle_seconds",
		parse: parseDuration,
		minimum: 600,
		maximum: 86400,
		fmt: formatDuration,
		label: "через сколько тишины сворачивать беседу",
	},
};

function isTunableAlias(alias: string): alias is TunableAlias {
	return (TUNABLE_ALIASES as readonly string[]).includes(alias);
}

/**
 * Парсер целого числа. Number(), а не parseInt: parseInt («25abc») молча вернул бы 25.
 * Number.isInteger отсекает заодно NaN и Infinity.
 * @throws Error при пустом, нечисловом или дробном значении
 */
function parseInteger(raw: string): number {
	const s = raw.trim();
	if (!s) {
		throw new Error("пустое значение");
	}
	const n = Number(s);
	if (!Number.isInteger(n)) {
		throw new Error(`не целое число: ${raw}`);
	}
	return n;
}

const DURATION_FACTORS = { h: 3600, m: 60, s: 1 } as const;

/**
 * Парсер длительности: «6h» / «90m» / «30s» / «3600» (голые секунды) → секунды.
 * Регистр и окружающие пробелы не важны.
 *
 * Number.isFinite стоит ДО умножения и до проверки диапазона (design §4):
 * «infh» дало бы Infinity в БД, «nanh» — NaN, который провалил бы сравнение
 * с границами случайно правильным образом. Оба обязаны быть ошибкой разбора.
 * @throws Error при пустом, нечисловом или нефинитном значении
 */
function parseDuration(raw: string): number {
	const s = raw.trim().toLowerCase();
	if (!s) {
		throw new Error("пустое значение");
	}

	const suffix = s.at(-1);
	if (suffix === "h" || suffix === "m" || suffix === "s") {
		const head = s.slice(0, -1).trim();
		if (!head) {
			throw new Error("пустое значение");
		}
		const n = Number(head);
		if (!Number.isFinite(n)) {
			throw new Error(`не число: ${head}`);
		}
		return Math.trunc(n * DURATION_FACTORS[suffix]);
	}

	// голые секунды
	const n = Number(s);
	if (!Number.isInteger(n)) {
		throw new Error(`не целое число: ${raw}`);
	}
	return n;
}

/**
 * Длительность в самых крупных целых единицах: часы при кратности 3600,
 * иначе минуты при кратности 60, иначе секунды.
 */
function formatDuration(seconds: number): string {
	if (seconds % 3600 === 0) {
		return `${seconds / 3600} ч`;
	}
	if (seconds % 60 === 0) {
		return `${seconds / 60} мин`;
	}
	return `${seconds} с`;
}

/**
 * Чтение эффективного значения настройки (оверрайд из БД поверх дефолта config).
 */
export interface SettingsReader {
	/**
	 * Эффективное значение: строка из таблицы settings, иначе дефолт из конструктора.
	 * Ходит в БД на каждый вызов, без кэша — изменение действует без рестарта.
	 */
	getEffective(key: TunableKey): number;
}

/**
 * Изменение настроек с валидацией и человекочитаемыми ответами.
 */
export interface SettingsMutator {
	/**
	 * Провалидировать значение, записать оверрайд и вернуть подтверждение.
	 * @param alias короткий алиас настройки (context, idle)
	 * @param raw сырое значение как его ввёл владелец
	 * @returns текст подтверждения
	 * @throws Error при неизвестном алиасе, нечитаемом значении или выходе за диапазон
	 */
	apply(alias: string, raw: string): string;

	/** Сводка текущих значений и подсказка, как их менять. */
	describe(): string;
}

/**
 * Хранилище рантайм-оверрайдов настроек (memory.db) поверх дефолтов config.yaml.
 */
export class SettingsStore implements SettingsReader, SettingsMutator {
	constructor(
		private readonly db: Database,
		private readonly defaults: Record<TunableKey, number>,
	) {}

	getEffective(key: TunableKey): number {
		const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
			| { value: string }
			| undefined;
		// в таблицу пишет только apply() — там значение уже целое и в границах
		return row === undefined ? this.defaults[key] : Number(row.value);
	}

	apply(alias: string, raw: string): string {
		if (!isTunableAlias(alias)) {
			throw new Error(`не знаю настройку «${alias}». Доступны: ${TUNABLE_ALIASES.join(", ")}`);
		}
		const tunable = TUNABLES[alias];

		let value: number;
		try {
			value = tunable.parse(raw);
		} catch {
			throw new Error(`не понял значение «${raw}» для «${alias}»`);
		}

		if (value < tunable.minimum || value > tunable.maximum) {
			throw new Error(
				`«${alias}» должно быть в диапазоне ` +
					`${tunable.fmt(tunable.minimum)}–${tunable.fmt(tunable.maximum)}`,
			);
		}

		this.db
			.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)")
			.run(tunable.key, String(value));

		return `Готово: ${tunable.label} — теперь ${tunable.fmt(value)}.`;
	}

	describe(): string {
		const lines = ["Текущие настройки:"];
		for (const alias of TUNABLE_ALIASES) {
			const tunable = TUNABLES[alias];
			const value = tunable.fmt(this.getEffective(tunable.key));
			lines.push(`• ${alias} — ${value} (${tunable.label})`);
		}
		lines.push("");
		lines.push("Изменить: /set context 25 · /set idle 6h");
		return lines.join("\n");
	}
}
