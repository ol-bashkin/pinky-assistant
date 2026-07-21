/**
 * Идемпотентная инициализация скелета vault — порт bot/vault/init.py.
 * Шаблоны _profile.md и tasks.md — дословно из референса.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatDate } from "../time.js";

export const SKELETON_DIRS = [
	"daily",
	"conversations",
	"people",
	"projects",
	"topics",
	"media",
	"notes",
] as const;

const PROFILE_TEMPLATE = `---
created: {date}
type: profile
---

# Профиль

## Кто я

## Интересы

## Текущие темы
`;

const TASKS_TEMPLATE = "# Задачи\n";

/** Идемпотентно достраивает скелет vault; существующие файлы не трогает. */
export function initVault(vaultPath: string, timeZone: string): void {
	mkdirSync(vaultPath, { recursive: true });
	for (const name of SKELETON_DIRS) {
		mkdirSync(join(vaultPath, name), { recursive: true });
	}
	const profile = join(vaultPath, "_profile.md");
	if (!existsSync(profile)) {
		const date = formatDate(new Date(), timeZone);
		writeFileSync(profile, PROFILE_TEMPLATE.replace("{date}", date), "utf8");
	}
	const tasks = join(vaultPath, "tasks.md");
	if (!existsSync(tasks)) {
		writeFileSync(tasks, TASKS_TEMPLATE, "utf8");
	}
}
