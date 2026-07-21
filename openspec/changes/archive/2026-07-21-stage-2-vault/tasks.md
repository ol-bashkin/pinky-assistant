# stage-2-vault — Tasks

## 1. Конфиг и время

> files: src/config.ts, src/time.ts, tests/unit/config.test.ts, tests/unit/time.test.ts
> depends_on: []
> tier: standard
> brief: Расширяем существующий src/config.ts (zod; YAML-ключи snake_case →
>   camelCase в Settings): timezone (IANA, дефолт UTC) и vault.pull_interval_seconds
>   (дефолт 300). Паттерн «пустой ключ секции = отсутствие» скопировать с llm
>   (preprocess). Новый src/time.ts — форматтеры на Intl.DateTimeFormat (§4
>   design): дата YYYY-MM-DD, время HH:MM, английский день недели, всё в
>   переданной таймзоне; date-библиотек не тащить. Рабочую ветку готовит
>   владелец прогона до старта — git-веток исполнение не касается.

- [x] 1.1 `src/config.ts`: `timezone` (строка IANA, дефолт `UTC`,
      валидация zod-refine попыткой `new Intl.DateTimeFormat("en",
      { timeZone })`) и секция `vault` c `pull_interval_seconds`
      (дефолт 300, положительное целое; пустой ключ `vault:` = отсутствие
      секции, как у `llm`); `Settings` расширен полями `timezone` и
      `vault.pullIntervalSeconds`
- [x] 1.2 `src/time.ts`: форматтеры на `Intl.DateTimeFormat` без
      date-библиотек — дата `YYYY-MM-DD`, время `HH:MM` (24-часовое),
      английский день недели («Sunday»), всё в переданной таймзоне
- [x] 1.3 Юнит-тесты: config (дефолты `timezone`/`vault`, невалидная
      timezone → внятная ошибка с полем и файлом, BOM-совместимость не
      сломана), time (форматы в UTC и не-UTC зоне, смена даты на границе
      суток таймзоны)
- [x] 1.4 DoD: `npm run typecheck && npm run lint && npm test` — зелёные,
      новые тесты видны в прогоне

## 2. Vault: скелет, слаги, writer

> files: src/vault/init.ts, src/vault/slug.ts, src/vault/writer.ts, tests/unit/vault-*.test.ts, package.json, package-lock.json
> depends_on: [1]
> tier: standard
> brief: Порт bot/vault/{slug,init,writer}.py из ../pinky_py — файлы читать
>   напрямую, это эталон поведения. Канон форматов — docs/vault-format.md
>   (порядок полей frontmatter, null для пустых). Сериализация: js-yaml dump
>   + врапер `---\n<fm>\n---\n\n<body>\n`, даты передавать строками (§3
>   design). Слаг-пакет выбрать прогоном референс-кейсов §2; обрезка ≤80 по
>   границе слова — своя логика в slug.ts. Даты/время — через src/time.ts
>   (секция 1). Единственная секция, которой можно менять package.json
>   (новые зависимости: слаг-пакет, js-yaml).

- [x] 2.1 Выбрать слаг-пакет по референс-кейсам design §2
      («Атака титанов» → `ataka-titanov`, «Re:Zero» → `re-zero`);
      установить его и `js-yaml` (+`@types/js-yaml`) — версии через
      `npm view <pkg> version`, API — Context7
- [x] 2.2 `src/vault/slug.ts`: `makeSlug` (транслитерация кириллицы,
      kebab-case, обрезка ≤80 по границе слова — своя логика, пустой
      результат → `note`) и `uniquePath` (суффиксы `-2`, `-3`, …)
- [x] 2.3 `src/vault/init.ts`: `initVault` — 7 папок скелета, `_profile.md`
      и `tasks.md` из шаблонов референса (`bot/vault/init.py` — дословно),
      идемпотентно, существующее не трогать
- [x] 2.4 `src/vault/writer.ts`: `VaultWriter` — `createNote`,
      `dailyAppend`, `saveMedia`, `dirty`, `commitMessage()`,
      `actionsSummary()`, `written`; форматы и порядок полей — по
      `docs/vault-format.md` и спеке vault, сериализация js-yaml + врапер
      `---` (design §3), даты/время через `src/time.ts`, ошибки
      «Неизвестный type/kind/status: …» с перечнем допустимых
- [x] 2.5 Юнит-тесты (по питоньим `test_slug.py`, `test_vault_init.py`,
      `test_vault_writer.py`): слаг-кейсы и коллизии, идемпотентность init,
      маппинг типов в папки, frontmatter parse-back (gray-matter),
      wikilinks в теле, daily append-only с заголовком, media-валидация
      и `null`-поля, commit message single/multi/dedup, actions summary
      с дедупликацией, `dirty`
