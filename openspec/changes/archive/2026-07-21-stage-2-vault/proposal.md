# stage-2-vault — Proposal

## Why

Этап 1 дал скелет «болтать как в чате», но бот ещё ничего не умеет *записывать* —
а весь смысл системы держится на «markdown-в-git — источник правды». Этап 2 —
второй шаг порта: tool use и запись в Obsidian-vault (заметки, дневник,
медиа-журнал) с git-синком. После него ботом уже можно пользоваться в быту
как inbox'ом для мыслей (docs/spec.md, «дисциплина против вечной стройки»).

Поведенческий референс — замороженный `../pinky_py` (HEAD), в объёме
функциональности этапа 2: `bot/vault/` (writer, slug, init, git),
`bot/tools/definitions.py`, `bot/prompt.py`, tool-цикл в `bot/llm/claude.py`,
коммит-пайплайн в `bot/handlers/messages.py`. Включая follow-up-фикс
`92d47d8` (маркер `[записано: …]` + правила tools в промпте — защита от
дублей заметок): паритет считается по фактическому поведению, не по
историческому срезу. Что питон добавил в этапе 3 (сворачивание,
`save_conversation`, `update_setting`, settings-store, idle-reaper) — не
этот change.

## What Changes

- **Vault-слой** (`src/vault/`): init скелета при старте (7 папок,
  `_profile.md`, `tasks.md` — идемпотентно); `VaultWriter` — `create_note`
  (4 типа → папки, слаг с транслитерацией кириллицы, суффиксы при коллизиях,
  YAML-frontmatter), `daily_append` (append-only `daily/YYYY-MM-DD.md`,
  `**HH:MM** — …`), `save_media` (медиа-карточка с полным frontmatter);
  учёт записей turn'а (dirty, commit message, actions summary).
- **Git-синк vault** (`src/vault/git.ts`): ensure-repo, один коммит на turn
  (`add note: …` / `daily: …` / `media: …` / `bot: …; …`), затем
  `pull --rebase` → `push` (конфликт → abort, без remote — молча, ошибки не
  роняют бота); SSH-ключ `/ssh/deploy_key`; фоновый pull правок из Obsidian
  по интервалу.
- **Tools** (`src/tools/`): три инструмента Claude — `create_note`,
  `daily_append`, `save_media` — схемы в zod → JSON Schema, русские
  descriptions по референсу, привязка к `VaultWriter`.
- **Tool-цикл в LLM-слое**: `LLMProvider.chat(system, messages, tools?)`;
  `ClaudeAdapter` гоняет цикл tool_use → выполнение → tool_result
  (максимум 10 итераций, исключение хендлера → `is_error` с текстом
  «Ошибка: …»).
- **Сборка system prompt** (`src/prompt.ts`): personality + текущая дата
  и время в таймзоне бота + `_profile.md` (если есть и непустой) + правила
  пользования tools (в конце — recency).
- **Интеграция turn'а**: оркестратор передаёт tools и собранный prompt;
  к сохраняемому (но не отправляемому) ответу дописывается маркер
  `[записано: …]`; после отправки ответа — commit + заглушка `reindex()`
  (`src/memory/index.ts`, реализация — этап 4); падение коммит-пайплайна
  логируется, не мешает ответу.
- **Конфиг**: `timezone` (IANA, дефолт UTC) и `vault.pull_interval_seconds`
  (дефолт 300) в `config.yaml`.
- **Коробка**: git в Docker-образ (нужен бинарь для vault-синка), ssh-волюм
  (`instances/${INSTANCE}/ssh:/ssh:ro`) в compose, обновлённый
  `config.yaml.example`.

**Не входит** (следующие этапы): сворачивание бесед и `save_conversation`,
`update_setting` + settings-store, scheduler/croner и idle-reaper (этап 3);
реальный реиндекс, поиск и `search_memory` (этап 4); обогащение медиа через
AniList/TMDb (этап 7).

## Capabilities

### New Capabilities

- `vault`: запись в Obsidian-vault — init скелета, создание заметок/дневника/
  медиа-карточек (слаги, frontmatter, коллизии), учёт записей turn'а,
  git-синк (commit / pull --rebase / push / фоновый pull) с graceful
  деградацией.
- `tools`: инструменты Claude — схемы (zod → JSON Schema), описания,
  привязка к vault-writer'у, тексты результатов для модели.

### Modified Capabilities

- `llm`: сигнатура `chat` расширяется опциональными tools; `ClaudeAdapter`
  получает tool-цикл; добавляется требование сборки system prompt
  (дата, профиль, правила tools) — прежнее «system = personality» уходит.
- `telegram`: требование «Обработка текстового сообщения» меняется —
  собранный prompt вместо голого personality, tools в вызове LLM, маркер
  `[записано: …]` в сохраняемом ответе, commit vault после отправки ответа.
- `ops`: конфиг получает `timezone` и `vault.pull_interval_seconds`;
  Docker-образ обязан содержать git; compose монтирует ssh-волюм read-only.

## Impact

- **Код**: новые `src/vault/` (init, slug, writer, git), `src/tools/`,
  `src/prompt.ts`, `src/memory/index.ts` (заглушка); правки `src/config.ts`,
  `src/llm/types.ts`, `src/llm/claude.ts`, `src/orchestrator.ts`,
  `src/handlers/messages.ts`, `src/main.ts`; `Dockerfile`,
  `docker-compose.yml`, `instances/template/config.yaml.example`.
- **Зависимости** (версии — по `npm view` на реализации): кандидат на
  слагификацию с транслитерацией кириллицы (`@sindresorhus/slugify` или
  `slugify` — выбрать по фактическому поведению против референсных кейсов);
  сериализация frontmatter — `js-yaml` (уже транзитивно у gray-matter) или
  gray-matter напрямую. Новых тяжёлых зависимостей нет; git — системный
  бинарь, вызывается через `child_process`.
- **Данные**: формат vault-файлов задаёт питон-референс (поля и порядок
  frontmatter, `null` для пустых полей) — vault переезжает без конвертации.
  `memory.db` не меняется (новых миграций нет).
- **Прод не затрагивается**: VPS остаётся на питоне; деплой — только по
  паритету (docs/migration.md).
- **Ветка**: `feat/stage-2-vault`, squash-мерж в `main`.
