# stage-1-skeleton — Design

## Context

Репозиторий пуст (docs + openspec). Целевая структура и правила зависимостей
заданы docs/architecture.md, тулинг — docs/dev.md. Поведенческий референс —
питон-репо на срезе деплоя этапа 1 (коммит `392f3e2` в `../pinky_py`):
aiogram + aiohttp + sqlite3 + Anthropic SDK. Порт переводит обвязку на
grammY + node:http + better-sqlite3 + Anthropic TS SDK, поведение сохраняет.

## Goals / Non-Goals

**Goals:**

- Рабочий бот: диалог с Claude, слой-1 память, owner-only, Docker.
- Поведенческий паритет со срезом питон-этапа-1 (см. delta-спеки).
- Несущие границы по architecture.md с первого коммита: `LLMProvider`,
  `MemoryStore`, тонкие хендлеры, composition root в `main.ts`.
- Полный тулинг по dev.md: ESM, tsc strict, biome, vitest, husky.

**Non-Goals:**

- Vault, tools, tool-цикл в адаптере (этап 2).
- Prompt-сборка с датой/профилем/правилами tools (`prompt.ts` появится на
  этапе 2 вместе с tools; system prompt этапа 1 — только personality).
- Сворачивание бесед, scheduler, settings-store (этап 3).
- Деплой в прод (только по паритету — docs/migration.md).

## Decisions

### 1. Структура сразу по architecture.md, но с одним отличием от питона

Питон-этап-1 держал весь цикл turn'а в хендлере. architecture.md для TS
требует центр в `orchestrator.ts`: `handlers/messages.ts` переводит апдейт в
вызов `orchestrator.handleTurn(text) -> string[]` и отправляет результат;
сам цикл (ensure conversation → save → context → LLM → save → split) живёт в
оркестраторе и тестируется фейковым `LLMProvider` без Telegram.
Это не отклонение от паритета (поведение то же), а следование
задокументированной целевой структуре — переносить питонью компоновку,
чтобы потом перекладывать, было бы двойной работой.

Модули этапа 1: `main.ts`, `config.ts`, `middlewares.ts`, `orchestrator.ts`,
`handlers/` (messages, commands, typing), `llm/` (types + claude),
`memory/` (db, store), `migrations/001_init.sql`.

### 2. Webhook: grammY `webhookCallback` поверх `node:http`

Два маршрута (POST webhook-путь, GET `/health`) не оправдывают Express/Hono —
голый `node:http` с ручным роутингом. grammY даёт `webhookCallback(bot,
"http", ...)` с поддержкой `secretToken` — верификация
`X-Telegram-Bot-Api-Secret-Token` на стороне библиотеки. Точную сигнатуру и
поведение таймаута обработки сверить с актуальными доками grammY (Context7)
при реализации, не по памяти.

Секрет и путь — как в питоне: секрет из `WEBHOOK_SECRET` или случайный на
старте (`crypto.randomBytes(32).toString("base64url")`); путь —
`/webhook/<sha256(secret).hex[:32]>`. Путь — производный слаг, а не сам
секрет: URL попадает в access-логи nginx, знание пути не должно позволять
подделать запрос. Без `WEBHOOK_HOST` — long polling (`bot.start()`), режим
разработки.

### 3. better-sqlite3: одно соединение, синхронно

Питон открывал соединение на каждую операцию (идиома sqlite3 + asyncio);
better-sqlite3 идиоматично держит одно соединение на процесс — так и делаем,
поведение неотличимо (один процесс, один писатель). Синхронность — фича
(dev.md): не оборачивать в промисы. `PRAGMA busy_timeout = 5000` и
`PRAGMA foreign_keys = ON` — как в питоне (второй писатель появится на
этапе 3). Раннер миграций — прямой порт: таблица `schema_version`,
`migrations/NNN_*.sql` по возрастанию, применяются версии > текущей.

### 4. Конфиг: zod вместо ручных проверок, ошибки — те же

