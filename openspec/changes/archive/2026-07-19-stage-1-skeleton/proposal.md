# stage-1-skeleton — Proposal

## Why

TS-репозиторий пуст (docs + openspec), а милстоун деплоя — паритет с живым
питон-инстансом (docs/migration.md). Этап 1 — первый шаг порта: рабочий скелет
«grammY-бот ↔ Claude», с которым уже можно болтать как в чате. Он закладывает
все несущие границы (LLMProvider, MemoryStore, owner-only, код/конфиг/данные),
на которые встанут этапы 2–3.

Поведенческий референс — срез питон-репо на момент деплоя этапа 1
(коммит `392f3e2`, этап 1 + аудит-фиксы): webhook с секретом, graceful
shutdown, SQLite-буфер беседы, typing-индикатор, UTF-16-нарезка ответов.
Что питон добавил позже (vault, tools, prompt-сборка, сворачивание,
настройки) — этапы 2–3, не этот change.

## What Changes

- **Новый Node-проект с нуля**: package.json (ESM, Node 24 LTS), tsconfig
  strict, biome, vitest, husky + lint-staged — по docs/dev.md.
- **Telegram-край (grammY)**: owner-only middleware (единственная граница
  доверия), обработчик текстовых сообщений, команды `/start` и `/new`,
  перехват неизвестных команд, typing-индикатор с keepalive, нарезка ответов
  по лимиту Telegram (4096 UTF-16 code units).
- **Webhook-режим**: секрет + производный путь-слаг, верификация
  `X-Telegram-Bot-Api-Secret-Token`, `/health`, порт 8080, graceful shutdown
  по SIGTERM/SIGINT; без `WEBHOOK_HOST` — long polling (dev-режим).
- **LLM-абстракция**: интерфейс `LLMProvider.chat(system, messages)` +
  `ClaudeAdapter` (Anthropic TS SDK): max_tokens с маркером обрезки,
  устойчивость к пустому ответу. Tool-цикл — этап 2.
- **Слой 1 памяти (SQLite)**: раннер миграций (`schema_version`,
  `migrations/001_init.sql` — `conversations` + `messages`), `MemoryStore`:
  активная беседа, сохранение реплик, контекст последних N сообщений.
  Буфер переживает рестарт контейнера по построению.
- **Конфиг**: `config.yaml` (zod, fail-fast: обязательный числовой
  `owner_id`, внятные ошибки) + `.env` (`TELEGRAM_TOKEN`,
  `ANTHROPIC_API_KEY`, `WEBHOOK_*`) + `personality.md`; `PINKY_*`-оверрайды
  путей для запуска без Docker; толерантность к BOM.
- **Коробка**: Dockerfile (non-root uid 1000, healthcheck), docker-compose
  с параметром `INSTANCE`, `instances/template/`, скрипты
  `new-instance.sh` / `update-all.sh` (бэкап базы с ротацией).

**Не входит** (следующие этапы): vault и запись заметок, tools,
prompt-сборка с датой/профилем (system prompt этапа 1 — только personality),
сворачивание бесед, scheduler, рантайм-настройки, RAG.

## Capabilities

### New Capabilities

- `telegram`: край Telegram — owner-only граница, приём сообщений и команд,
  typing-индикатор, нарезка и отправка ответов, webhook/polling-режимы,
  `/health`, graceful shutdown.
- `llm`: абстракция `LLMProvider` и её реализация `ClaudeAdapter` — вызов
  Claude API, обработка обрезки и пустых ответов.
- `memory`: SQLite-хранилище — миграции схемы, жизненный цикл бесед,
  персист сообщений, контекст слоя 1.
- `ops`: коробочность — конфигурация и fail-fast валидация, Docker-образ,
  compose с `INSTANCE`, шаблон инстанса, скрипты создания/обновления.

### Modified Capabilities

_нет — живых спек ещё не существует._

## Impact

- **Код**: весь `src/` создаётся с нуля по docs/architecture.md (`main.ts`,
  `config.ts`, `middlewares.ts`, `handlers/`, `llm/`, `memory/`), плюс
  `migrations/`, `scripts/`, `instances/template/`, Dockerfile,
  docker-compose.yml, конфиги тулинга.
- **Зависимости** (версии — по `npm view` на момент реализации, не из памяти
  модели): grammY, @anthropic-ai/sdk, better-sqlite3, zod, yaml, dotenv,
  pino; dev: typescript, tsx, vitest, biome, husky, lint-staged.
- **Прод не затрагивается**: VPS остаётся на питоне; этап 1 в прод не едет
  (деплой — только по паритету, docs/migration.md).
- **Ветка**: `feat/stage-1-skeleton`, squash-мерж в `main`.
