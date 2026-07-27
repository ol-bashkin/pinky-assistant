## 1. Гигиена репо: гейт typecheck и сведение тестов writer'а

> files: tsconfig.typecheck.json, package.json, docs/architecture.md,
>   tests/unit/vault-writer.test.ts, tests/integration/vault-writer.test.ts,
>   tests/unit/claude-adapter.test.ts, tests/unit/prompt.test.ts,
>   tests/unit/reaper.test.ts (шов с 6: только починка ошибок типов,
>   выявленных расширением гейта — фабрику `makeDeps()` не трогать, её
>   дополняет секция 6)
> depends_on: []
> tier: trivial
> exports: действие «перевод гейта typecheck на tsconfig.typecheck.json»:
>   владелец — 1, package.json (`scripts.typecheck`)
> imports: нет
> brief: Инфраструктурная секция, идёт первой и одиночной волной — она меняет
>   смысл команды `npm run typecheck`, которую в DoD зовут все остальные
>   секции. Две несвязанные правки гигиены (design §7, §8).
>   (1) Сейчас `tsconfig.json` содержит `include: ["src"]`, поэтому тесты вне
>   тайпчека и зелёный гейт слабее, чем выглядит. Создать
>   `tsconfig.typecheck.json`: `extends: "./tsconfig.json"`, `noEmit: true`,
>   `rootDir: "."` (без оверрайда `rootDir` компилятор ругается на файлы вне
>   `src`), `include: ["src", "tests"]`. Перевести `scripts.typecheck` на
>   `tsc -p tsconfig.typecheck.json`. `tsconfig.json` НЕ трогать: он вход
>   сборки и скопирован в Dockerfile (`COPY tsconfig.json ./`) — правка его
>   роли ломает деплой-путь. **Долг разгребается здесь же.** Замер на фазе
>   propose («ошибок в тестах нет») опровергнут гейтом на прогоне: расширение
>   тайпчека на `tests/` вскрывает шесть ошибок в трёх файлах —
>   `tests/unit/claude-adapter.test.ts` (4× TS2532 `Object is possibly
>   'undefined'` на `create.mock.calls[...]`), `tests/unit/prompt.test.ts`
>   (TS2741: в фикстуре `makeSettings()` нет обязательного поля `session`),
>   `tests/unit/reaper.test.ts` (TS2532 на индексном доступе к массиву).
>   Все три — в манифесте секции; чинить минимально и по месту (non-null
>   assertion / `?.` / дополнение фикстуры), поведение тестов не менять, ни
>   одного теста не отключать и не удалять. В `reaper.test.ts` грант узкий:
>   только ошибка типа, фабрику `makeDeps()` не трогать — её дополняет
>   секция 6.
>   (2) Тесты vault-writer'а разрезаны по двум файлам. Перенести содержимое
>   `tests/unit/vault-writer.test.ts` в `tests/integration/vault-writer.test.ts`
>   (writer пишет на диск — тесты интеграционные по природе), удалить
>   unit-файл. Дублирующиеся хелперы/фикстуры свести, ни одного теста не
>   потерять.
>   (3) Новый конфиг коммитится → дописать `tsconfig.typecheck.json` в
>   `docs/architecture.md`: в дерево структуры кода (рядом с `package.json /
>   tsconfig.json / biome.json`) и в список «Коммитится в git».

- [x] 1.1 Создать `tsconfig.typecheck.json` (`extends` рабочего конфига,
      `noEmit`, `rootDir: "."`, `include: ["src", "tests"]`)
- [x] 1.2 Перевести `scripts.typecheck` в `package.json` на
      `tsc -p tsconfig.typecheck.json`
- [x] 1.3 Перенести все тесты из `tests/unit/vault-writer.test.ts` в
      `tests/integration/vault-writer.test.ts`, свести дубли хелперов
- [x] 1.4 Удалить `tests/unit/vault-writer.test.ts`
- [x] 1.5 Дописать `tsconfig.typecheck.json` в дерево структуры и в список
      «Коммитится в git» в `docs/architecture.md`