- [x] 2.6 DoD: `npm run typecheck && npm run lint && npm test` — зелёные;
      референс-кейсы слага проходят на выбранном пакете

## 3. Vault: git-синк

> files: src/vault/git.ts, tests/integration/vault-git.test.ts
> depends_on: []
> tier: complex
> brief: Точный порт bot/vault/git.py из ../pinky_py (читать файл — там вся
>   семантика: ensure_repo, commit_turn, _sync, _pull_rebase, ls-remote для
>   ещё не созданной ветки, однократный лог «no remote»). Системный git через
>   промисифицированный execFile, cwd=vault, identity через `-c`,
>   GIT_SSH_COMMAND при наличии /ssh/deploy_key. Все операции — под общим
>   промис-локом (§5 design, ~10 строк, без пакета async-mutex). Ошибки
>   pull/push — в лог, никогда не бросать наружу; конфликт rebase → abort,
>   push отложен. Интеграционные тесты — реальный git + локальный bare-remote
>   в temp-каталогах (референс: tests/integration/test_vault_git.py питона),
>   должны проходить на Windows.

- [x] 3.1 `src/vault/git.ts`: `VaultGit` — промисифицированный
      `execFile("git", …)` с `-c user.name=<bot_name>`
      `-c user.email=bot@pinky.local`, cwd = vault, stdout+stderr одной
      строкой; `GIT_SSH_COMMAND` с `/ssh/deploy_key` и `known_hosts` при
      наличии ключа; общий промис-лок на все операции (design §5)
- [x] 3.2 Семантика операций — точный порт `bot/vault/git.py`:
      `ensureRepo` (`.git` есть → noop; иначе init + add -A + коммит
      `vault: initial skeleton`), `commitTurn(message)` (add -A → commit,
      rc≠0 → info «nothing to commit» → sync), `pull()`; sync:
      remote-проверка с однократным info-логом, ветка из
      `rev-parse --abbrev-ref HEAD`, `ls-remote --exit-code --heads`
      (ветки нет → сразу push), `pull --rebase` (fail →
      `rebase --abort` + error-лог, push отложен), `push -u`
      (fail → error-лог, не бросать)
- [x] 3.3 `periodicPull(vaultGit, intervalSeconds)` — рекурсивный
      `setTimeout`, ошибки итерации в лог, цикл продолжается
- [x] 3.4 Интеграционные тесты с реальным git и локальным bare-remote
      (по питоньим `test_vault_git.py`): ensureRepo на пустом vault,
      идемпотентность, commit без remote не падает + однократный лог,
      nothing-to-commit → false, push доезжает до remote, remote-ahead
      ребейзится, конфликт → abort и локальный коммит цел, pull приносит
      правки, pull без remote молчит
- [x] 3.5 DoD: `npm run typecheck && npm run lint && npm test` — зелёные
      (интеграционные git-тесты в прогоне, Windows-совместимы)

## 4. LLM: tool-цикл и prompt

> files: src/llm/types.ts, src/llm/claude.ts, src/prompt.ts, tests/unit/claude-adapter.test.ts, tests/unit/prompt.test.ts
> depends_on: [1]
> tier: complex
> brief: Tool-цикл — порт bot/llm/claude.py из ../pinky_py (читать файл).
>   Типы tool_use-блоков и форму tool_result сверить с актуальными доками
>   Anthropic TS SDK через Context7 — не из памяти модели. Существующее
>   поведение этапа 1 (маркер обрезки, пустой контент, проброс ошибок API)
>   не менять; вызов без tools обязан вести себя как раньше — текущие тесты
>   claude-adapter.test.ts должны остаться зелёными (дополнять, не ломать).
>   src/prompt.ts: порядок частей по §9 design, текст правил tools —
>   константа, скопированная из bot/prompt.py дословно (он уже русский);
>   дата — через src/time.ts (секция 1).

- [x] 4.1 `src/llm/types.ts`: тип `Tool` (`name`, `description`,
      `inputSchema` — JSON Schema объект, `handler(input: unknown) ->
      string | Promise<string>`); `LLMProvider.chat(system, messages,
      tools?)` — tools опционален, вызов без него эквивалентен этапу 1
