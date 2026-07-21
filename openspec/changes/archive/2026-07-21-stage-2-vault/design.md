# stage-2-vault — Design

## Context

Этап 1 дал скелет: grammY ↔ Claude, слой-1 память, Docker. Питон-референс
(заморожен, `../pinky_py`) для этапа 2 — модули `bot/vault/` (writer, slug,
init, git), `bot/tools/definitions.py`, `bot/prompt.py`, tool-цикл в
`bot/llm/claude.py` и коммит-пайплайн в `bot/handlers/messages.py`, включая
follow-up `92d47d8` (маркер `[записано: …]`). Канон форматов файлов —
`docs/vault-format.md`. Целевая структура — docs/architecture.md: `vault/`,
`tools/`, `prompt.ts`, заглушка `memory/index.ts`.

## Goals / Non-Goals

**Goals:**

- Запись в vault: create_note / daily_append / save_media + git-синк —
  поведенческий паритет с референсом (вкл. фикс дублей).
- Tool-цикл в `ClaudeAdapter`; схемы инструментов в zod (один источник
  правды: типы + JSON Schema).
- Сборка system prompt: personality + дата + профиль + правила tools.
- Форматы файлов — по `docs/vault-format.md`; vault переезжает с питона без
  конвертации.

**Non-Goals:**

- Сворачивание бесед, `save_conversation`, `update_setting`/settings-store,
  scheduler, idle-reaper (этап 3).
- Реальный реиндекс и поиск (этап 4) — только заглушка `reindex()`.
- Обогащение медиа внешними API (этап 7).
- Байтовая идентичность YAML питону — нормируются поля, порядок и семантика,
  не стиль сериализации.

## Decisions

### 1. Turn-пайплайн: оркестратор отдаёт `flush` вместо коммита в хендлере

Питон коммитит в хендлере после отправки ответа — ответ не ждёт git. У нас
хендлер тонкий и vault не знает. Решение: `Orchestrator.handleTurn` возвращает
`{ chunks, flush }`; хендлер отправляет куски и затем `await flush()`.
`flush` — замыкание оркестратора: `writer.dirty` → `vaultGit.commitTurn(
writer.commitMessage())` → `reindex(writer.written)`; все ошибки ловит и
логирует сам («падение коммита не трогает ответ» — спека telegram).
Альтернатива — коммитить внутри `handleTurn` до возврата — отвергнута:
добавляет git-латентность (pull+push по сети) между ответом модели и
доставкой владельцу; питон так не делал.

Свежий `VaultWriter` создаётся оркестратором на каждый turn (как в питоне) —
`dirty`/commit message/actions summary скоуплены turn'ом по построению.
Маркер `[записано: …]` дописывается к сохраняемому сообщению тоже в
оркестраторе (`stored = response + "\n\n[записано: …]"`), отправляется
чистый текст; пустой ответ при `dirty` → `✓`.

### 2. Слагификация: пакет выбирается по референс-кейсам, обрезка — своя

Питон: `python-slugify(max_length=80, word_boundary=True)`. В JS кандидаты —
`@sindresorhus/slugify` и `slugify` (simov); оба транслитерируют кириллицу,
ни один не даёт обрезку по границе слова — она пишется руками в
`vault/slug.ts` (это и есть паритетная логика, не свойство пакета).
Выбор пакета — на реализации, прогоном референс-кейсов:
«Атака титанов» → `ataka-titanov`, «Re:Zero» → `re-zero`, ≤80 с резкой по
слову, пустой слаг → `note`. Версия — `npm view`, API — Context7.
Коллизии (`-2`, `-3`, …) — в `unique_path`-аналоге, как в питоне.

### 3. Frontmatter: js-yaml + свой врапер, gray-matter — только для чтения

Питон писал `yaml.safe_dump(sort_keys=False, allow_unicode=True)` между
`---`. Порт: `js-yaml` (`dump` с сохранением порядка ключей) + врапер
`---\n<fm>\n---\n\n<body>\n` — точный контроль вывода, `null` для пустых
полей, юникод как есть. Даты пишем готовыми строками `YYYY-MM-DD` (js-yaml
рендерит Date как timestamp — не наш формат). gray-matter из стека остаётся
читателем vault (этап 4), для записи он лишний слой. Тесты ассертят
parse-back (gray-matter) + ключевые строки, не байтовый дамп.

### 4. Даты и время: Intl, без date-библиотек

Таймзона — строка IANA в конфиге (`timezone`, дефолт UTC), валидация —
попытка `new Intl.DateTimeFormat("en", { timeZone })` в zod-refine.
Форматирование (`YYYY-MM-DD`, `HH:MM`, английский день недели — как у
питона в C-локали) — `Intl.DateTimeFormat` в маленьком утиле `src/time.ts`
(общий для writer, daily и prompt). Тащить date-fns/luxon ради трёх
форматов — против пропорциональности.

### 5. Git-слой: системный git через execFile + промис-лок