Питон валидировал руками с внятными русскими ошибками. TS: zod-схема
(`z.coerce.number().int()` для `owner_id` — в питоне `int(raw)` принимал и
строку), но тексты ключевых ошибок сохраняем содержательно: «нет owner_id…
(узнать можно у @userinfobot)», «owner_id должен быть числом», «конфиг пуст
или не YAML-словарь». Fail-fast до подключения к Telegram. YAML — пакет
`yaml`; BOM снимается при чтении (`utf-8-sig`-поведение питона: конфиги с
Windows могут нести BOM). `.env` — dotenv, загружается до резолва путей,
чтобы работали `PINKY_*`-оверрайды.

### 5. `LLMProvider` этапа 1 — без tools

Сигнатура `chat(system: string, messages: ChatMessage[]): Promise<string>` —
как в питон-срезе. Параметр `tools` появится на этапе 2 вместе с tool-циклом
(опциональный — расширение обратносовместимо). Закладывать пустой параметр
сейчас — спекуляция, противоречит «границу заложить, реализацию отложить»:
граница — сам интерфейс, он есть.

### 6. Логи: pino

`pino` в JSON (dev.md), уровень INFO; `docker logs` — единственное место
наблюдения. Питоний `logging.basicConfig` — не паритетное поведение,
а обвязка.

### 7. Docker: node:24-slim, пользователь `node` (uid 1000)

Официальный образ node уже содержит пользователя `node` с uid 1000 —
совпадает с deploy-пользователем VPS (как питоний `useradd --uid 1000`);
свой не создаём. Сборка в одном образе по dev.md: `npm ci` → `tsc` →
`npm prune --omit=dev`. `/data` и `/vault` создаются и отдаются `node`.
HEALTHCHECK — `GET /health` (в webhook-режиме; в polling статус будет
unhealthy — осознанно, как в питоне). compose — из architecture.md, но без
ssh-волюма (деплой-ключ Gitea — этап 2, как и в питоне).

### 8. Версии зависимостей — только из registry

Runtime: grammy, @anthropic-ai/sdk, better-sqlite3, zod, yaml, dotenv, pino.
Dev: typescript, tsx, vitest, @biomejs/biome, husky, lint-staged,
@types/better-sqlite3. Конкретные версии на момент написания дизайна НЕ
фиксируются — первый шаг реализации сверяет каждую через
`npm view <pkg> version`, синтаксис конфигов (biome, vitest, tsconfig под
Node 24) — через Context7.

## Risks / Trade-offs

- **[better-sqlite3 × Node 24 ABI]** нативный модуль может не иметь prebuilt
  под свежий Node в slim-образе → на реализации проверить `npm ci` внутри
  Docker-сборки; фолбэк — build-toolchain (python3, make, g++) в слое сборки.
- **[Долгий LLM-вызов внутри webhook-запроса]** Telegram ретраит апдейт, если
  ответ не пришёл быстро; питон жил с обработкой в запросе. Сверить механизм
  таймаута `webhookCallback` по докам grammY; при расхождении с питоньим
  поведением — выбрать настройку, дающую то же «ждём обработку» (один
  пользователь, вебхук за nginx — нагрузки нет).
- **[grammY vs aiogram семантика]** типы апдейтов и фильтры различаются
  (например, «только текст» — `message:text`); паритет проверяется
  сценариями спек, не построчным сравнением.
- **[Windows-разработка]** сигналы SIGTERM в Node на Windows ограничены —
  graceful shutdown проверяется в Docker (Linux), локально достаточно Ctrl+C.

## Migration Plan

Не деплоится: ветка `feat/stage-1-skeleton` → squash-мерж в `main`.
Прод (VPS) остаётся на питоне до милстоуна паритета. Данные не мигрируются
(TS начинает со своей `001_init.sql` — docs/migration.md).

## Open Questions

- Нет блокирующих. Уточнения на реализации: точная сигнатура
  `webhookCallback` и настройка таймаута (Context7), prebuilt better-sqlite3
  под Node 24.
