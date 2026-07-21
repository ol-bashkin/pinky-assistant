# tools Specification

## Purpose

Инструменты записи, которые бот объявляет Claude: набор и русские описания,
zod-схемы как единый источник правды для типов и JSON Schema, привязка
хендлеров к `VaultWriter` текущего turn'а и тексты результатов для модели.

## Requirements

### Requirement: Набор инструментов этапа 2
Бот SHALL объявлять Claude ровно три инструмента записи: `create_note`,
`daily_append`, `save_media`. Описания инструментов и параметров — на русском
(модель видит их в каждом запросе, язык совпадает с языком диалога), по
питон-референсу (`bot/tools/definitions.py`): create_note — «Создать заметку
в vault владельца…», daily_append — «Дописать запись в дневник за сегодня…»,
save_media — «Сохранить тайтл в медиа-журнал…». (`update_setting` — этап 3.)

#### Scenario: Список инструментов в запросе
- **WHEN** оркестратор вызывает LLM
- **THEN** в запрос передаются три инструмента с русскими описаниями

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
`buildTools(writer)` SHALL связывать хендлеры инструментов со свежим
`VaultWriter` текущего turn'а: `create_note` → `writer.createNote`,
`daily_append` → `writer.dailyAppend`, `save_media` → `writer.saveMedia`
(status по умолчанию `want`). Ошибки writer'а (неизвестный type/kind/status)
SHALL пробрасываться из хендлера — их превращает в `tool_result` c
`is_error` tool-цикл адаптера (см. llm).

#### Scenario: Вызов инструмента пишет файл
- **WHEN** модель вызывает `create_note`
- **THEN** файл создан через VaultWriter текущего turn'а, запись учтена в
  его commit message и actions summary

### Requirement: Тексты результатов для модели
Результат успешного вызова SHALL быть человекочитаемой строкой с путём
относительно vault: `Заметка создана: <путь>` / `Записано в дневник: <путь>` /
`Тайтл сохранён: <путь>`.

#### Scenario: Результат create_note
- **WHEN** `create_note` создал `notes/svoboda-voli.md`
- **THEN** модель получает tool_result `Заметка создана: notes/svoboda-voli.md`
