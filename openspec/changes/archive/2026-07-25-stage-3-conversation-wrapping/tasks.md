# stage-3-conversation-wrapping — Tasks

## 1. Инфраструктура: croner и целостность lock-файла

> files: package.json, package-lock.json
> depends_on: []
> tier: trivial
> brief: Единственная секция с правом менять зависимости — остальным
>   package.json/package-lock.json запрещены манифестами. Ставим `croner`
>   (рантайм-зависимость, версия — через `npm view croner version`; на
>   2026-07-25 latest 10.0.1), API читаем через Context7, не из памяти.
>   Известные грабли репо: Windows-npm при установке выпиливает из лока
>   top-level записи Linux-only пакетов, из-за чего `npm ci` в Docker падает
>   с «Missing: @emnapi/core… from lock file». `@emnapi/core` и
>   `@emnapi/runtime` закреплены точными версиями в devDependencies именно
>   поэтому — не удалять; после установки проверить, что их top-level
>   записи в локе на месте. Ложный rc=1 от `npm run lint` (RTK-обёртка
>   парсит biome как ESLint) перепроверять через
>   `./node_modules/.bin/biome check .`.

- [x] 1.1 Установить `croner` как рантайм-зависимость (версия — по
      `npm view croner version`, не из памяти модели)
- [x] 1.2 Проверить целостность `package-lock.json`: top-level записи
      `node_modules/@emnapi/core` и `node_modules/@emnapi/runtime`
      присутствуют, точные пины в devDependencies не тронуты
- [x] 1.3 DoD: `npm ci` отрабатывает на чистом дереве; `docker compose build`
      проходит (шаг `npm ci` не падает). Docker недоступен → секция
      останавливается BLOCKED с точной ошибкой и остальными зелёными
      проверками

## 2. Конфиг: секция session

> files: src/config.ts, instances/template/config.yaml.example, tests/unit/config.test.ts
> depends_on: []
> tier: standard
> brief: Расширяем zod-схему в src/config.ts секцией `session` (YAML
>   snake_case → camelCase в Settings), паттерн «пустой ключ секции =
>   отсутствие» копировать с существующих `llm`/`vault` (z.preprocess).
>   Ключи и дефолты: idle_seconds 14400 и check_interval_minutes 15 — из
>   питон-референса (bot/config.py, instances/template/config.yaml.example);
>   min_messages_for_summary 4, min_wrap_interval_minutes 15,
>   summary_max_attempts 5 — наши гарды (design §5). Все — положительные
>   целые, ошибка валидации называет поле и файл. В
>   config.yaml.example — секция с комментарием к каждому ключу. Ложный rc=1
>   от `npm run lint` перепроверять `./node_modules/.bin/biome check .`.

- [x] 2.1 `src/config.ts`: zod-схема секции `session` (пять ключей,
      положительные целые, дефолты 14400 / 15 / 4 / 15 / 5; пустой ключ
      `session:` = отсутствие секции), `Settings.session` с camelCase-полями
- [x] 2.2 `instances/template/config.yaml.example`: секция `session` со
      всеми ключами, дефолтами и комментарием, что каждый делает
- [x] 2.3 Юнит-тесты: дефолты при отсутствующей и при пустой секции,
      частично заданная секция, невалидное значение (0, отрицательное,
      строка) → внятная ошибка с полем и файлом; существующие проверки
      BOM/timezone остаются зелёными
- [x] 2.4 DoD: `npm run typecheck && npm run lint && npm test` — зелёные,
      новые тесты видны в прогоне

## 3. Память: миграция 002 и API сворачивания

