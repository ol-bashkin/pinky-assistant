## ADDED Requirements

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

## MODIFIED Requirements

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
