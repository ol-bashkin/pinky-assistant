# memory — Delta Spec (stage-1-skeleton)

## ADDED Requirements

### Requirement: Миграции схемы на старте
При старте, до приёма сообщений, бот SHALL прогонять SQL-миграции:
таблица `schema_version` хранит применённые версии; файлы
`migrations/NNN_*.sql` применяются по возрастанию номера, и только те,
чей номер больше текущей версии. `001_init.sql` SHALL создавать
`conversations` (id, started_at, ended_at) и `messages` (id,
conversation_id FK, role с CHECK `user`/`assistant`, content, created_at).
Соединение SHALL включать `foreign_keys = ON` и `busy_timeout = 5000`.

#### Scenario: Первый запуск на пустой базе
- **WHEN** бот стартует с несуществующим файлом базы
- **THEN** созданы `schema_version`, `conversations`, `messages`;
  версия схемы = 1

#### Scenario: Повторный запуск
- **WHEN** бот стартует на базе с актуальной версией схемы
- **THEN** миграции не применяются повторно, старт продолжается

### Requirement: Жизненный цикл беседы
Активная беседа — запись `conversations` с `ended_at IS NULL`.
`ensureActiveConversation` SHALL вернуть существующую активную или создать
новую. `newConversation` SHALL закрыть все активные (`ended_at = now`) и
создать новую.

#### Scenario: Первое сообщение без активной беседы
- **WHEN** приходит сообщение, а активной беседы нет
- **THEN** создаётся новая беседа и сообщение попадает в неё

#### Scenario: Явное начало новой беседы
- **WHEN** вызывается `newConversation` при существующей активной беседе
- **THEN** у прежней проставлен `ended_at`, активной становится новая

### Requirement: Персист сообщений беседы
Каждая реплика (`user` и `assistant`) SHALL сохраняться в `messages` с
привязкой к беседе в момент обработки — рабочая память живёт в SQLite,
а не в RAM.

#### Scenario: Буфер переживает рестарт
- **WHEN** процесс перезапускается после нескольких сообщений
- **THEN** активная беседа и её сообщения читаются из базы; следующий ответ
  строится на том же контексте

### Requirement: Контекст слоя 1
`getContext(conversationId, limit)` SHALL возвращать последние `limit`
сообщений беседы в хронологическом порядке (для передачи в LLM as-is).

#### Scenario: Беседа длиннее лимита
- **WHEN** в беседе 20 сообщений, а `limit` = 15
- **THEN** возвращаются 15 последних в порядке от старых к новым