- [x] 1.6 DoD: секция исполняется **одиночной волной** (перестраивает общее
      состояние — смысл `npm run typecheck` для всех остальных секций).
      `npm run typecheck` — в сыром выводе `No errors found`; код возврата
      свидетельством не считается (под RTK tsc отдаёт rc=1 при чистом
      выводе). Доказательство, что гейт реально расширился: временно внести
      заведомую ошибку типа в любой файл под `tests/` (например
      `const x: number = "строка"`), убедиться, что `npm run typecheck`
      теперь её печатает с путём внутри `tests/`, и откатить правку.
      `find tests -name vault-writer.test.ts` возвращает **ровно один** путь —
      `tests/integration/vault-writer.test.ts`. `npm test` — в сыром выводе
      число тестов не меньше 228 (baseline до change'а: 19 файлов /
      228 тестов), файлов — 18 (unit-файл writer'а слит).
      `rtk proxy git status --short` показывает удаление
      `tests/unit/vault-writer.test.ts`.

## 2. Настройки: миграция и хранилище

> files: migrations/003_settings.sql, src/settings-store.ts,
>   tests/integration/settings-store.test.ts,
>   tests/integration/memory-store.test.ts (узкий грант: только ассерты
>   версии схемы и состава таблиц, поднятые миграцией 003)
> depends_on: [1]
> tier: standard
> exports: - `type TunableKey = "max_context_messages" | "session_idle_seconds"`
>   — src/settings-store.ts → секции 6, 7, 8
>   - `TUNABLE_ALIASES: readonly ["context", "idle"]` — src/settings-store.ts
>   → секция 5
>   - `interface SettingsReader { getEffective(key: TunableKey): number }` —
>   src/settings-store.ts → секции 6, 7
>   - `interface SettingsMutator { apply(alias: string, raw: string): string;
>   describe(): string }` — src/settings-store.ts → секции 4, 5, 7
>   - `class SettingsStore implements SettingsReader, SettingsMutator`,
>   конструктор `new SettingsStore(db: Database, defaults: Record<TunableKey,
>   number>)` — src/settings-store.ts → секция 8
> imports: нет
> brief: Порт `bot/settings_store.py` + `migrations/003_settings.sql` по
>   поведению, не построчно (design §1–§5). Путь модуля задан
>   docs/architecture.md — плоский `src/settings-store.ts`, НЕ папка
>   `src/settings/`.
>   Миграция: `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,
>   value TEXT NOT NULL)`. Механизм применения уже есть (`runMigrations`),
>   трогать его не надо; номер 003 — 002 занят этапом 3.
>   Whitelist — одна таблица-константа, из неё строятся и `TUNABLE_ALIASES`
>   (для enum схемы инструмента в секции 5), и текст ошибки «Доступны: …», и
>   сводка: алиас `context` → ключ `max_context_messages`, парсер целого,
>   1–100, формат «N сообщений», подпись «сколько последних сообщений
>   помнить»; алиас `idle` → ключ `session_idle_seconds`, парсер
>   длительности, 600–86400, формат «N ч» при кратности 3600, иначе «N мин»
>   при кратности 60, иначе «N с», подпись «через сколько тишины сворачивать
>   беседу».
>   Парсер длительности: `6h`/`90m`/`30s`/голые секунды, регистр и пробелы не
>   важны. **Инвариант, который держит эта секция**: нефинитное значение
>   (`infh`, `nanh`, `inf`) не может ни попасть в БД, ни уронить процесс —
>   проверка `Number.isFinite` стоит в парсере ДО проверки диапазона
>   (design §4; в питоне это чинили отдельным фиксом поверх — здесь сразу).
>   Для целых использовать `Number(...)` + `Number.isInteger`, НЕ `parseInt`:
>   `parseInt("25abc")` молча вернёт 25.
>   `getEffective(key)` — SELECT по ключу, иначе дефолт из конструктора;
>   читать из БД на каждый вызов, без кэша (design §5): свойство «действует
>   без рестарта» важнее экономии на чтении по первичному ключу.
>   `apply(alias, raw)` — валидация и upsert (`INSERT OR REPLACE`), возврат
>   `Готово: <подпись> — теперь <значение>.`; отказы — брошенной ошибкой с
>   текстами: `не знаю настройку «X». Доступны: context, idle` /
>   `не понял значение «X» для «alias»` / `«alias» должно быть в диапазоне
>   <min>–<max>` (границы в человекочитаемом формате).
>   `describe()` — «Текущие настройки:», строка на алиас
>   `• <алиас> — <значение> (<подпись>)`, пустая строка, `Изменить: /set
>   context 25 · /set idle 6h`.
>   Косметику питона воспроизводим как есть: для `context` сообщение о
>   диапазоне выходит «1 сообщений–100 сообщений» — это паритет, не чинить
>   (design §10).
>   Все тесты секции — в ОДНОМ файле `tests/integration/settings-store.test.ts`
>   (БД поднимается `new Database(":memory:")`); отдельного unit-файла на
>   парсер не заводить — именно этот разрез лечит секция 1 (design §8).
>   **Хвост миграции.** Миграция 003 поднимает версию схемы с 2 до 3, а
>   существующий `tests/integration/memory-store.test.ts` ассертит 2 и состав
>   таблиц без `settings` — без правки он падает двумя кейсами
>   (`создаёт схему на пустой базе`, `повторный запуск ничего не применяет`).
>   Файл внесён в манифест секции узким грантом: править ТОЛЬКО ассерты версии
>   и состава таблиц, приводя их к дельта-спеке memory (все три миграции
>   применены, версия = 3, таблица `settings` присутствует). Остальные кейсы
>   файла не трогать.

- [x] 2.1 Создать `migrations/003_settings.sql` (таблица `settings`: `key`
      TEXT PRIMARY KEY, `value` TEXT NOT NULL, с комментарием о назначении)
- [x] 2.2 Создать `src/settings-store.ts`: таблица whitelist'а, `TunableKey`,
      `TUNABLE_ALIASES`, парсер длительности с отсечением нефинитных,
      парсер целого, форматтеры значений
- [x] 2.3 Объявить интерфейсы `SettingsReader` и `SettingsMutator`
- [x] 2.4 Реализовать `SettingsStore`: `getEffective`, `apply`, `describe`
- [x] 2.5 Создать `tests/integration/settings-store.test.ts`: дефолт без
      оверрайда, оверрайд поверх дефолта, upsert повторного значения,
      персист между экземплярами стора на одной БД, `6h`/`90m`/`30s`/голые
      секунды, `infh` и `nanh` (ошибка разбора, БД пуста, процесс жив),
      `25abc` для `context`, границы 1/100 и 600/86400 включительно и
      промахи за них, неизвестный алиас, тексты подтверждения и `describe()`
- [x] 2.6 DoD: `npm test` — в сыром выводе присутствует
      `tests/integration/settings-store.test.ts` (отсутствие имени файла =
      сюита не подхвачена, пустой прогон), все тесты файла зелёные, общее
      число тестов выросло относительно baseline 228.
      `npm run typecheck` — `No errors found` в сыром выводе.
      Миграция проверяется на живой БД, а не только глазами: прогнать
      `node --input-type=module -e` со сборкой `openDb` + `runMigrations` на
      временном файле и напечатать
      `SELECT name FROM sqlite_master WHERE type='table'` и
      `SELECT MAX(version) FROM schema_version` — в выводе обязаны быть
      таблица `settings` и версия `3`.

## 3. Конфиг: верхняя граница check_interval_minutes

> files: src/config.ts, tests/unit/config.test.ts,
>   instances/template/config.yaml.example
> depends_on: [1]
> tier: trivial
> exports: нет
> imports: нет
> brief: Баг (решение владельца, design §6): `session.check_interval_minutes`
>   ≥ 61 роняет бота на старте. Планировщик строит cron-паттерн
>   `*/N * * * *`, а croner на шаге больше максимума части бросает
>   `TypeError: CronPattern: Syntax error, steps cannot be greater than
>   maximum value of part (60)`; `initializeScheduler` в `main.ts` вызывается
>   без `try`, поэтому исключение уходит в `main().catch` → `process.exit(1)`
>   — причём уже ПОСЛЕ стартового прохода реапера, то есть бот успевает
>   поработать и умирает на ровном месте. Замерено: `*/60` валиден, `*/61`
>   бросает.
>   Лечение — валидацией конфига, а не обходом croner: в `sessionSchema`
>   у `check_interval_minutes` добавить `.max(60)` к существующей цепочке
>   `z.number().int().positive()`. Падение переезжает на загрузку конфига —
>   до Telegram и до реапера. Механика внятных ошибок уже есть в
>   `loadSettings` (сбор `err.issues` в строку `поле: сообщение`); убедиться,
>   что сообщение называет поле, файл и границу 60 — при необходимости задать
>   свой текст сообщения в схеме.
>   Поддерживать периоды > 60 минут НЕ надо: это смена механизма планирования
>   (90 минут вообще не выражается cron-паттерном) ради значения, которого нет
>   ни в одном живом конфиге и которое противоречит подсказке `/help`.
>   В `instances/template/config.yaml.example` отметить допустимый диапазон в
>   комментарии к `check_interval_minutes` (строка уже есть, править только
>   комментарий).

- [x] 3.1 Добавить `.max(60)` для `check_interval_minutes` в `sessionSchema`
      (`src/config.ts`) с сообщением, называющим границу
- [x] 3.2 Тесты границы в `tests/unit/config.test.ts`: `60` — конфиг принят,
      `61` — `loadSettings` бросает, и текст ошибки содержит имя поля, путь
      файла и `60`
- [x] 3.3 Отметить диапазон 1–60 в комментарии к `check_interval_minutes` в
      `instances/template/config.yaml.example`
- [x] 3.4 DoD: `npm test` — в сыром выводе есть `tests/unit/config.test.ts` и
      имена обоих новых кейсов границы (60 принят / 61 отвергнут); прогон без
      них = пустая проверка. `npm run typecheck` — `No errors found`.

## 4. Команды /set и /help

> files: src/handlers/commands.ts, tests/unit/commands.test.ts
> depends_on: [1, 2]
> tier: standard
> exports: - `makeCommands(settings: Settings, memory: CommandsMemory, llm:
>   LLMProvider, vaultGit: VaultSync, settingsStore: SettingsMutator):
>   Composer<Context>` — src/handlers/commands.ts → секция 8. Меняет
>   существующую сигнатуру (добавлен 5-й параметр); потребители вне этой
>   секции: `src/main.ts` (секция 8, есть встречный `imports`).
>   `tests/unit/commands.test.ts` — в манифесте этой секции.
> imports: - от 2: `interface SettingsMutator { apply(alias: string, raw:
>   string): string; describe(): string }` — `/set` зовёт `apply` на
>   аргументах и `describe` без них
> brief: Порт `/set`, `/help` и help-aware неизвестной команды из
>   `bot/handlers/commands.py` (design §9).
>   `/set`: разобрать текст сообщения по пробелам; меньше трёх частей —
>   ответить `settingsStore.describe()`; иначе `apply(parts[1], parts[2])`,
>   при брошенной ошибке ответить `Не вышло: <текст ошибки>`. Лишние части
>   игнорируются (паритет). LLM на этом пути не зовётся.
>   `/help`: статичный текст (порт `_HELP_TEXT` дословно) — список `/start`,
>   `/end`, `/set` с тремя формами вызова и диапазонами, `/help`; затем
>   строки «Настройки можно менять и словами — просто попроси.» и «Частоту
>   проверки тишины менять только через config.yaml + перезапуск.».
>   Текст неизвестной команды меняется с «Не знаю такую команду. Доступные:
>   /start, /end» на «Не знаю такую команду. /help — список команд.»
>   **Свойство, которое обязана удержать эта секция**: catch-all
>   `composer.hears(/^\//)` ловит любое сообщение со слэша, поэтому `/set` и
>   `/help` обязаны быть зарегистрированы ДО него, а сам catch-all остаться
>   последним в файле. Иначе новые команды молча превратятся в «Не знаю такую
>   команду» — отказ без ошибки, которого тест на неизвестную команду не
>   увидит. Закрыть отдельным тестом, а не только порядком строк.

- [x] 4.1 Добавить 5-й параметр `settingsStore: SettingsMutator` в
      `makeCommands`
- [x] 4.2 Реализовать `/set`: без аргументов — `describe()`, с аргументами —
      `apply()`, отказ — `Не вышло: <причина>`
- [x] 4.3 Реализовать `/help` со статичным текстом (порт `_HELP_TEXT`)
- [x] 4.4 Заменить текст ответа на неизвестную команду на help-aware
- [x] 4.5 Проверить, что catch-all `composer.hears(/^\//)` остался последним
      в цепочке, после `/set` и `/help`
- [x] 4.6 Тесты в `tests/unit/commands.test.ts`: `/set` без аргументов даёт
      сводку; `/set context 25` даёт подтверждение и зовёт `apply`;
      `/set idle 5m` даёт `Не вышло: …` с границами; `/set verbosity 3` даёт
      `Не вышло: не знаю настройку …`; `/help` отвечает списком команд;
      `/foo` даёт help-aware ответ; **`/set` и `/help` не перехватываются
      catch-all'ом**; ни на одном из этих путей LLM не вызывается
- [x] 4.7 DoD: `npm test` — в сыром выводе есть `tests/unit/commands.test.ts`
      и имена новых кейсов, включая тест на неперехват `/set` и `/help`
      catch-all'ом; все зелёные. `npm run typecheck` — `No errors found`.

## 5. Инструмент update_setting

> files: src/tools/definitions.ts, tests/integration/tools.test.ts
> depends_on: [1, 2]
> tier: standard
> exports: - `buildTools(writer: VaultWriter, settingsStore: SettingsMutator,
>   endConversationSetup?: { guard: WrapGuardDeps; setWrapFlag: () => void }):
>   Tool[]` — src/tools/definitions.ts → секция 7. Меняет существующую
>   сигнатуру (новый обязательный 2-й параметр перед опциональным);
>   потребители вне этой секции: `src/orchestrator.ts` (секция 7, есть
>   встречный `imports`). `tests/integration/tools.test.ts` — в манифесте
>   этой секции.
> imports: - от 2: `interface SettingsMutator { apply(alias: string, raw:
>   string): string; describe(): string }` — хендлер `update_setting` зовёт
>   `apply`
>   - от 2: `TUNABLE_ALIASES: readonly ["context", "idle"]` — из него
>   строится `enum` поля `setting` в zod-схеме
> brief: Пятый инструмент в наборе, порт `bot/tools/definitions.py`.
>   Схема (zod → `z.toJSONSchema`, как у остальных): `setting` — enum,
>   построенный ИЗ `TUNABLE_ALIASES`, а не выписанный руками (в питоне enum и
>   таблица настроек живут раздельно и синхронизируются глазами — не
>   повторять), с описанием «context — сколько последних сообщений помнить
>   (1–100); idle — через сколько тишины сворачивать беседу (например 6h,
>   90m)»; `value` — string, «Новое значение: число для context, длительность
>   для idle»; оба required.
>   Хендлер: `settingsStore.apply(args.setting, String(args.value))` —
>   приведение к строке обязательно, модель присылает и числа. Возврат —
>   текст подтверждения от `apply`. Ошибку валидации НЕ глотать: пробросить,
>   tool-цикл адаптера сам завернёт её в `is_error`, и модель увидит причину
>   (так же устроены остальные инструменты).
>   Описание инструмента: «Изменить настройку бота по явной просьбе владельца:
>   context (объём рабочей памяти) или idle (через сколько тишины сворачивать
>   беседу).»
>   Сигнатура: `settingsStore` встаёт ВТОРЫМ параметром, перед опциональным
>   `endConversationSetup` — обязательный параметр после опционального
>   невыразим. Все вызовы в `tests/integration/tools.test.ts` (их там
>   несколько, часть без `endConversationSetup`) поправить под новый порядок.
>   Шапку файла тоже поправить: комментарий «update_setting — этап 3, не
>   переносится» устарел этим change'ем.
>   `src/prompt.ts` НЕ трогать (design §2a): его перечисление — про
>   инструменты записи, `update_setting` в vault не пишет; питон промпт в
>   PR #13 не менял.

- [x] 5.1 Объявить zod-схему `update_setting` с enum из `TUNABLE_ALIASES`
- [x] 5.2 Добавить пятый элемент в массив `buildTools` с русским описанием
- [x] 5.3 Реализовать хендлер: `apply(setting, String(value))`, ошибка
      пробрасывается наверх
- [x] 5.4 Добавить параметр `settingsStore` вторым в сигнатуру `buildTools`
- [x] 5.5 Обновить устаревшую шапку файла про «update_setting — этап 3»
- [x] 5.6 Поправить все вызовы `buildTools` в
      `tests/integration/tools.test.ts` под новый порядок параметров
- [x] 5.7 Тесты: в наборе пять инструментов; `input_schema` у
      `update_setting` содержит enum `["context", "idle"]` и required
      `["setting", "value"]`; валидный вызов зовёт `apply` и возвращает
      подтверждение; отказ `apply` пробрасывается ошибкой; числовой `value`
      приводится к строке
- [x] 5.8 DoD: `npm test` — в сыром выводе есть
      `tests/integration/tools.test.ts` и имена новых кейсов
      `update_setting`; все зелёные. `npm run typecheck` —
      `No errors found`. `rtk proxy git diff --stat src/prompt.ts` — пусто
      (промпт не тронут).

## 6. Реапер: порог тишины из настроек

> files: src/scheduler/reaper.ts, src/scheduler/index.ts,
>   tests/unit/reaper.test.ts, tests/unit/scheduler.test.ts
> depends_on: [1, 2]
> tier: standard
> exports: - `interface ReaperDeps { settings: Pick<Settings, "session" |
>   "vaultPath" | "timezone">; memory: ReaperMemory; llm: LLMProvider;
>   vaultGit: VaultSync; settingsStore: SettingsReader }` —
>   src/scheduler/reaper.ts → секция 8. Меняет существующий интерфейс
>   (новое обязательное поле); потребители вне этой секции: `src/main.ts`
>   (секция 8, есть встречный `imports`). `src/scheduler/index.ts` и оба
>   тест-файла — в манифесте этой секции.
> imports: - от 2: `interface SettingsReader { getEffective(key: TunableKey):
>   number }` — `runIdleReaper` берёт им порог тишины на каждом проходе
>   - от 2: `type TunableKey = "max_context_messages" | "session_idle_seconds"`
>   — типизация ключа в вызове `getEffective("session_idle_seconds")`
> brief: Сейчас `runIdleReaper` берёт порог из
>   `deps.settings.session.idleSeconds`. Заменить на
>   `deps.settingsStore.getEffective("session_idle_seconds")`.
>   **Свойство, которое обязана удержать эта секция**: чтение происходит
>   ВНУТРИ `runIdleReaper`, на каждом проходе, а не при сборке
>   `initializeScheduler` — иначе `/set idle 6h` не подействует до рестарта,
>   и главное свойство change'а потеряется. `initializeScheduler` только
>   протаскивает `deps` дальше; его лог стартового прохода
>   (`{ idleSeconds: settings.session.idleSeconds }`) тоже перевести на
>   эффективное значение, чтобы лог не врал.
>   `summary_max_attempts` остаётся конфигурным — на лету не меняется.
>   Двойной расход попыток за проход (подряд идущие
>   `findConversationsToWrap` и `findPendingSummaries`) — принятое поведение,
>   НЕ чинить (design §10); при правках рядом не «оптимизировать» порядок
>   вызовов.
>   В обоих тест-файлах есть фабрики `makeDeps()`, собирающие `ReaperDeps`, —
>   их надо дополнить фейковым `settingsStore` (объект с `getEffective`),
>   иначе тайпчек тестов (включённый секцией 1) покраснеет.

- [x] 6.1 Добавить поле `settingsStore: SettingsReader` в `ReaperDeps`
- [x] 6.2 Читать порог в `runIdleReaper` через
      `getEffective("session_idle_seconds")` на каждом проходе
- [x] 6.3 Перевести лог стартового прохода в `initializeScheduler` на
      эффективное значение
- [x] 6.4 Дополнить `makeDeps()` в `tests/unit/reaper.test.ts` и
      `tests/unit/scheduler.test.ts` фейковым `settingsStore`
- [x] 6.5 Тест: оверрайд порога меняет состав кандидатов — при дефолте
      конфига беседа не кандидат, при оверрайде из фейкового стора кандидат
      (и наоборот)
- [x] 6.6 Тест: порог перечитывается на каждом проходе — фейковый стор
      возвращает разные значения на первом и втором вызове, второй проход
      видит новое
- [x] 6.7 DoD: `npm test` — в сыром выводе есть `tests/unit/reaper.test.ts`
      и `tests/unit/scheduler.test.ts`, среди кейсов — оба новых теста
      (оверрайд меняет кандидатов; порог перечитывается на каждом проходе);
      все зелёные. `npm run typecheck` — `No errors found`.

## 7. Оркестратор: лимит контекста из настроек

> files: src/orchestrator.ts, tests/unit/orchestrator.test.ts
> depends_on: [1, 2, 5]
> tier: standard
> exports: - `new Orchestrator(settings: Settings, memory: MemoryStore, llm:
>   LLMProvider, vaultGit: VaultSync, settingsStore: SettingsReader &
>   SettingsMutator)` — src/orchestrator.ts → секция 8. Меняет существующий
>   конструктор (5-й параметр); потребители вне этой секции: `src/main.ts`
>   (секция 8, есть встречный `imports`). `tests/unit/orchestrator.test.ts` —
>   в манифесте этой секции.
> imports: - от 2: `interface SettingsReader { getEffective(key: TunableKey):
>   number }` — лимит контекста turn'а
>   - от 2: `interface SettingsMutator { apply(alias: string, raw: string):
>   string; describe(): string }` — оркестратор сам его не зовёт, но обязан
>   передать в `buildTools`; поэтому тип параметра — пересечение двух ролей
>   - от 5: `buildTools(writer: VaultWriter, settingsStore: SettingsMutator,
>   endConversationSetup?: { guard: WrapGuardDeps; setWrapFlag: () => void }):
>   Tool[]` — вызов в `handleTurn` под новый порядок параметров
> brief: Две правки в `handleTurn`. (1) Заменить
>   `this.settings.llm.maxContextMessages` на
>   `this.settingsStore.getEffective("max_context_messages")` — чтение на
>   каждом turn'е, чтобы `/set context 25` действовал со следующего
>   сообщения без рестарта. (2) Передать `settingsStore` вторым аргументом в
>   `buildTools` (новый порядок из секции 5).
>   Тип 5-го параметра конструктора — `SettingsReader & SettingsMutator`:
>   читает сам, мутатор пробрасывает инструментам. Отдельного имени под это
>   пересечение не заводить.
>   Правило зависимостей соблюдено: импорт из `src/settings-store.ts` — только
>   типовой (`import type`), рантайм-ребра к `better-sqlite3` не возникает;
>   ровно так центр уже импортирует `ConversationMessage` из
>   `src/memory/store.ts` (design §2).
>   `makeOrchestrator`-фабрику в тестах дополнить фейковым стором.

- [x] 7.1 Добавить 5-й параметр конструктора `Orchestrator`
      (`SettingsReader & SettingsMutator`), импортировать типы через
      `import type`
- [x] 7.2 Читать лимит контекста через
      `getEffective("max_context_messages")` в `handleTurn`
- [x] 7.3 Передать `settingsStore` вторым аргументом в `buildTools`
- [x] 7.4 Дополнить фабрику оркестратора в
      `tests/unit/orchestrator.test.ts` фейковым стором
- [x] 7.5 Тест: оверрайд лимита меняет число сообщений, запрошенных из
      памяти на turn'е (фейковый стор отдаёт 25 — `getRecentMessages` зван
      с 25, при дефолте конфига 15 — с 15)
