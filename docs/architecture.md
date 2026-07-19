---
title: Архитектура проекта
created: 2026-06-04
updated: 2026-07-19
status: active
---

# Архитектура проекта

## Репозиторий

Один git-репозиторий, одно Node-приложение (TypeScript). Монорепо не нужен.
Прежняя питон-реализация архивирована рядом как поведенческий референс —
код из неё не переносится построчно.

## Структура кода

```
pinky/
├── src/
│   ├── main.ts              # точка входа
│   ├── config.ts            # загрузка и валидация конфига (zod)
│   ├── middlewares.ts       # ownerOnly — граница доверия
│   ├── prompt.ts            # сборка system prompt (personality + дата + профиль + правила tools)
│   ├── orchestrator.ts      # цикл одного сообщения: контекст → LLM (tool-цикл) → ответ
│   ├── settings-store.ts    # рантайм-оверрайды настроек (memory.db) поверх config
│   ├── handlers/            # Telegram-обработчики (+ typing.ts — индикатор «печатает…»)
│   ├── llm/                 # LLMProvider (+ Tool) + ClaudeAdapter (tool-цикл); схемы инструментов — zod
│   ├── memory/              # MemoryStore; index.ts — reindex() (заглушка до этапа 4)
│   ├── vault/               # init.ts (скелет), writer.ts (записи), git.ts (sync), slug.ts
│   ├── tools/               # схемы Claude tools + привязка к VaultWriter
│   ├── conversation/        # сворачивание бесед: выжимка + лог (с этапа 3)
│   └── scheduler/           # croner-задачи + idle-reaper (с этапа 3)
├── migrations/              # SQL-миграции по номерам (001_init.sql, …)
├── scripts/
│   ├── new-instance.sh      # создать новый инстанс
│   └── update-all.sh        # обновить все инстансы
├── instances/
│   └── template/
│       ├── .env.example
│       └── config.yaml.example
├── docker-compose.yml
├── Dockerfile
├── package.json / tsconfig.json / biome.json
└── docs/
```

**Коммитится в git:** `src/`, `migrations/`, `scripts/`, `instances/template/`,
`Dockerfile`, `docker-compose.yml`, `docs/`, `package.json` + `package-lock.json`,
`tsconfig.json`, `biome.json`.

**Не коммитится:** `instances/oleg/`, `instances/lena/` и т.д. (токены и личные
данные), `node_modules/`, `dist/`.
`.gitignore`: `instances/*/` кроме `instances/template/`.

---

## Правила зависимостей

Модульный монолит. Ось роста — фичи, не нагрузка (один пользователь на
инстанс — инвариант), поэтому оптимизируем одно: сколько кода нужно прочитать
и потрогать, чтобы добавить или починить фичу.

Одно правило вместо полной «чистой архитектуры»:

> **Импорты направлены от краёв к центру. Центр не знает библиотек краёв.**

- **`handlers/`** — край Telegram. Знает grammY; не знает Anthropic SDK и
  SQLite. Переводит апдейты в вызовы оркестратора и ответы обратно; тонкий,
  без бизнес-логики.
- **`orchestrator.ts` + `conversation/`** — центр. Знают интерфейсы
  `LLMProvider`, `MemoryStore`, `VaultWriter`; не импортируют ни grammY, ни
  `@anthropic-ai/sdk`, ни `better-sqlite3`. Тестируются фейковым
  `LLMProvider` без телеграма и сети.
- **`llm/claude.ts`, `memory/sqlite.ts`, `vault/git.ts`** — адаптеры краёв.
  Знают каждый свою библиотеку; друг про друга не знают.
- **`main.ts`** — composition root: читает конфиг, руками собирает граф
  конструкторами, передаёт зависимости внутрь. DI-контейнер не нужен: ручная
  сборка на ~десяти зависимостях читается глазами.

Рост — вертикальными модулями: новый этап = новая папка, не новый слой.
Фича переросла файл → становится папкой с узким публичным входом
(`index.ts`, 2–3 экспорта). Глубокие модули, узкие интерфейсы.

**НЕ берём:** NestJS и DI-контейнеры (решают проблемы больших команд, прячут
поток управления от единственного мейнтейнера), FSD (слои фронтенд-композиции,
которых у бота нет), полную clean architecture (use-case-интеракторы и
DTO-маппинг — церемония против принципа пропорциональности).

---

## Данные на VPS

