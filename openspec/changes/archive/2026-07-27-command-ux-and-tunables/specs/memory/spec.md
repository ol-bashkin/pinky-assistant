## MODIFIED Requirements

### Requirement: Миграции схемы на старте
При старте, до приёма сообщений, бот SHALL прогонять SQL-миграции:
таблица `schema_version` хранит применённые версии; файлы
`migrations/NNN_*.sql` применяются по возрастанию номера, и только те,
чей номер больше текущей версии. `001_init.sql` SHALL создавать
`conversations` (id, started_at, ended_at) и `messages` (id,
conversation_id FK, role с CHECK `user`/`assistant`, content, created_at).
`002_conversations_wrap.sql` SHALL добавлять в `conversations` только
опциональные колонки: `last_message_at`, `wrapped_at`, `summary_path`,
`log_path`, `summary_status` (все nullable) и `summary_attempts`
(`INTEGER NOT NULL DEFAULT 0`) — существующие строки остаются валидными.
`003_settings.sql` SHALL создавать таблицу `settings` (`key` TEXT PRIMARY
KEY, `value` TEXT NOT NULL) для рантайм-оверрайдов операционных настроек;
таблица создаётся пустой — отсутствие строки означает «действует дефолт
`config.yaml`». Соединение SHALL включать `foreign_keys = ON` и
`busy_timeout = 5000`.

#### Scenario: Первый запуск на пустой базе
- **WHEN** бот стартует с несуществующим файлом базы
- **THEN** созданы `schema_version`, `conversations`, `messages`, `settings`;
  применены все три миграции, версия схемы = 3

#### Scenario: Повторный запуск
- **WHEN** бот стартует на базе с актуальной версией схемы
- **THEN** миграции не применяются повторно, старт продолжается

#### Scenario: База со схемой этапа 2
- **WHEN** бот стартует на базе версии 1 с существующими беседами
- **THEN** применяются `002` и `003`, старые строки читаются как прежде,
  новые колонки в них пусты (`summary_attempts` = 0), `settings` пуста

#### Scenario: База со схемой этапа 3
- **WHEN** бот стартует на базе версии 2 с существующими беседами
- **THEN** применяется только `003`, беседы и их выжимки не затронуты,
  все настройки продолжают браться из `config.yaml`