> files: migrations/002_conversations_wrap.sql, src/memory/store.ts, tests/integration/memory-store.test.ts
> depends_on: []
> tier: standard
> brief: Миграция 002 — только ADD COLUMN, все nullable кроме
>   summary_attempts (INTEGER NOT NULL DEFAULT 0): last_message_at,
>   wrapped_at, summary_path, log_path, summary_status, summary_attempts
>   (design §1; референс — pinky_py/migrations/002_conversations_wrap.sql,
>   у него первых трёх колонок хватало). Раннер миграций уже есть в
>   src/memory/db.ts — не трогать. В MemoryStore: saveMessage двигает
>   last_message_at; getContext(conversationId, limit) заменяется на
>   getRecentMessages(limit) — БЕЗ фильтра по беседе (design §4, питон
>   bot/memory/store.py::get_recent_messages); плюс
>   getConversationMessages, findConversationsToWrap(idleSeconds),
>   findPendingSummaries(maxAttempts), claimForWrap(id) (атомарный UPDATE …
>   WHERE wrapped_at IS NULL, успех по changes===1, design §2), пометки
>   markLog / markSummaryDone / markSummaryFailedAttempt / markSkipped,
>   lastWrapAt() (MAX(wrapped_at)). Тесты — на реальном SQLite; «тишину»
>   эмулировать подстановкой last_message_at или порогом 0 секунд, не
>   sleep'ом. Ложный rc=1 от `npm run lint` перепроверять
>   `./node_modules/.bin/biome check .`.

- [x] 3.1 `migrations/002_conversations_wrap.sql`: шесть ADD COLUMN с
      комментарием-шпаргалкой по состояниям беседы (активна / закрыта-
      несвёрнута / pending / done / skipped / failed)
- [x] 3.2 `src/memory/store.ts`: `saveMessage` обновляет `last_message_at`;
      `getContext` заменён на `getRecentMessages(limit)` (последние N по
      времени, без привязки к беседе, хронологический порядок)
- [x] 3.3 `src/memory/store.ts`: `getConversationMessages(id)` (все
      сообщения беседы с `created_at`, без лимита),
      `findConversationsToWrap(idleSeconds)` (не свёрнутые, с
      `last_message_at`, и закрытые ИЛИ затихшие; порядок по id),
      `findPendingSummaries(maxAttempts)`
- [x] 3.4 `src/memory/store.ts`: `claimForWrap(id)` — атомарный UPDATE
      (`wrapped_at = now`, `ended_at = COALESCE(ended_at, now)`,
      `summary_status = 'pending'`, `WHERE id = ? AND wrapped_at IS NULL`),
      возвращает признак успеха; пометки исхода (`log_path`,
      `summary_path` + `done`, инкремент попыток → `pending`/`failed`,
      `skipped`); `lastWrapAt()`
- [x] 3.5 Интеграционные тесты на реальном SQLite: применение 002 поверх
      базы версии 1 (старые строки валидны, `summary_attempts` = 0),
      движение `last_message_at`, `getRecentMessages` через границу беседы,
      кандидаты и не-кандидаты (свёрнутая, пустая, живая, `skipped`,
      `failed`), двойной клейм (второй возвращает отказ), клейм не
      переписывает существующий `ended_at`
- [x] 3.6 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 4. Vault: лог и выжимка беседы

> files: src/vault/writer.ts, tests/unit/vault-writer.test.ts, docs/vault-format.md
> depends_on: []
> tier: standard
> brief: Референс — pinky_py/bot/vault/writer.py::save_conversation (читать
>   файл): имена по времени НАЧАЛА беседы `YYYY-MM-DD-HHMM`, суффиксы
>   `-log` / `-summary`, коллизии через существующий uniquePath, каталог
>   conversations/ создаётся при отсутствии. Отличие от питона (design §6):
>   вместо одного save_conversation — ДВА метода, лог и выжимка пишутся в
>   разные моменты и разными проходами. Лог — без frontmatter, тело
>   заканчивается `\n`. Выжимка — frontmatter `created` (дата начала) и
>   `type: conversation` в этом порядке, затем тело и последней строкой
>   `Дословный лог: [[conversations/<имя лога без .md>]]` (design §7; у
>   питона ссылки нет — это наша трассировка). Обе записи дают ОДНУ часть
>   commit message `conversation: <штамп>` и один action «выжимка беседы» —
>   дедупликация уже есть в приватном `record`. Сериализация frontmatter —
>   существующий `dumpNote` (js-yaml CORE_SCHEMA), даты — через src/time.ts.
>   docs/vault-format.md дополнить разделом про `conversations/` с примерами
>   обоих файлов. Ложный rc=1 от `npm run lint` перепроверять
>   `./node_modules/.bin/biome check .`.