- [x] 7.6 DoD: `npm test` — в сыром выводе есть
      `tests/unit/orchestrator.test.ts` и имя нового кейса про лимит из
      настроек; все зелёные. `npm run typecheck` — `No errors found`.
      `rtk proxy git diff src/orchestrator.ts` — в импортах из
      `settings-store.js` стоит `import type`, а не значение.

## 8. Composition root: сборка графа и подсказки команд

> files: src/main.ts
> depends_on: [1, 2, 4, 6, 7]
> tier: complex
> exports: действие «регистрация подсказок команд (`setMyCommands`)»:
>   владелец — 8, src/main.ts (единственная точка вызова)
> imports: - от 2: `new SettingsStore(db: Database, defaults: Record<TunableKey,
>   number>)` — сборка стора; `db` даёт существующий `openDb(paths.dbPath)`,
>   `defaults` — существующие `settings.llm.maxContextMessages` и
>   `settings.session.idleSeconds`, оба уже есть в этом файле
>   - от 4: `makeCommands(settings, memory, llm, vaultGit, settingsStore)` —
>   пятый аргумент
>   - от 6: `ReaperDeps` с полем `settingsStore` — передаётся в
>   `initializeScheduler({ settings, memory, llm, vaultGit, settingsStore })`
>   - от 7: `new Orchestrator(settings, memory, llm, vaultGit, settingsStore)`
>   — пятый аргумент
> brief: Интеграционная секция: единственный файл, куда сходятся все новые
>   рёбра графа. Идёт после всех секций-поставщиков.
>   **Инварианты, которые обязана удержать секция.**
>   (1) `SettingsStore` создаётся СТРОГО после `runMigrations(db,
>   MIGRATIONS_DIR)` — до миграции таблицы `settings` не существует, и первое
>   же чтение упадёт. И до сборки роутеров, оркестратора и планировщика — все
>   трое его получают.
>   (2) Один и тот же экземпляр стора уходит во все четыре места
>   (`makeCommands`, `Orchestrator`, `initializeScheduler`) — второй экземпляр
>   не создавать: он не даст расхождения по данным (стор без кэша), но даст
>   расхождение по дефолтам, если их однажды соберут по-разному.
>   (3) Регистрация подсказок команд выполняется РОВНО ОДИН раз и только
>   здесь. `await bot.api.setMyCommands([...])` сразу после `new
>   Bot(settings.telegramToken)` — `bot.api.*` не требует `bot.init()`.
>   Список: `start` — «Поздороваться и начать беседу», `end` — «Свернуть
>   беседу в выжимку», `set` — «Настройки: память и тайм-аут сворачивания»,
>   `help` — «Список команд».
>   (4) Сбой `setMyCommands` НЕ роняет старт: вызов обёрнут в `try/catch`,
>   в `catch` — `log.warn` с ошибкой, выполнение продолжается. Подсказки
>   косметика; уронив на них старт, получим цикл перезапусков контейнера из-за
>   сетевого блипа. В питоне это чинили отдельным фиксом поверх — здесь сразу.
>   Порядок остального кода в `main.ts` не трогать: стартовый проход реапера
>   делает `initializeScheduler` (design этапа 3 §8), второго вызова реапера
>   здесь быть не должно.

