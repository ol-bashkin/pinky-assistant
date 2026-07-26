# tools Specification

## Purpose

Инструменты записи, которые бот объявляет Claude: набор и русские описания,
zod-схемы как единый источник правды для типов и JSON Schema, привязка
хендлеров к `VaultWriter` текущего turn'а и тексты результатов для модели.

## Requirements

### Requirement: Набор инструментов этапа 2
Бот SHALL объявлять Claude четыре инструмента: три инструмента записи —
`create_note`, `daily_append`, `save_media` — и `end_conversation` (сигнал
«владелец явно закрыл тему»). Описания инструментов и параметров — на русском
(модель видит их в каждом запросе, язык совпадает с языком диалога), по
питон-референсу (`bot/tools/definitions.py`): create_note — «Создать заметку
в vault владельца…», daily_append — «Дописать запись в дневник за сегодня…»,
save_media — «Сохранить тайтл в медиа-журнал…». `end_conversation` в
референсе отсутствует — это триггер «явная смена темы» из docs/spec.md;
его описание SHALL объяснять модели, что инструмент вызывается, когда
владелец завершил тему и перешёл к другой, и не вызывается на паузу в
разговоре или смену подтемы. (`update_setting` — follow-up после этапа 3.)

#### Scenario: Список инструментов в запросе
- **WHEN** оркестратор вызывает LLM
- **THEN** в запрос передаются четыре инструмента с русскими описаниями

#### Scenario: Выжимка идёт без инструментов
- **WHEN** выполняется запрос выжимки беседы
- **THEN** инструменты в запрос не передаются

### Requirement: Схемы инструментов — zod как источник правды
Схемы входа инструментов SHALL описываться в zod и конвертироваться в
JSON Schema для API — один источник правды для типов TypeScript и протокола.
Схемы SHALL повторять референс: `create_note` — `title` (string), `content`
(string, markdown с `[[wikilinks]]`), `type` (enum `general` / `people` /
`project` / `topic`, с расшифровкой в описании), `tags` (array строк,
опционально; required: title, content, type); `daily_append` — `content`
(string, required); `save_media` — `title` (string), `kind` (enum `anime` /
`series` / `book` / `manga` / `film`), `status` (enum `want` / `watching` /
`done` / `dropped`, по умолчанию want), `source_url` (string), `notes`
(string) (required: title, kind).

#### Scenario: JSON Schema для API
- **WHEN** инструменты сериализуются для Claude API
- **THEN** `input_schema` каждого — объект с properties, enum и required,
  эквивалентными референсным схемам

#### Scenario: Типы выводятся из схем
- **WHEN** хендлер инструмента получает вход
- **THEN** его тип выведен из zod-схемы (не дублируется вручную)

### Requirement: Привязка инструментов к VaultWriter turn'а
`buildTools(writer, …)` SHALL связывать хендлеры инструментов записи со
свежим `VaultWriter` текущего turn'а: `create_note` → `writer.createNote`,
`daily_append` → `writer.dailyAppend`, `save_media` → `writer.saveMedia`
(status по умолчанию `want`). Ошибки writer'а (неизвестный type/kind/status)
SHALL пробрасываться из хендлера — их превращает в `tool_result` c
`is_error` tool-цикл адаптера (см. llm). Хендлер `end_conversation` SHALL
NOT писать в vault и SHALL NOT сворачивать беседу немедленно: он проверяет
гарды и, при успехе, поднимает флаг отложенного сворачивания у turn'а —
проход выполняется после доставки ответа владельцу.

#### Scenario: Вызов инструмента пишет файл
- **WHEN** модель вызывает `create_note`
- **THEN** файл создан через VaultWriter текущего turn'а, запись учтена в
  его commit message и actions summary

#### Scenario: Сигнал конца беседы откладывается
- **WHEN** модель вызывает `end_conversation`
- **THEN** во время turn'а ничего не сворачивается и не пишется; сворачивание
  выполняется после отправки ответа

#### Scenario: Сигнал не считается записью в vault
- **WHEN** за turn вызван только `end_conversation`
- **THEN** `writer.dirty` — false, маркер `[записано: …]` к ответу не
  дописывается

### Requirement: Тексты результатов для модели
Результат успешного вызова SHALL быть человекочитаемой строкой с путём
относительно vault: `Заметка создана: <путь>` / `Записано в дневник: <путь>` /
`Тайтл сохранён: <путь>`. Результат `end_conversation` SHALL сообщать модели
исход проверки гардов: принятый сигнал — что беседа будет свёрнута после
ответа; отклонённый — почему (беседа слишком короткая либо предыдущее
сворачивание было слишком недавно), чтобы модель не повторяла попытку вслепую.

#### Scenario: Результат create_note
- **WHEN** `create_note` создал `notes/svoboda-voli.md`
- **THEN** модель получает tool_result `Заметка создана: notes/svoboda-voli.md`

#### Scenario: Сигнал принят
- **WHEN** `end_conversation` вызван и гарды пропустили
- **THEN** модель получает подтверждение, что беседа будет свёрнута после
  ответа

#### Scenario: Сигнал отклонён антидребезгом
- **WHEN** `end_conversation` вызван раньше, чем прошёл
  `session.min_wrap_interval_minutes` с прошлого сворачивания
- **THEN** модель получает отказ с причиной, флаг сворачивания не поднят
