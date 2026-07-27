import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runMigrations } from "../../src/memory/db.js";
import { SettingsStore, TUNABLE_ALIASES } from "../../src/settings-store.js";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../migrations", import.meta.url));

let db: Database.Database;
let store: SettingsStore;

function createTempDb(): Database.Database {
	const database = new Database(":memory:");
	database.pragma("foreign_keys = ON");
	return database;
}

/** Сколько строк лежит в settings — прямая проверка «в БД ничего не записано». */
function settingsRowCount(): number {
	const row = db.prepare("SELECT COUNT(*) AS n FROM settings").get() as { n: number };
	return row.n;
}

beforeEach(() => {
	db = createTempDb();
	// Миграция 003 создаёт таблицу settings
	runMigrations(db, MIGRATIONS_DIR);
	store = new SettingsStore(db, {
		max_context_messages: 20,
		session_idle_seconds: 1800,
	});
});

afterEach(() => {
	db.close();
});

describe("SettingsStore", () => {
	describe("getEffective", () => {
		it("возвращает дефолт при отсутствии оверрайда", () => {
			expect(store.getEffective("max_context_messages")).toBe(20);
			expect(store.getEffective("session_idle_seconds")).toBe(1800);
		});

		it("возвращает оверрайд из БД, если есть", () => {
			store.apply("context", "50");
			expect(store.getEffective("max_context_messages")).toBe(50);
		});

		it("читает из БД на каждый вызов (без кэша)", () => {
			store.apply("context", "30");
			expect(store.getEffective("max_context_messages")).toBe(30);

			// Прямое изменение БД (не через apply)
			db.prepare("UPDATE settings SET value = ? WHERE key = ?").run("60", "max_context_messages");

			// Следующий вызов getEffective видит новое значение
			expect(store.getEffective("max_context_messages")).toBe(60);
		});

		it("разные экземпляры стора на одной БД видят одно значение", () => {
			store.apply("idle", "3600");

			const store2 = new SettingsStore(db, {
				max_context_messages: 20,
				session_idle_seconds: 1800,
			});

			expect(store2.getEffective("session_idle_seconds")).toBe(3600);
		});
	});

	describe("apply", () => {
		describe("context (целые числа)", () => {
			it("принимает целое число", () => {
				const msg = store.apply("context", "25");
				expect(msg).toBe("Готово: сколько последних сообщений помнить — теперь 25 сообщений.");
				expect(store.getEffective("max_context_messages")).toBe(25);
			});

			it("отвергает '25abc' (не целое)", () => {
				expect(() => store.apply("context", "25abc")).toThrowError(
					/не понял значение «25abc» для «context»/,
				);
				// префикс не взят (parseInt вернул бы 25), в БД ничего не записано
				expect(settingsRowCount()).toBe(0);
				expect(store.getEffective("max_context_messages")).toBe(20);
			});

			it("отвергает нечисловое значение", () => {
				expect(() => store.apply("context", "много")).toThrowError(
					/не понял значение «много» для «context»/,
				);
				expect(settingsRowCount()).toBe(0);
			});

			it("принимает нижний диапазон 1 включительно", () => {
				store.apply("context", "1");
				expect(store.getEffective("max_context_messages")).toBe(1);
			});

			it("принимает верхний диапазон 100 включительно", () => {
				store.apply("context", "100");
				expect(store.getEffective("max_context_messages")).toBe(100);
			});

			it("отвергает ниже 1", () => {
				expect(() => store.apply("context", "0")).toThrowError(
					/должно быть в диапазоне 1 сообщений–100 сообщений/,
				);
			});

			it("отвергает выше 100", () => {
				expect(() => store.apply("context", "101")).toThrowError(
					/должно быть в диапазоне 1 сообщений–100 сообщений/,
				);
			});
		});

		describe("idle (длительности)", () => {
			it("принимает часы: '6h' → 21600", () => {
				const msg = store.apply("idle", "6h");
				expect(msg).toBe("Готово: через сколько тишины сворачивать беседу — теперь 6 ч.");
				expect(store.getEffective("session_idle_seconds")).toBe(21600);
			});

			it("принимает минуты: '90m' → 5400", () => {
				const msg = store.apply("idle", "90m");
				expect(msg).toBe("Готово: через сколько тишины сворачивать беседу — теперь 90 мин.");
				expect(store.getEffective("session_idle_seconds")).toBe(5400);
			});

			it("принимает секунды: '900s' → 900 (15 мин)", () => {
				const msg = store.apply("idle", "900s");
				expect(msg).toBe("Готово: через сколько тишины сворачивать беседу — теперь 15 мин.");
				expect(store.getEffective("session_idle_seconds")).toBe(900);
			});

			it("разбирает секундный суффикс '30s' (30 < 600 — отказ по диапазону, не по разбору)", () => {
				// значение прочитано как 30 секунд: ошибка про диапазон, а не «не понял значение»
				expect(() => store.apply("idle", "30s")).toThrowError(
					/«idle» должно быть в диапазоне 10 мин–24 ч/,
				);
				expect(settingsRowCount()).toBe(0);
			});

			it("принимает голые секунды: '3600' → 3600", () => {
				const msg = store.apply("idle", "3600");
				expect(msg).toBe("Готово: через сколько тишины сворачивать беседу — теперь 1 ч.");
				expect(store.getEffective("session_idle_seconds")).toBe(3600);
			});

			it("игнорирует регистр и пробелы", () => {
				store.apply("idle", " 2H ");
				expect(store.getEffective("session_idle_seconds")).toBe(7200);

				store.apply("idle", " 30M ");
				expect(store.getEffective("session_idle_seconds")).toBe(1800);
			});

			it("принимает нижний диапазон 600 секунд включительно", () => {
				store.apply("idle", "600");
				expect(store.getEffective("session_idle_seconds")).toBe(600);
			});

			it("принимает верхний диапазон 86400 секунд включительно", () => {
				store.apply("idle", "86400");
				expect(store.getEffective("session_idle_seconds")).toBe(86400);
			});

			it("отвергает ниже 600", () => {
				expect(() => store.apply("idle", "599")).toThrowError(
					/должно быть в диапазоне 10 мин–24 ч/,
				);
				expect(settingsRowCount()).toBe(0);
			});

			it("отвергает '5m' (300 секунд при минимуме 600)", () => {
				expect(() => store.apply("idle", "5m")).toThrowError(
					/«idle» должно быть в диапазоне 10 мин–24 ч/,
				);
				expect(settingsRowCount()).toBe(0);
			});

			it("отвергает выше 86400", () => {
				expect(() => store.apply("idle", "86401")).toThrowError(
					/должно быть в диапазоне 10 мин–24 ч/,
				);
				expect(settingsRowCount()).toBe(0);
			});
		});

		describe("нефинитные значения", () => {
			// design §4: Number.isFinite стоит в парсере ДО проверки диапазона —
			// иначе «infh» записал бы Infinity, а «nanh» прошёл бы как NaN.
			it("отвергает 'infh' (не число)", () => {
				expect(() => store.apply("idle", "infh")).toThrowError(
					/не понял значение «infh» для «idle»/,
				);
				// процесс жив, в БД ничего не записано, действует дефолт
				expect(settingsRowCount()).toBe(0);
				expect(store.getEffective("session_idle_seconds")).toBe(1800);
			});

			it("отвергает 'nanh' (не число)", () => {
				expect(() => store.apply("idle", "nanh")).toThrowError(
					/не понял значение «nanh» для «idle»/,
				);
				expect(settingsRowCount()).toBe(0);
				expect(store.getEffective("session_idle_seconds")).toBe(1800);
			});

			it("отвергает голое 'inf'", () => {
				expect(() => store.apply("idle", "inf")).toThrowError(/не понял значение «inf» для «idle»/);
				expect(settingsRowCount()).toBe(0);
			});

			it("отвергает 'Infinity' и 'Infinityh'", () => {
				expect(() => store.apply("idle", "Infinity")).toThrowError(/не понял значение/);
				expect(() => store.apply("idle", "Infinityh")).toThrowError(/не понял значение/);
				expect(settingsRowCount()).toBe(0);
				expect(store.getEffective("session_idle_seconds")).toBe(1800);
			});

			it("отвергает переполнение '1e999h' (Number даёт Infinity)", () => {
				expect(() => store.apply("idle", "1e999h")).toThrowError(
					/не понял значение «1e999h» для «idle»/,
				);
				expect(settingsRowCount()).toBe(0);
			});
		});

		describe("неизвестный алиас", () => {
			it("отвергает неизвестный алиас", () => {
				expect(() => store.apply("unknown", "100")).toThrowError(
					/не знаю настройку «unknown». Доступны: context, idle/,
				);
				expect(settingsRowCount()).toBe(0);
			});

			it("отвергает check_interval — он меняется только через config.yaml", () => {
				expect(() => store.apply("check_interval", "30")).toThrowError(
					/не знаю настройку «check_interval». Доступны: context, idle/,
				);
				expect(settingsRowCount()).toBe(0);
			});
		});

		describe("upsert", () => {
			it("новое значение вставляется в пустую таблицу", () => {
				store.apply("context", "50");
				expect(store.getEffective("max_context_messages")).toBe(50);
			});

			it("повторное изменение заменяет старое значение (одна строка, не две)", () => {
				store.apply("context", "50");
				expect(store.getEffective("max_context_messages")).toBe(50);

				store.apply("context", "75");
				expect(store.getEffective("max_context_messages")).toBe(75);

				const rows = db
					.prepare("SELECT key, value FROM settings WHERE key = 'max_context_messages'")
					.all() as { key: string; value: string }[];
				expect(rows).toEqual([{ key: "max_context_messages", value: "75" }]);
			});
		});
	});

	describe("describe", () => {
		it("показывает текущие значения и подсказку", () => {
			const desc = store.describe();
			expect(desc).toContain("Текущие настройки:");
			expect(desc).toContain("• context —");
			expect(desc).toContain("• idle —");
			expect(desc).toContain("Изменить: /set context 25 · /set idle 6h");
		});

		it("показывает оверрайженные значения", () => {
			store.apply("context", "50");
			store.apply("idle", "7200");

			const desc = store.describe();
			expect(desc).toContain("50 сообщений");
			expect(desc).toContain("2 ч");
		});

		it("показывает дефолты при отсутствии оверрайдов", () => {
			const desc = store.describe();
			// context дефолт = 20
			expect(desc).toContain("20 сообщений");
			// idle дефолт = 1800 = 30 мин
			expect(desc).toContain("30 мин");
		});
	});

	describe("текст подтверждения", () => {
		it("для context включает подпись и значение", () => {
			const msg = store.apply("context", "42");
			expect(msg).toBe("Готово: сколько последних сообщений помнить — теперь 42 сообщений.");
		});

		it("для idle форматирует в часы, если кратно 3600", () => {
			const msg = store.apply("idle", "3600");
			expect(msg).toContain("1 ч");
		});

		it("для idle форматирует в минуты, если кратно 60 но не 3600", () => {
			const msg = store.apply("idle", "1200");
			expect(msg).toContain("20 мин");
		});

		it("для idle форматирует в секундах, если не кратно 60", () => {
			const msg = store.apply("idle", "3661");
			expect(msg).toContain("3661 с");
		});
	});

	describe("TUNABLE_ALIASES", () => {
		it("содержит ровно два алиаса в порядке сводки", () => {
			// список — вход схемы инструмента update_setting и текста «Доступны: …»
			expect(TUNABLE_ALIASES).toEqual(["context", "idle"]);
		});
	});
});
