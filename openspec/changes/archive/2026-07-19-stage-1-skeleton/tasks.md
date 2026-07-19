# stage-1-skeleton — Tasks

## 1. Инициализация проекта

- [x] 1.1 Ветка `feat/stage-1-skeleton`; сверить версии всех зависимостей
      через `npm view <pkg> version` (grammy, @anthropic-ai/sdk,
      better-sqlite3, zod, yaml, dotenv, pino; dev: typescript, tsx, vitest,
      @biomejs/biome, husky, lint-staged, @types/better-sqlite3), синтаксис
      конфигов — по Context7
- [x] 1.2 `package.json` (ESM, engines Node 24, скрипты build / typecheck /
      lint / test / dev по docs/dev.md), `tsconfig.json` (strict,
      noUncheckedIndexedAccess, NodeNext), `biome.json`, `vitest.config.ts`
- [x] 1.3 husky + lint-staged (biome на staged, typecheck в pre-commit);
      `.gitignore`: `instances/*/` кроме template, `node_modules/`, `dist/`
- [x] 1.4 Верификация: `npm run typecheck`, `npm run lint`, пустой
      `npm test` проходят

## 2. Конфиг и логирование

- [x] 2.1 `src/config.ts`: zod-схема config.yaml + env, дефолты и
      обязательные поля по спеке ops, BOM-толерантное чтение, загрузка
      personality.md, `PINKY_*`-оверрайды путей (dotenv до резолва)
- [x] 2.2 Внятные русские ошибки валидации (owner_id отсутствует / не число,
      пустой YAML) — тексты сверить с питон-референсом
- [x] 2.3 pino-логгер (JSON, INFO)
- [x] 2.4 Юнит-тесты config: happy path, дефолты, все три сценария ошибок,
      BOM, PINKY_*-оверрайды

## 3. Память (SQLite)

- [x] 3.1 `migrations/001_init.sql`: conversations + messages по спеке memory
- [x] 3.2 `src/memory/db.ts`: соединение better-sqlite3 (foreign_keys ON,
      busy_timeout 5000) + раннер миграций (schema_version, NNN_*.sql по
      возрастанию, только версии > текущей)
- [x] 3.3 `src/memory/store.ts`: MemoryStore — getActiveConversationId,
      newConversation, ensureActiveConversation, saveMessage, getContext
- [x] 3.4 Интеграционные тесты на реальном SQLite: миграции (пустая база,
      идемпотентность повторного старта), жизненный цикл беседы, контекст
      (limit + хронологический порядок), персист через переоткрытие базы

## 4. LLM-адаптер

- [x] 4.1 `src/llm/types.ts`: интерфейс `LLMProvider.chat(system, messages)`
      + тип ChatMessage
- [x] 4.2 `src/llm/claude.ts`: ClaudeAdapter — messages-API (model,
      max_tokens, system отдельным параметром), маркер обрезки на
      max_tokens, пустой контент → "" + warning, ошибки пробрасываются
- [x] 4.3 Юнит-тесты адаптера с замоканным SDK-клиентом: обычный ответ,
      обрезка, пустой контент, проброс ошибки

## 5. Оркестратор и Telegram-край

- [x] 5.1 `src/orchestrator.ts`: цикл turn'а — ensureActiveConversation →
      save user → getContext → llm.chat(system = personality) → save
      assistant → нарезанные куски ответа; пустой ответ → пусто
- [x] 5.2 Нарезка по 4096 UTF-16 code units (перенос строки → пробел →
      жёсткий срез; суррогатные пары не рвутся) — чистая функция
- [x] 5.3 `src/middlewares.ts`: ownerOnly на уровне бота (до всех
      обработчиков, молча отбрасывает чужих)
- [x] 5.4 `src/handlers/typing.ts`: keepalive «печатает…» каждые ~4 с на
      время промиса
- [x] 5.5 `src/handlers/commands.ts`: /start, /new, перехват неизвестных
      /команд (тексты ответов по спеке telegram)
- [x] 5.6 `src/handlers/messages.ts`: только текст (`message:text`), вызов
      оркестратора под typing-индикатором, ошибка LLM → «Что-то пошло не
      так, попробуй ещё раз.» + лог
- [x] 5.7 Юнит-тесты: нарезка (лимит, разделители, конкатенация, эмодзи вне
      BMP), оркестратор с фейковым LLMProvider (диалог, пустой ответ,
      ошибка), производный webhook-путь (sha256-слаг)

## 6. Точка входа и webhook

- [x] 6.1 `src/main.ts`: composition root — конфиг → миграции → store →
      адаптер → бот (middleware, команды, сообщения) по правилам
      зависимостей architecture.md
- [x] 6.2 Webhook-режим: секрет из env или случайный, путь-слаг,
      `bot.api.setWebhook(url, secret_token)`, `webhookCallback` на
      node:http (сигнатуру и таймаут — по актуальным докам grammY через
      Context7), `GET /health` → «ok», порт 8080
- [x] 6.3 Polling fallback без WEBHOOK_HOST (лог о dev-режиме)
- [x] 6.4 Graceful shutdown (SIGTERM/SIGINT: закрыть сервер/поллинг,
      db.close()) + crash-only (unhandledRejection/uncaughtException →
      лог + exit(1))
- [x] 6.5 Тест webhook-эндпойнта: запрос без валидного секрета отклоняется,
      /health отвечает ok (см. питоньи test_webhook*)

## 7. Коробка (Docker + инстансы)

- [x] 7.1 `Dockerfile`: node:24-slim, npm ci → build → prune --omit=dev,
      пользователь node (uid 1000), /data и /vault, HEALTHCHECK /health;
      проверить сборку better-sqlite3 под Node 24 внутри образа
- [x] 7.2 `docker-compose.yml` по спеке ops (INSTANCE, volumes без
      ssh — он придёт на этапе 2, порт 127.0.0.1:${WEBHOOK_PORT}:8080)
- [x] 7.3 `instances/template/`: .env.example, config.yaml.example,
      personality.md.example (содержимое по питон-референсу)
- [x] 7.4 `scripts/new-instance.sh`, `scripts/update-all.sh` (бэкап с
      ротацией 10) — порт питоньих с поправкой на пути
- [x] 7.5 `.dockerignore`

## 8. Верификация этапа

- [x] 8.1 `npm run typecheck && npm run lint && npm test` — зелёные
- [x] 8.2 `docker compose build` проходит; контейнер тестового инстанса
      стартует, healthcheck зелёный (или локальный smoke через
      `PINKY_*` + polling)
- [x] 8.3 Живой smoke с тестовым ботом: диалог с контекстом (бот помнит
      предыдущую реплику), /start, /new (контекст сброшен), чужой аккаунт
      игнорируется, длинный ответ нарезается, рестарт процесса сохраняет
      беседу
- [x] 8.4 Прогнать `openspec validate --changes stage-1-skeleton`; сверить
      реализованное поведение со сценариями спек (паритет со срезом
      `392f3e2` питон-репо)