- [x] 8.1 Создать `SettingsStore` после `runMigrations`, с дефолтами из
      `settings.llm.maxContextMessages` и `settings.session.idleSeconds`
- [x] 8.2 Передать стор в `makeCommands` пятым аргументом
- [x] 8.3 Передать стор в `new Orchestrator` пятым аргументом
- [x] 8.4 Передать стор в `initializeScheduler` полем `settingsStore`
- [x] 8.5 Зарегистрировать подсказки команд через `bot.api.setMyCommands`
      сразу после создания `Bot`, в `try/catch` с `log.warn` в catch
- [x] 8.6 DoD: `npm run typecheck` — `No errors found` (граф собран, все
      сигнатуры сошлись; это основная проверка секции). `npm test` — в сыром
      выводе `Test Files ... passed`, регрессий нет. `npm run build` —
      завершается, `dist/main.js` существует и новее, чем до сборки.
      `rtk proxy git diff src/main.ts` — `SettingsStore` создаётся ниже
      строки с `runMigrations`, вызов `setMyCommands` обёрнут в `try/catch`,
      второго вызова `runIdleReaper` в файле нет.
      Наблюдаемый результат самой регистрации подсказок внутри прогона
      **недостижим** — нужен живой токен и клиент Telegram. Владелец
      проверяет вручную: в чате с ботом набрать `/` и увидеть меню из
      четырёх команд с описаниями (см. секцию 9).

