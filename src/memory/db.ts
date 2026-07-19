import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";

export function openDb(dbPath: string): Database.Database {
	const db = new Database(dbPath);
	db.pragma("foreign_keys = ON");
	// второй писатель в memory.db появится на этапе 3; ждём блокировку, а не падаем сразу
	db.pragma("busy_timeout = 5000");
	return db;
}

export function runMigrations(db: Database.Database, migrationsDir: string): void {
	db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
	const row = db
		.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_version")
		.get() as {
		version: number;
	};
	const current = row.version;

	const files = readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".sql"))
		.sort();
	for (const file of files) {
		const version = Number.parseInt(file.split("_")[0] ?? "", 10);
		if (Number.isNaN(version)) {
			throw new Error(`Не могу разобрать номер миграции из имени файла: ${file}`);
		}
		if (version > current) {
			db.exec(readFileSync(join(migrationsDir, file), "utf8"));
			db.prepare("INSERT INTO schema_version VALUES (?)").run(version);
		}
	}
}