- [x] 4.1 `src/vault/writer.ts`: `saveConversationLog(transcript, startedAt)`
      — файл `conversations/<штамп>-log.md` без frontmatter, тело с
      гарантированным `\n` в конце, каталог создаётся при отсутствии
- [x] 4.2 `src/vault/writer.ts`: `saveConversationSummary(summary,
      logRelPath, startedAt)` — frontmatter (`created`, `type: conversation`),
      тело выжимки, пустая строка, строка со ссылкой-wikilink на лог
- [x] 4.3 Обе записи регистрируются частью commit message
      `conversation: <штамп>` и действием «выжимка беседы» (дедупликация —
      существующим механизмом)
- [x] 4.4 `docs/vault-format.md`: раздел про `conversations/` — имена
      файлов (штамп по началу беседы), frontmatter выжимки, отсутствие
      frontmatter у лога, формат реплик, ссылка выжимка → лог
- [x] 4.5 Юнит-тесты: имена по штампу начала (а не момента записи), лог без
      frontmatter и с `\n`, коллизия штампа → суффикс, frontmatter выжимки
      parse-back через gray-matter, ссылка на лог присутствует и указывает
      на реальный файл, commit message — одна часть `conversation: …`
- [x] 4.6 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 5. Conversation: транскрипт, сворачивание, fail-safe