Как в питоне: спавним системный `git` (`node:child_process` `execFile`,
промисифицированный), cwd = vault, конфиг identity через
`-c user.name=<bot_name> -c user.email=bot@pinky.local`, stdout+stderr
в одну строку для логов. Все операции — под общим локом; в JS это
промис-чейн (`this.lock = this.lock.then(op)`) на ~10 строк, пакет
async-mutex не нужен. Семантика команд — точный порт `bot/vault/git.py`:
`ensure_repo` (init + «vault: initial skeleton»), `commit_turn`
(add -A → commit (rc≠0 → info) → sync), sync = `_check_remote` (нет —
однократный info) → ветка из `rev-parse --abbrev-ref HEAD` →
`ls-remote --exit-code --heads` (ветки нет — сразу push) →
`pull --rebase` (fail → `rebase --abort`, push отложен) → `push -u`.
SSH: `GIT_SSH_COMMAND` с `/ssh/deploy_key` при его наличии.

Фоновый pull — рекурсивный `setTimeout` (интервал
`vault.pull_interval_seconds`), ошибки в лог, цикл живёт; croner не тащим
до этапа 3 (питон здесь тоже жил на голом sleep-цикле).

### 6. Tool-цикл: порт `claude.py`, история внутри адаптера

`chat(system, messages, tools?)`: адаптер копит историю turn'а локально
(вход `ChatMessage[]` конвертируется в параметры SDK один раз), цикл до
`stop_reason !== "tool_use"`, максимум 10 итераций → warning + `""`.
Каждый tool_use-блок: хендлер из мапы по имени; исключение →
`tool_result` c `is_error: true`, `content: "Ошибка: <message>"`.
Результаты одного ответа — одним user-сообщением. Извлечение финального
текста — существующий код этапа 1 (обрезка, пустой контент). Точные типы
блоков SDK (`ToolUseBlock`, форма `tool_result`) — по актуальным докам
Anthropic TS SDK через Context7, не по памяти.

`Tool` живёт в `llm/types.ts` (архитектура: «llm/ — LLMProvider (+ Tool)»):
`{ name, description, inputSchema, handler }`, `handler(input: unknown) ->
string | Promise<string>` — file-IO у нас синхронный, но интерфейс не
должен это фиксировать.

### 7. Схемы инструментов: zod → JSON Schema в `tools/`

Zod-схемы входов + конвертация в JSON Schema для API — в `src/tools/`
(описания-русский текст из референса — дословно). Механизм конвертации —
по фактической версии zod в проекте (v4: встроенный `z.toJSONSchema`;
сверить через Context7 на реализации). Хендлеры валидируют вход схемой
(`parse`) — ошибка валидации уходит модели тем же путём `is_error`, что
и ошибки writer'а.

### 8. Заглушка reindex

`src/memory/index.ts`: `reindex(paths: string[]): void` — debug-лог и
ничего больше. Оркестратор зовёт её после успешного коммита (порядок —
как в питоне: после commit, не после push). Этап 4 заменит тело, не
сигнатуру.

### 9. Порядок частей prompt и правила tools — из референса дословно

`buildSystemPrompt(settings)`: personality → «Сейчас YYYY-MM-DD HH:MM,
<Weekday>.» → «Профиль владельца:\n…» (если `_profile.md` есть и непуст) →
правила tools (текст из `bot/prompt.py`, перевод не нужен — он уже русский).
Правила — константа в коде: это инвариант инсталляции, не характер бота.
`_profile.md` читается на каждый turn — файл маленький, зато правки из
Obsidian действуют немедленно.

## Risks / Trade-offs

- **[Слаг-пакет ≠ python-slugify]** транслитерация может разойтись на
  краях (ё, ъ, диакритика) → приёмка по референс-кейсам в юнит-тестах;
  расхождение на экзотике допустимо (vault не требует совпадения имён
  с питоньими — коллизии решает `unique_path`).
- **[js-yaml рендеринг спецсимволов]** заголовки с `: " #` YAML может
  заквотить иначе, чем питон → семантика важнее байтов; тест — parse-back.
- **[git внутри образа]** `node:24-slim` без git → `apt-get install -y git`
  в рантайм-слое; проверить размер и работу под uid 1000 при сборке.
- **[Конкурентные turn'ы]** два сообщения подряд → два VaultWriter'а и два
  `flush` — лок в VaultGit сериализует git; файловые записи безопасны
  (append-only daily, unique_path у заметок). Питон жил так же.
- **[10 итераций tool-цикла]** каждый виток — полный запрос с историей;
  стоимость ограничена константой, как в питоне. Не оптимизируем.
- **[Windows-разработка]** интеграционные git-тесты гоняют системный git в
  temp-каталогах — на Windows работает; SSH-ветка проверяется только тем,
  что env собирается правильно (юнит), живой push — на VPS-этапе.

## Migration Plan

Не деплоится: ветка `feat/stage-2-vault` → squash-мерж в `main`.
Прод (VPS) остаётся на питоне до милстоуна паритета (docs/migration.md).
Vault-формат совместим по построению — новых полей нет, форматы из
`docs/vault-format.md` те же, что пишет питон.

## Open Questions

- Нет блокирующих. На реализации: выбор слаг-пакета (Decision 2), точный
  API JSON Schema из zod (Decision 7), типы tool-блоков SDK (Decision 6) —
  всё через npm view / Context7 по актуальному состоянию.