- [x] 4.2 `src/llm/claude.ts`: tool-цикл — порт `bot/llm/claude.py`
      (историю копит адаптер; до `stop_reason !== "tool_use"`, максимум
      10 итераций → warning + `""`; tool_use-блоки → хендлеры, исключение →
      `tool_result` c `is_error: true` и `Ошибка: <message>` + лог;
      результаты одним user-сообщением с `tool_use_id`); извлечение
      финального текста — существующий код этапа 1; типы блоков и форма
      tool_result — по актуальным докам Anthropic TS SDK через Context7
- [x] 4.3 `src/prompt.ts`: `buildSystemPrompt(settings)` — personality →
      «Сейчас YYYY-MM-DD HH:MM, <Weekday>.» (через `src/time.ts`) →
      «Профиль владельца:\n<_profile.md>» (если существует и непуст после
      trim) → правила tools последним блоком; текст правил — из
      `bot/prompt.py` дословно, константой в коде; пустые части
      пропускаются, разделитель — пустая строка
- [x] 4.4 Юнит-тесты: адаптер с мок-SDK (цикл с одним tool_use и финальным
      текстом, ошибка хендлера → is_error и цикл жив, 10 итераций → `""`
      + warning, вызов без tools не шлёт параметр tools), prompt (полный
      порядок частей, нет профиля, пустой профиль, пустая personality)
- [x] 4.5 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 5. Tools: схемы и привязка

