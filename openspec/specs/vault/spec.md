# vault Specification

## Purpose

Слой записи в Obsidian-vault владельца: инициализация скелета vault,
создание заметок, дневниковых записей и медиа-карточек через `VaultWriter`,
учёт записей turn'а, git-персистентность (коммит на turn, синк с remote,
фоновый pull правок из Obsidian) и graceful-деградация без remote.

## Requirements

### Requirement: Инициализация скелета vault на старте
При старте, до приёма сообщений, бот SHALL идемпотентно достраивать скелет
vault: создавать каталог vault и папки `daily/`, `conversations/`, `people/`,
`projects/`, `topics/`, `media/`, `notes/`; создавать `_profile.md`
(frontmatter `created: <дата в таймзоне бота>`, `type: profile`; секции
«# Профиль», «## Кто я», «## Интересы», «## Текущие темы») и `tasks.md`
(`# Задачи`) — только если файлов ещё нет. Существующие файлы и папки
SHALL NOT перезаписываться.

#### Scenario: Первый запуск на пустом vault
- **WHEN** бот стартует с пустым каталогом vault
- **THEN** созданы 7 папок скелета, `_profile.md` с шаблоном профиля и
  `tasks.md` с заголовком

#### Scenario: Повторный запуск не трогает данные
- **WHEN** бот стартует на vault с заполненным `_profile.md`
- **THEN** `_profile.md` не изменён, недостающие папки досозданы

### Requirement: Слаги имён файлов
Имена создаваемых файлов SHALL строиться слагификацией заголовка:
транслитерация кириллицы («Атака титанов» → `ataka-titanov`), kebab-case
(пунктуация коллапсируется: «Re:Zero» → `re-zero`), длина ≤ 80 символов с
резкой по границе слова. Пустой результат слагификации SHALL заменяться на
`note`. Коллизия имени SHALL разрешаться суффиксами: `slug.md`, `slug-2.md`,
`slug-3.md`, … — существующие файлы никогда не перезаписываются.

#### Scenario: Кириллический заголовок
- **WHEN** создаётся заметка «Атака титанов»
- **THEN** имя файла — `ataka-titanov.md`

#### Scenario: Коллизия имён
- **WHEN** дважды создаётся заметка с заголовком «Тест»
- **THEN** появляются `test.md` и `test-2.md`, первый файл не перезаписан

#### Scenario: Заголовок без слагифицируемых символов
- **WHEN** заголовок состоит только из спецсимволов (например «…!!!»)
- **THEN** имя файла — `note.md` (при коллизии — `note-2.md`)

### Requirement: Создание заметки (create_note)
`VaultWriter.createNote(title, content, type, tags?)` SHALL записывать
markdown-файл в папку по типу (`general` → `notes/`, `people` → `people/`,
`project` → `projects/`, `topic` → `topics/`) с YAML-frontmatter в порядке:
`title`, `created` (дата `YYYY-MM-DD` в таймзоне бота), `type`,
`tags` (переданные или `[]`); тело — переданный content (wikilinks модели
сохраняются как есть). Неизвестный type SHALL приводить к ошибке
«Неизвестный type: …» с перечнем допустимых. Возврат — путь файла
относительно vault.

#### Scenario: Заметка-мысль
- **WHEN** вызывается createNote(«Свобода воли», текст с `[[wikilink]]`,
  `general`, `["philosophy"]`)
- **THEN** создан `notes/svoboda-voli.md` с frontmatter
  (`title`, `created`, `type: general`, `tags: [philosophy]`) и телом,
  содержащим `[[wikilink]]` дословно

#### Scenario: Маппинг типов в папки
- **WHEN** создаются заметки с типами `people`, `project`, `topic`
- **THEN** файлы ложатся в `people/`, `projects/`, `topics/` соответственно

#### Scenario: Неизвестный тип
- **WHEN** вызывается createNote с type `diary`
- **THEN** бросается ошибка с текстом «Неизвестный type: …», файл не создан

### Requirement: Запись в дневник (daily_append)
`VaultWriter.dailyAppend(content)` SHALL дописывать в `daily/YYYY-MM-DD.md`
(дата — в таймзоне бота) строго в режиме append: при отсутствии файла сначала
пишется заголовок `# YYYY-MM-DD`, затем запись `\n**HH:MM** — <content без
крайних пробелов>\n` (время в таймзоне бота). Существующее содержимое SHALL NOT
перечитываться или перезаписываться (безопасно при одновременной правке из
Obsidian). Возврат — путь файла относительно vault.

#### Scenario: Первая запись дня
- **WHEN** вызывается dailyAppend(«первая мысль») при отсутствии файла дня
- **THEN** создан `daily/YYYY-MM-DD.md` с заголовком `# YYYY-MM-DD` и
  строкой `**HH:MM** — первая мысль`

#### Scenario: Вторая запись дописывается
- **WHEN** вызывается dailyAppend(«вторая мысль») при существующем файле дня
- **THEN** прежние записи не тронуты, новая строка `**HH:MM** — вторая мысль`
  добавлена в конец

### Requirement: Медиа-карточка (save_media)
`VaultWriter.saveMedia(title, kind, status = "want", sourceUrl?, notes?)`
SHALL записывать файл в `media/` с YAML-frontmatter в порядке: `type: media`,
`kind`, `status`, `title`, `rating: null`, `added` (дата в таймзоне бота),
`source` (URL или `null`), `anilist_id: null`, `tags: [<kind>]`; тело —
notes или пусто. Допустимые kind: `anime`, `series`, `book`, `manga`,
`film`; статусы: `want`, `watching`, `done`, `dropped`. Неизвестный kind
или status SHALL приводить к ошибке «Неизвестный kind/status: …» с перечнем
допустимых. Возврат — путь файла относительно vault.

#### Scenario: Захват тайтла
- **WHEN** вызывается saveMedia(«Attack on Titan», `anime`,
  sourceUrl `https://t.me/x`)
- **THEN** создан `media/attack-on-titan.md` с frontmatter
  (`type: media`, `kind: anime`, `status: want`, `rating: null`,
  `source: https://t.me/x`, `anilist_id: null`, `tags: [anime]`)

#### Scenario: Неизвестный kind
- **WHEN** вызывается saveMedia с kind `podcast`
- **THEN** бросается ошибка «Неизвестный kind: …», файл не создан

### Requirement: Дословный лог беседы (saveConversationLog)
`VaultWriter.saveConversationLog(transcript, startedAt)` SHALL записывать
файл `conversations/<YYYY-MM-DD-HHMM>-log.md`, где штамп — дата и время
**начала** беседы в таймзоне бота. Файл SHALL NOT содержать frontmatter:
тело — переданный транскрипт, гарантированно завершающийся переводом
строки. Каталог `conversations/` SHALL создаваться при отсутствии.
Коллизия имени SHALL разрешаться существующим механизмом суффиксов
(`-log-2.md`, …). Возврат — путь файла относительно vault.

#### Scenario: Лог беседы
- **WHEN** вызывается saveConversationLog(транскрипт, 2026-07-25 14:32)
- **THEN** создан `conversations/2026-07-25-1432-log.md` без frontmatter,
  содержимое равно транскрипту с переводом строки в конце

#### Scenario: Две беседы в одну минуту
- **WHEN** второй лог пишется с тем же штампом
- **THEN** создан `conversations/2026-07-25-1432-log-2.md`, первый файл
  не перезаписан

### Requirement: Выжимка беседы (saveConversationSummary)
`VaultWriter.saveConversationSummary(summary, logRelPath, startedAt)` SHALL
записывать файл `conversations/<YYYY-MM-DD-HHMM>-summary.md` с
YAML-frontmatter в порядке: `created` (дата начала беседы `YYYY-MM-DD` в
таймзоне бота), `type: conversation`. Тело — текст выжимки, затем пустая
строка и строка `Дословный лог: [[conversations/<имя лога без .md>]]`.
Заголовка и тегов у выжимки нет — модель их не возвращает. Возврат — путь
файла относительно vault.

#### Scenario: Выжимка со ссылкой на лог
- **WHEN** вызывается saveConversationSummary(текст,
  `conversations/2026-07-25-1432-log.md`, 2026-07-25 14:32)
- **THEN** создан `conversations/2026-07-25-1432-summary.md` с frontmatter
  (`created: 2026-07-25`, `type: conversation`), телом-выжимкой и последней
  строкой `Дословный лог: [[conversations/2026-07-25-1432-log]]`

#### Scenario: Штамп по началу беседы, а не по моменту записи
- **WHEN** беседа началась в 14:32, а свёрнута в 19:10
- **THEN** имена файлов и `created` — от 14:32

#### Scenario: Выжимка дописана позже лога
- **WHEN** выжимка записывается вторым проходом рядом с существующим логом
- **THEN** файл лога не тронут, ссылка указывает на него

### Requirement: Учёт записей turn'а
`VaultWriter` SHALL создаваться заново на каждый turn и копить след своих
записей: `dirty` — были ли записи; `commitMessage()` — одна запись →
`add note: <title>` / `daily: <YYYY-MM-DD>` / `media: <title>` /
`conversation: <YYYY-MM-DD-HHMM>`, несколько →
`bot: <часть>; <часть>` (повторяющиеся части дедуплицируются);
`actionsSummary()` — человекочитаемый след «заметка «<title>»» /
«запись в дневник» / «тайтл «<title>»» / «выжимка беседы» через `; `
(тоже с дедупликацией). Лог и выжимка одной беседы SHALL давать одну и ту
же часть `conversation: <штамп>` — записанные вместе, они коммитятся одним
сообщением.

#### Scenario: Одна запись за turn
- **WHEN** за turn создана одна заметка «Тест»
- **THEN** `commitMessage()` — `add note: Тест`,
  `actionsSummary()` — `заметка «Тест»`

#### Scenario: Несколько записей за turn
- **WHEN** за turn создана заметка «Тест» и запись в дневник
- **THEN** `commitMessage()` — `bot: add note: Тест; daily: <дата>`

#### Scenario: Дневник дважды за turn
- **WHEN** за turn дважды вызван dailyAppend
- **THEN** в `commitMessage()` часть `daily: <дата>` встречается один раз,
  в `actionsSummary()` «запись в дневник» — один раз

#### Scenario: Лог и выжимка одной беседы
- **WHEN** записаны лог и выжимка беседы со штампом `2026-07-25-1432`
- **THEN** `commitMessage()` — `conversation: 2026-07-25-1432`
  (одна часть, не две)

#### Scenario: Turn без записей
- **WHEN** за turn инструменты не вызывались
- **THEN** `dirty` — false, коммит не делается

### Requirement: Git-репозиторий vault гарантируется на старте
При старте, после init скелета, бот SHALL убедиться, что vault — git-репозиторий:
если `.git` отсутствует — `git init`, `git add -A` и первый коммит
`vault: initial skeleton`. Git-операции SHALL выполняться с
`user.name=<bot_name>` и `user.email=bot@pinky.local` (через `-c`, не трогая
глобальный конфиг).

#### Scenario: Vault без git
- **WHEN** бот стартует на vault без `.git`
- **THEN** репозиторий инициализирован, скелет закоммичен с сообщением
  `vault: initial skeleton`

#### Scenario: Vault уже репозиторий
- **WHEN** бот стартует на vault с существующей историей git
- **THEN** история не тронута, повторный init не выполняется

### Requirement: Один коммит на turn с синком в remote
`commitTurn(message)` SHALL выполнять: `git add -A` → `git commit -m <message>`
(нечего коммитить — не ошибка, лог info) → синк с remote: определить текущую
ветку, `git pull --rebase origin <branch>` (пропускается, если ветки на
remote ещё нет — её создаст push), затем `git push -u origin <branch>`.
Конфликт rebase SHALL приводить к `git rebase --abort` и отложенному push
(до следующей записи), с ошибкой в логе. Ошибки pull/push SHALL логироваться
и SHALL NOT ронять бота или отменять локальный коммит.

#### Scenario: Обычный синк
- **WHEN** commitTurn выполняется при доступном remote
- **THEN** локальный коммит создан, remote-изменения вребейзены, push прошёл

#### Scenario: Remote ушёл вперёд
- **WHEN** на remote есть коммиты, которых нет локально
- **THEN** pull --rebase приносит их, затем push проходит

#### Scenario: Конфликт rebase
- **WHEN** pull --rebase завершается конфликтом
- **THEN** rebase прерван (--abort), локальный коммит сохранён, ошибка в
  логе, push отложен; бот продолжает работать

#### Scenario: Падение push не мешает работе
- **WHEN** push завершается ошибкой (например, remote недоступен)
- **THEN** ошибка в логе, исключение не распространяется, коммит остаётся
  локально

### Requirement: Graceful работа без remote
При отсутствии remote `origin` синк (pull и push) SHALL молча пропускаться;
факт SHALL логироваться один раз за время жизни процесса (info). Локальные
коммиты SHALL создаваться как обычно.

#### Scenario: Vault без origin
- **WHEN** commitTurn выполняется в репозитории без remote
- **THEN** коммит создан локально, pull/push не выполняются, в логе
  однократное info-сообщение

### Requirement: Фоновый pull правок из Obsidian
Бот SHALL периодически (интервал `vault.pull_interval_seconds`) выполнять
`git pull --rebase` vault — подтягивать правки, запушенные владельцем из
Obsidian. Без remote — тишина. Ошибки фонового pull SHALL логироваться и
SHALL NOT останавливать периодику.

#### Scenario: Правка из Obsidian доезжает до бота
- **WHEN** владелец запушил правку заметки в remote, прошёл интервал pull
- **THEN** правка появляется в локальном vault бота

#### Scenario: Ошибка фонового pull
- **WHEN** очередной pull падает (сеть, конфликт)
- **THEN** ошибка в логе, следующий цикл выполняется по расписанию

### Requirement: Сериализация git-операций
Все git-операции vault (turn-пайплайн и фоновый pull) SHALL выполняться под
общим async-локом — конкурентные `git`-процессы в одном репозитории не
запускаются.

#### Scenario: Pull во время коммита
- **WHEN** фоновый pull срабатывает во время commitTurn
- **THEN** операции выполняются последовательно, не переплетаясь

### Requirement: SSH-ключ деплоя для remote
Если существует `/ssh/deploy_key`, git-команды SHALL выполняться с
`GIT_SSH_COMMAND`, использующим этот ключ (`IdentitiesOnly=yes`) и
`known_hosts` из того же каталога. Без ключа — системное SSH-окружение
по умолчанию.

#### Scenario: Деплой-ключ смонтирован
- **WHEN** контейнер запущен с ключом в `/ssh/deploy_key`
- **THEN** push в Gitea аутентифицируется этим ключом без обращения к
  другим идентичностям
