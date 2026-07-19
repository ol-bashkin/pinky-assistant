---
title: Гигиена разработки
created: 2026-06-04
updated: 2026-07-19
status: active
---

# Гигиена разработки

## Рантайм и зависимости

**Node 24 (LTS)**, TypeScript, сборка `tsc` в `dist/`.

**`npm`** — менеджер зависимостей. Идёт с Node, lockfile из коробки,
`npm ci` даёт воспроизводимые сборки в Docker. pnpm/bun не тащим —
на одном маленьком приложении выигрыша нет (принцип пропорциональности).

**Версии — не из памяти модели.** Перед добавлением зависимости —
`npm view <pkg> version`; формат конфигов инструментов — по текущим докам
(Context7), не по выученному: память модели отстаёт на месяцы (на июль 2026
это уже TypeScript 7 с нативным tsc, vitest 4, zod 4, biome 2.5). Ориентир —
самое свежее, что работает на актуальном LTS Node.

```bash
npm ci             # установить строго из lockfile
npm install <pkg>  # добавить зависимость
npm test           # запустить тесты
```

В Docker (dev-зависимости нужны только на сборку):
```dockerfile
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
```

Вся конфигурация — в `package.json` + `tsconfig.json` + `biome.json`.

---

## Node-гигиена

Продакшн-примитивы, заложенные с первого дня — дешёвые сейчас, дорогие задним
числом:

1. **ESM сразу.** `"type": "module"` + `moduleResolution: "NodeNext"`.
   better-sqlite3 — CJS с нативным модулем, из ESM берётся дефолт-импортом.
2. **Синхронность better-sqlite3 — фича.** На одном пользователе event loop
   свободен, транзакции проще. Не оборачивать в промисы карго-культом.
   Единственный кандидат на блокировку CPU — эмбеддинги при реиндексе
   (этап 4); станет заметно — worker_threads, не заранее.
3. **Graceful shutdown.** `docker stop` шлёт SIGTERM, через 10 с — SIGKILL.
   Обработчик: остановить webhook-сервер, дописать буфер беседы в SQLite,
   `db.close()`. Незакрытая беседа переживает рестарт, только если shutdown
   честно её сбрасывает (персист буфера — docs/spec.md, механика слоя 2).
4. **Crash-only.** `unhandledRejection` / `uncaughtException` → лог +
   `process.exit(1)`; `restart: unless-stopped` поднимет. Не глотать, не
   продолжать в неопределённом состоянии.
5. **Fail fast на старте.** Zod-валидация `config.yaml` и env до подключения
   к Telegram — внятная ошибка сразу, а не через час в рантайме.
6. **pino** — структурные JSON-логи; `docker logs` — единственное место
   наблюдения.

---

## Линтинг и форматирование

**`biome`** — единая утилита вместо eslint + prettier (тот же ход, что
ruff вместо flake8 + black + isort в питон-версии).

```jsonc
// biome.json
{
  "formatter": { "lineWidth": 100 },
  "linter": { "rules": { "recommended": true } }
}
```

**`tsc --noEmit`** в strict-режиме — проверка типов (роль mypy). Особенно
полезна для абстракций `LLMProvider` и `MemoryStore` — ловит несовместимость
адаптеров на этапе разработки. На рантайм-границах (config.yaml, схемы
инструментов) типы подкрепляются zod — статика и валидация из одного источника.

```jsonc
// tsconfig.json (ключевое)
{
  "compilerOptions": {
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "outDir": "dist"
  }
}
```

---

## Pre-commit

**husky + lint-staged** (роль pre-commit-фреймворка):

```json
// package.json
"lint-staged": {
  "*.ts": "biome check --write"
}
```

```sh
# .husky/pre-commit
npx lint-staged
npm run typecheck   # tsc по всему проекту: типы межфайловы
```

Установка:
```bash
npm install -D husky lint-staged
npx husky init
```

---

## Тесты

**`vitest`** — TS из коробки, нативный async, без транспиляционной обвязки.

```ts
// vitest.config.ts
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tests/**/*.test.ts"] },
});
```

### Что тестировать

**Юнит-тесты** — чистые функции, без I/O:
- Парсинг и сериализация markdown / frontmatter (gray-matter)
- Построение промпта (сборка контекста из трёх слоёв)
- Детект конца беседы (слой 2)
- Логика миграций схемы

**Интеграционные тесты** — с реальным SQLite (не мок):
- `MemoryStore.add` / `.search` — vec-поиск должен работать на реальных
  данных (better-sqlite3 + sqlite-vec)
- Vault-операции: запись файла, git commit, чтение

### Что НЕ тестировать

- Telegram handlers напрямую — тяжело поднять, мало пользы
- Claude API — стоит денег, вывод нефиксируем; мокать на уровне `LLMProvider`

### Структура

```
tests/
├── unit/
│   ├── prompt-builder.test.ts
│   ├── session-detection.test.ts
│   └── migrations.test.ts
└── integration/
    ├── memory-store.test.ts
    └── vault-writer.test.ts
```

---

## Git flow

Trunk-based с feature branches:

- `main` — всегда деплоится; только рабочий код
- `feat/stage-1-skeleton`, `feat/stage-2-vault` — ветки по этапам из спецификации
- Мерж через squash — история `main` чистая

Коммит-конвенция (conventional commits, без строгости):
```
feat(vault): add create_note tool
fix(memory): correct chunk overlap in indexing
chore(docker): add healthcheck to bot service
```

---

## npm-скрипты

```jsonc
// package.json
"scripts": {
  "build": "tsc",
  "typecheck": "tsc --noEmit",
  "lint": "biome check .",
  "test": "vitest run",
  "dev": "tsx watch src/main.ts"
}
```

Запуск инстанса — через compose, как в `docs/architecture.md`:
```bash
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d bot
```

---

## Ссылки

- Полная спецификация: `docs/spec.md`
- Архитектура и деплой: `docs/architecture.md`