> files: src/tools/**, tests/unit/tools.test.ts
> depends_on: [2, 4]
> tier: standard
> brief: Схемы и описания — из bot/tools/definitions.py питон-референса
>   дословно (читать файл); переносим ровно три инструмента — update_setting
>   НЕ переносить (этап 3). Zod-схемы — единственный источник правды: из них
>   и JSON Schema для API, и TS-типы входа; механизм конвертации — по
>   фактической версии zod в проекте (сверить Context7, в v4 есть встроенный
>   z.toJSONSchema). Тип Tool — из src/llm/types.ts (секция 4), VaultWriter —
>   из src/vault/writer.ts (секция 2). Хендлеры валидируют вход parse'ом:
>   ошибка валидации и ошибка writer'а уходят наверх исключением — в
>   is_error их превращает tool-цикл адаптера, не хендлер.

- [x] 5.1 `src/tools/`: zod-схемы входов `create_note`, `daily_append`,
      `save_media` (enum'ы, required, русские описания параметров — из
      `bot/tools/definitions.py` дословно; `update_setting` не переносить —
      этап 3); конвертация zod → JSON Schema механизмом фактической версии
      zod (сверить через Context7)
- [x] 5.2 `buildTools(writer)`: три `Tool` с русскими descriptions из
      референса; хендлеры валидируют вход `parse`'ом схемы и зовут
      `writer.createNote` / `writer.dailyAppend` / `writer.saveMedia`
      (status по умолчанию `want`); результаты — `Заметка создана: <путь>` /
      `Записано в дневник: <путь>` / `Тайтл сохранён: <путь>`
- [x] 5.3 Юнит-тесты (по питоньему `test_tools.py`): ровно три инструмента,
      JSON Schema эквивалентна референсной (properties, enum, required),
      enum'ы схем совпадают с валидацией writer'а, хендлер пишет файл и
      возвращает текст с относительным путём, ошибка writer'а
      пробрасывается из хендлера
- [x] 5.4 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 6. Интеграция turn'а

> files: src/orchestrator.ts, src/handlers/messages.ts, src/memory/index.ts, src/main.ts, tests/unit/orchestrator.test.ts
> depends_on: [2, 3, 4, 5]
> tier: complex
> brief: Интеграционная секция — собирает секции 2–5 в цикл turn'а.
>   Поведенческий референс — bot/handlers/messages.py питона (читать), но
>   компоновка наша: центр в оркестраторе, хендлер тонкий. Ключевое (§1
>   design): свежий VaultWriter на каждый turn; пустой ответ при dirty → «✓»;
>   в память ответ сохраняется с маркером `\n\n[записано: <actionsSummary>]`,
>   владельцу уходит чистый текст; handleTurn возвращает { chunks, flush } —
>   хендлер отправляет куски, затем await flush(); flush сам ловит и логирует
>   ошибки commitTurn/reindex (ответ уже доставлен). main.ts: initVault →
>   ensureRepo строго до приёма сообщений; periodicPull запустить с
>   vault.pullIntervalSeconds. Не забыть: существующие тесты оркестратора
>   этапа 1 остаются зелёными.

- [x] 6.1 `src/memory/index.ts`: заглушка `reindex(paths: string[]): void` —
      debug-лог, тело заменит этап 4
- [x] 6.2 `src/orchestrator.ts`: на turn — свежий `VaultWriter`,
      `buildTools(writer)`, `buildSystemPrompt`; вызов
      `llm.chat(system, context, tools)`; пустой ответ при `writer.dirty` →
      `✓`; в память — `response + "\n\n[записано: <actionsSummary>]"` при
      `dirty`, наружу — чистый текст; возврат `{ chunks, flush }`, где
      `flush` при `dirty` выполняет `vaultGit.commitTurn(commitMessage())` →
      `reindex(written)`, ловя и логируя все ошибки внутри (design §1)
- [x] 6.3 `src/handlers/messages.ts`: отправить куски → `await flush()`
- [x] 6.4 `src/main.ts`: composition root — `initVault(vaultPath, timezone)`
      → `vaultGit.ensureRepo()` до приёма сообщений; `periodicPull` с
      `vault.pullIntervalSeconds`; провязка writer-фабрики/tools/prompt в
      оркестратор по правилам зависимостей architecture.md
- [x] 6.5 Юнит-тесты оркестратора с фейковыми LLM/VaultGit: turn с записью
      (маркер в сохранённом, чистый текст в chunks, коммит с правильным
      сообщением), ✓-фолбэк, ошибка commitTurn не роняет flush и не трогает
      ответ, turn без записей — без коммита, turn без tools-вызовов
      эквивалентен этапу 1
- [x] 6.6 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 7. Коробка

> files: Dockerfile, docker-compose.yml, instances/template/config.yaml.example
> depends_on: [1]
> tier: trivial
> brief: Механика без решений: git в рантайм-слой Dockerfile (apt-get
>   install -y git + rm -rf /var/lib/apt/lists/*; git должен работать под
>   uid 1000), ssh-волюм `./instances/${INSTANCE}/ssh:/ssh:ro` в compose
>   (эталон-фрагмент — docs/architecture.md), в config.yaml.example —
>   timezone и секция vault.pull_interval_seconds с комментариями, зеркаля
>   схему из секции 1.

- [x] 7.1 `Dockerfile`: бинарь `git` в рантайм-слое (`apt-get install -y
      git` + очистка кэша apt); работоспособность под uid 1000
- [x] 7.2 `docker-compose.yml`: волюм
      `./instances/${INSTANCE}/ssh:/ssh:ro`
- [x] 7.3 `instances/template/config.yaml.example`: `timezone` и секция
      `vault.pull_interval_seconds` с комментариями
- [x] 7.4 DoD: `docker compose build` проходит; `docker run --rm <image>
      git --version` отвечает; compose-конфиг валиден
      (`docker compose config` с тестовым `INSTANCE`)

## 8. Верификация этапа

> files: **
> depends_on: [1, 2, 3, 4, 5, 6, 7]
> tier: standard
> brief: Финальная сверка паритета с ../pinky_py в объёме этапа 2. Право
>   записи — весь репозиторий: чинить найденные баги точечно, архитектуру не
>   перекраивать. Живой smoke — стенд instances/smoke: бот запускается
>   локально в webhook-режиме (PINKY_*-оверрайды из instances/smoke/.env),
>   drive.mjs шлёт синтетические Telegram-апдейты в локальный webhook с
>   реальным Claude API; vault-проверки можно добавить отдельной фазой
>   drive.mjs или выполнить руками (файлы vault + git log + SELECT из
>   memory.db). Если ключей/окружения для живого smoke нет — секция
>   останавливается как BLOCKED с описанием, что осталось прогнать владельцу.

- [x] 8.1 Полный прогон: `npm run typecheck && npm run lint && npm test` —
      всё зелёное
- [x] 8.2 Живой smoke на стенде `instances/smoke` (расширить `drive.mjs`
      vault-фазой или проверить руками через тестовый бот): «запиши мысль
      X» → файл в `notes/` с правильным frontmatter и коммит
      `add note: …`; «запиши в дневник» → `daily/<дата>.md` с `**HH:MM** —`;
      «хочу посмотреть <тайтл>» → карточка в `media/`; в `messages`
      сохранён маркер `[записано: …]`, владельцу маркер не уходил;
      `git log` vault показывает по коммиту на turn
- [x] 8.3 Рестарт-инвариант: повторный старт не пересоздаёт скелет vault
      и не делает лишних коммитов
- [x] 8.4 `openspec validate --changes stage-2-vault`; пройтись по сценариям
      всех пяти спек-дельт и подтвердить соответствие реализации
      (паритет с `../pinky_py` в объёме этапа 2)