```
/srv/pinky/                  ← git clone репозитория
└── instances/
    ├── oleg/
    │   ├── .env             # TELEGRAM_TOKEN, ANTHROPIC_API_KEY, WEBHOOK_*
    │   ├── config.yaml      # owner_id, bot_name, timezone, ...
    │   ├── personality.md   # системный промпт
    │   ├── vault/           # git-репо, пушится в Gitea
    │   └── data/
    │       └── memory.db    # SQLite + векторы (+ -wal/-journal рядом)
    └── lena/
        ├── .env
        ├── config.yaml
        ├── personality.md
        ├── vault/
        └── data/
            └── memory.db
```

Данные живут снаружи контейнера, монтируются как volumes. Контейнер —
расходник, данные переживают любое обновление. Формат данных не менялся
при порте с Python — vault и `memory.db` язык-агностичны по построению.

---

## docker-compose.yml

Бот — по одному контейнеру на инстанс, параметризованному переменной
`INSTANCE`. Gitea — один на всех (инфраструктура), живёт в отдельном
`docker-compose.gitea.yml` и поднимается независимо от ботов.

```yaml
services:
  bot:
    build: .
    container_name: pinky-${INSTANCE}
    env_file: ./instances/${INSTANCE}/.env
    volumes:
      - ./instances/${INSTANCE}/vault:/vault
      # каталог, не файл: SQLite-журналы должны переживать пересоздание контейнера
      - ./instances/${INSTANCE}/data:/data
      - ./instances/${INSTANCE}/config.yaml:/app/config.yaml
      - ./instances/${INSTANCE}/personality.md:/app/personality.md
      # деплой-ключ для push vault в Gitea; пустой каталог — push пропускается
      - ./instances/${INSTANCE}/ssh:/ssh:ro
    ports:
      - "127.0.0.1:${WEBHOOK_PORT}:8080"
    restart: unless-stopped
```

Запуск конкретного инстанса (`--env-file` обязателен — отдаёт `WEBHOOK_PORT`
в интерполяцию compose):
```bash
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d bot
INSTANCE=lena docker compose --env-file instances/lena/.env up -d bot
```

---

## Жизненный цикл

### Первоначальная установка на VPS

```bash
git clone <repo> /srv/pinky
cd /srv/pinky
docker compose -f docker-compose.gitea.yml up -d gitea
./scripts/new-instance.sh oleg
# вписать токены в instances/oleg/.env и owner_id в instances/oleg/config.yaml
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d bot
```

### Скрипты

Канонические версии — в `scripts/`; здесь только роли:

- **`new-instance.sh <name>`** — создаёт `instances/<name>/` (vault как
  git-репо, каталог `data/`, копии `.env`/`config.yaml`/`personality.md`
  из template) и печатает команду запуска.
- **`update-all.sh`** — для каждого инстанса: бэкап `data/memory.db` в
  `backups/`, затем `docker compose --env-file instances/<name>/.env up -d bot`.

### Обновление всех инстансов

```bash
git pull
docker compose build
./scripts/update-all.sh
```

`docker compose up -d` пересоздаёт контейнер из нового образа; vault и `memory.db` подхватываются те же.

### Откат при проблемах

Docker-образы тегируются по git-коммиту. Если новый код сломался:

```bash
# запустить предыдущий тег
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d --no-build bot
```

Vault уже в git — откат через `git revert`. `memory.db` бэкапится в `backups/` перед каждым обновлением в `update-all.sh`.

---

## Принципы, заложенные с первого дня

- **Код / конфиг / данные физически разделены.** Обновляется только код (контейнер), данные не трогаются.
- **`INSTANCE` — единственный параметр** для подъёма конкретной копии.
- **Gitea** — единый git-сервер на VPS для всех vault-репозиториев. Obsidian на компьютере тянет через obsidian-git. Бот пушит каждую запись (`commit → pull --rebase → push`) и фоново подтягивает правки; без remote работает локально.
- **Webhook** — grammY работает через webhook (не long polling). Отдельный subdomain + certbot + nginx.
- **`docker compose up -d bot` без `INSTANCE`** — ошибка. Прямой вызов без переменной не используется; только через скрипты.

---

## Ссылки

- Полная спецификация: `docs/spec.md`
- Дополнения к архитектуре памяти: `docs/yukki-memory-additions.md`
- Гигиена разработки: `docs/dev.md`