> files: src/conversation/**, tests/unit/conversation.test.ts
> depends_on: [2, 3, 4]
> tier: complex
> brief: Ядро этапа, центр архитектуры — не импортировать grammY,
>   @anthropic-ai/sdk и better-sqlite3; зависимости приходят интерфейсами
>   (LLMProvider, MemoryStore, VaultSync из orchestrator.ts), тесты гоняются
>   на фейках. Референс — pinky_py/bot/conversation/wrapping.py:
>   `renderTranscript` (`**Пользователь:** …` / `**Ассистент:** …` через
>   пустую строку, без таймстемпов), `SUMMARY_SYSTEM_PROMPT` переносить
>   ДОСЛОВНО (он русский и содержит трактовку маркера «[записано: …]»),
>   вызов выжимки — `llm.chat(system, [{role:"user", content: transcript}])`
>   БЕЗ tools. Порядок шагов и все отличия от питона — design §2, §5, §6:
>   (1) прочитать сообщения; пусто → false; (2) короче
>   `session.minMessagesForSummary` → claim → dailyAppend транскрипта →
>   `skipped`, LLM не звать; (3) иначе claim (проигравший тихо выходит) →
>   записать ЛОГ и пометить `log_path`/`pending` → вызвать LLM → успех:
>   выжимка + `done`, падение: инкремент попыток, `pending` или `failed`
>   при потолке; (4) коммит vault выполняется В ОБЕИХ ветках, его ошибки
>   ловятся и логируются. Время начала беседы — `created_at` первого
>   сообщения (в БД это UTC) в таймзоне бота. Здесь же — гард антидребезга
>   для триггера «смена темы»: `lastWrapAt()` моложе
>   `session.minWrapIntervalMinutes` → отказ; функция экспортируется для
>   хендлера инструмента (секция 7). Ретрай `pending` перерендеривает
>   транскрипт из messages и НЕ переписывает лог. Ложный rc=1 от
>   `npm run lint` перепроверять `./node_modules/.bin/biome check .`.

- [x] 5.1 `src/conversation/transcript.ts`: `renderTranscript(messages)` —
      порт `render_transcript` (метки ролей, разделитель — пустая строка,
      неизвестная роль → сырое значение)
- [x] 5.2 `src/conversation/wrap.ts`: `SUMMARY_SYSTEM_PROMPT` дословно из
      референса; `wrapConversation(conversationId, deps)` — порядок шагов
      из design §6 (лог до экстракции, коммит в обеих ветках, статусы),
      возврат «свернул / нечего сворачивать»
- [x] 5.3 Порог и клейм: беседа короче порога → `dailyAppend` транскрипта
      и статус `skipped` без вызова LLM; в остальных случаях — клейм через
      `claimForWrap`, проигравший выходит без записи и без ошибки
- [x] 5.4 Ретрай выжимки: `retrySummary(conversationId, deps)` —
      перерендер транскрипта, вызов LLM, запись выжимки рядом с
      существующим логом; лог не переписывается; потолок попыток →
      `failed` с ошибкой в лог
- [x] 5.5 `src/conversation/index.ts`: узкий публичный вход
      (`wrapConversation`, `retrySummary`, гард антидребезга,
      `renderTranscript`)
- [x] 5.6 Юнит-тесты на фейковых LLM/memory/vault: рендер транскрипта,
      пустая беседа → false, коротышка → daily и `skipped` без вызова LLM,
      обычное сворачивание → лог + выжимка + `done` + коммит, падение
      экстракции → лог записан и закоммичен, статус `pending`, попытки
      растут, ретрай дописывает выжимку и не трогает лог, потолок →
      `failed`, проигравший клейм ничего не пишет, падение коммита не
      отменяет пометок
- [x] 5.7 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 6. Scheduler: croner-джоба и idle-reaper

> files: src/scheduler/**, tests/unit/reaper.test.ts
> depends_on: [1, 2, 3, 5]
> tier: standard
> brief: Референс поведения — pinky_py/bot/scheduler/reaper.py, но БЕЗ его
>   питоньей специфики: у нас нет персистентного jobstore, поэтому нет и
>   модульной переменной `_deps` — зависимости передаются замыканием из
>   composition root (design §8). `runIdleReaper(deps)`: пройти
>   `findConversationsToWrap(session.idleSeconds)` и
>   `findPendingSummaries(session.summaryMaxAttempts)`, по каждой беседе
>   вызвать сворачивание/ретрай из секции 5 в собственном try/catch —
>   падение одной не прерывает проход. Авто-сворачивание МОЛЧАЛИВОЕ: в
>   Telegram ничего не отправляется. Джоба на croner с периодом
>   `session.checkIntervalMinutes` в таймзоне бота и защитой от наложения
>   проходов; экспортировать способ остановки для graceful shutdown.
>   Точный синтаксис croner (паттерн из минут, опции overrun-protection и
>   таймзоны, метод stop) — по актуальным докам через Context7, НЕ из
>   памяти модели. Тесты — на фейковых зависимостях, время не sleep'ить.
>   Ложный rc=1 от `npm run lint` перепроверять
>   `./node_modules/.bin/biome check .`.

- [x] 6.1 `src/scheduler/reaper.ts`: `runIdleReaper(deps)` — кандидаты на
      сворачивание и на ретрай выжимки, изоляция ошибок по беседе,
      info-лог на каждую свёрнутую, ничего в Telegram
- [x] 6.2 `src/scheduler/index.ts`: создание croner-задачи с периодом
      `session.checkIntervalMinutes`, таймзоной бота и защитой от
      наложения проходов; возврат ручки для остановки
- [x] 6.3 Юнит-тесты на фейках: затихшая сворачивается, живая — нет,
      закрытая-несвёрнутая сворачивается, пустая пропускается, падение на
      одной беседе не мешает остальным, `pending` уходит в ретрай,
      `failed`/`skipped` не берутся, в чат ничего не отправляется
- [x] 6.4 DoD: `npm run typecheck && npm run lint && npm test` — зелёные;
      синтаксис croner подтверждён актуальными доками (Context7), не памятью

## 7. Tools и промпт: end_conversation

> files: src/tools/definitions.ts, src/prompt.ts, tests/integration/tools.test.ts, tests/unit/prompt.test.ts
> depends_on: [5]
> tier: standard
> brief: Четвёртый инструмент Claude — `end_conversation` (в питон-референсе
>   его НЕТ, это триггер «явная смена темы» из docs/spec.md; обоснование —
>   design §3). Схема входа — zod, как у существующих трёх (единый источник
>   правды: из неё и JSON Schema через z.toJSONSchema, и тип входа);
>   параметров либо нет, либо один опциональный `reason` (строка, для лога).
>   Хендлер НИЧЕГО не пишет и не сворачивает: проверяет гард антидребезга из
>   секции 5 и при успехе поднимает флаг отложенного сворачивания у turn'а
>   (сигнатура `buildTools` расширяется — интеграцию делает секция 8).
>   Результат для модели — принято («свернём после ответа») либо отказ с
>   причиной, чтобы модель не била вслепую. Сигнал НЕ считается записью в
>   vault: `writer.dirty` от него не меняется, маркер «[записано: …]» не
>   появляется. В src/prompt.ts — абзац в TOOL_USAGE_RULES: когда звать
>   (владелец закрыл тему и перешёл к другой) и когда нет (пауза, смена
>   подтемы); остальной текст правил не переписывать. Ложный rc=1 от
>   `npm run lint` перепроверять `./node_modules/.bin/biome check .`.

- [x] 7.1 `src/tools/definitions.ts`: zod-схема и описание
      `end_conversation` на русском; JSON Schema — тем же механизмом, что у
      существующих инструментов
- [x] 7.2 Хендлер: проверка гарда антидребезга, подъём флага отложенного
      сворачивания, тексты результата для принятого и отклонённого сигнала;
      запись в vault не выполняется
- [x] 7.3 `src/prompt.ts`: абзац про `end_conversation` в правилах работы с
      инструментами (существующий текст правил сохранить)
- [x] 7.4 Юнит-тесты: инструментов ровно четыре, схема `end_conversation`
      валидна, сигнал поднимает флаг и не трогает `writer.dirty`, отказ
      гарда возвращает причину и флага не поднимает, промпт содержит новый
      абзац и прежние правила
- [x] 7.5 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 8. Интеграция: turn, команды, composition root

> files: src/orchestrator.ts, src/handlers/commands.ts, src/handlers/messages.ts, src/main.ts, tests/unit/orchestrator.test.ts, tests/unit/commands.test.ts
> depends_on: [2, 3, 4, 5, 6, 7]
> tier: complex
> brief: Интеграционная секция — собирает 2–7 в живой цикл. Оркестратор:
>   контекст берётся `getRecentMessages(maxContextMessages)` вместо
>   `getContext(conversationId, …)`; `buildTools` получает способ поднять
>   флаг конца беседы; `flush()` после коммита turn'а выполняет отложенное
>   сворачивание, ловя и логируя свои ошибки — ответ владельцу уже
>   доставлен и не должен страдать (design §3, паттерн из stage-2 §1).
>   Команды (референс — pinky_py/bot/handlers/commands.py после PR #12):
>   `/new` УДАЛЯЕТСЯ, вместо неё `/end` — свернуть активную беседу и
>   ответить прощанием голосом personality; нечего сворачивать → «Пока
>   нечего сворачивать.» без вызова LLM на прощание. `/start` — приветствие
>   голосом personality. Обе реплики: `llm.chat(buildSystemPrompt(settings),
>   [{role:"user", content:<интент>}])` без инструментов, интенты из
>   референса дословно, при пустом ответе или ошибке — статичный фолбэк.
>   Typing-индикатор на обеих командах через существующий
>   src/handlers/typing.ts. Подсказка о неизвестной команде — «Не знаю такую
>   команду. Доступные: /start, /end». `/help`, `/set` и регистрацию
>   подсказок у Telegram НЕ добавлять — это следующий change. main.ts:
>   стартовый проход реапера ОДИН РАЗ синхронно после миграций и готовности
>   vault, но ДО приёма сообщений; затем запуск croner-задачи; остановка
>   задачи в graceful shutdown рядом с закрытием сервера. Ложный rc=1 от
>   `npm run lint` перепроверять `./node_modules/.bin/biome check .`.

- [x] 8.1 `src/orchestrator.ts`: контекст из `getRecentMessages`; проброс
      флага конца беседы в `buildTools`; `flush()` — коммит turn'а, затем
      отложенное сворачивание с перехватом и логированием ошибок
- [x] 8.2 `src/handlers/commands.ts`: `/start` и `/end` с репликами голосом
      personality и фолбэками, typing на время работы, `/end` без беседы →
      «Пока нечего сворачивать.», новая подсказка о неизвестной команде;
      `/new` удалена
- [x] 8.3 `src/main.ts`: стартовый проход реапера до приёма сообщений,
      запуск периодической задачи, её остановка при shutdown; провязка
      зависимостей по правилам docs/architecture.md
- [x] 8.4 Юнит-тесты оркестратора: turn без сигнала ведёт себя как этап 2
      (существующие тесты зелёные), turn с сигналом — ответ доставлен и
      только потом сворачивание, падение сворачивания не трогает ответ,
      контекст собирается через границу беседы
- [x] 8.5 Юнит-тесты команд на фейках: `/end` сворачивает и отвечает
      прощанием, `/end` без беседы не зовёт LLM, `/start` отвечает репликой
      модели, фолбэк при ошибке LLM, неизвестная команда не уходит в LLM
- [x] 8.6 DoD: `npm run typecheck && npm run lint && npm test` — зелёные

## 9. Верификация этапа

> files: **
> depends_on: [1, 2, 3, 4, 5, 6, 7, 8]
> tier: standard
> brief: Финальная сверка: паритет с ../pinky_py в объёме PR #11 + #12 плюс
>   четыре защиты и линк выжимка → лог, которых у питона нет. Право записи —
>   весь репозиторий: найденные баги чинить точечно, архитектуру не
>   перекраивать. Живой smoke — стенд instances/smoke (бот поднимается
>   локально в webhook-режиме на PINKY_*-оверрайдах из instances/smoke/.env,
>   drive.mjs шлёт синтетические Telegram-апдейты в локальный webhook с
>   реальным Claude API); для этапа 3 добавить фазу сворачивания или
>   выполнить проверки руками (файлы в conversations/, git log, SELECT из
>   memory.db). Тишину на стенде не выжидать: короткий
>   `session.idle_seconds` в конфиге стенда либо подстановка
>   `last_message_at` в базу. Нет ключей/окружения для живого smoke →
>   секция останавливается BLOCKED с описанием, что осталось прогнать
>   владельцу.

- [x] 9.1 Полный прогон: `npm run typecheck && npm run lint && npm test` —
      всё зелёное
- [x] 9.2 Живой smoke, сворачивание по команде: диалог из нескольких реплик
      → `/end` → в `conversations/` появились `<штамп>-log.md` и
      `<штамп>-summary.md`, выжимка ссылается wikilink'ом на лог, в git
      коммит `conversation: <штамп>`, в базе `summary_status = 'done'`,
      владельцу пришло прощание голосом personality
- [x] 9.3 Живой smoke, порог и тишина: беседа из двух реплик → сворачивание
      уходит записью в `daily/` без файлов в `conversations/` и без вызова
      LLM; затихшая беседа сворачивается фоновым проходом молча (в чат
      ничего не приходит)
- [x] 9.4 Живой smoke, рестарт: незакрытая беседа переживает перезапуск
      (контекст на месте); беседа с истёкшей паузой сворачивается стартовым
      проходом до приёма сообщений
- [x] 9.5 Fail-safe: смоделировать падение экстракции (например, заведомо
      неверная модель в конфиге стенда на один прогон) → лог записан и
      закоммичен, статус `pending`, следующий проход дописывает выжимку
      рядом с существующим логом
- [x] 9.6 `openspec validate --changes stage-3-conversation-wrapping`;
      пройтись по сценариям всех семи спек-дельт и подтвердить соответствие
      реализации