## 9. Верификация паритета и фиксация милстоуна

> files: docs/migration.md
> depends_on: [1, 2, 3, 4, 5, 6, 7, 8]
> tier: standard
> exports: нет
> imports: нет
> brief: Приёмка change'а целиком: этим он закрывает последний кусок паритета
>   с `../pinky_py@c496e86`, после которого TS-порт становится
>   развёртываемым (docs/migration.md, «Милстоун деплоя — один»).
>   Секция ничего не реализует — прогоняет полные гейты, сверяет наблюдаемое
>   поведение с питоном по списку и дописывает в `docs/migration.md` факт
>   достижения паритета со ссылкой на этот change.
>   Сверка с референсом — по фактическому поведению, файлы питона читать
>   здесь: `bot/settings_store.py`, `bot/handlers/commands.py` (`_HELP_TEXT`,
>   `cmd_set`, `unknown_command`), `bot/main.py` (`set_my_commands`),
>   `bot/tools/definitions.py` (`_UPDATE_SETTING_SCHEMA`). Расхождение
>   текстов — дефект паритета, кроме сознательно принятых: косметика
>   диапазона `context` («1 сообщений–100 сообщений») воспроизводится как
>   есть (design §10).
>   Что в паритет НЕ входит и проверять не надо: бэкфилл `last_message_at`
>   для бесед до миграции 002 (разовый скрипт переноса, в main не живёт),
>   этап 4, принятые хвосты этапа 3 (файл-«сирота» в `conversations/` при
>   падении `markLog`; ответ `/end` «Пока нечего сворачивать» при упавшей
>   записи; high-уязвимость js-yaml в `npm audit`).

- [x] 9.1 Прогнать полные гейты на собранном дереве: `npm run typecheck`,
      `npm run lint`, `npm test`, `npm run build`
- [x] 9.2 Сверить тексты и диапазоны с питоном по списку из брифа; расхождения
      (кроме принятых) — завести как дефект и починить в секции-владельце
- [x] 9.3 Дописать в `docs/migration.md` факт достижения паритета: change
      `command-ux-and-tunables` закрывает PR #13 питона, TS-порт готов к
      переключению по процедуре из того же документа
- [x] 9.4 DoD: в сыром выводе `npm test` — не менее 228 тестов (baseline до
      change'а) плюс новые сюиты, и явно присутствуют
      `tests/integration/settings-store.test.ts`,
      `tests/unit/commands.test.ts`, `tests/integration/tools.test.ts`,
      `tests/unit/reaper.test.ts`, `tests/unit/orchestrator.test.ts`,
      `tests/unit/config.test.ts`; `Test Files ... passed` без failed.
      `npm run typecheck` — `No errors found`. `npm run lint` — biome
      завершается без диагностик (сырой вывод в отчёт).
      `rtk proxy git diff --stat main...HEAD` — в списке ровно те файлы,
      что перечислены в манифестах секций 1–9, и ни одного лишнего.
      **Недостижимо внутри прогона** (нужен живой инстанс с токеном):
      владелец на стенде проверяет — набранный `/` показывает меню из
      четырёх команд; `/help` отвечает списком; `/set` без аргументов
      показывает текущие значения; `/set context 25` подтверждает и
      следующий ответ бота собирается по новому лимиту; `/set idle 1h`
      подтверждает и ближайший проход реапера сворачивает беседу, молчащую
      час; перезапуск контейнера сохраняет обе настройки.
