## MODIFIED Requirements

### Requirement: Конфигурация с fail-fast валидацией
Конфигурация SHALL собираться из трёх источников: `.env`
(`TELEGRAM_TOKEN` и `ANTHROPIC_API_KEY` — обязательные; `WEBHOOK_HOST`,
`WEBHOOK_SECRET` — опциональные), `config.yaml` (обязательный числовой
`owner_id`; дефолты: `bot_name` = "Pinky", `vault_path` = `/vault`,
`timezone` = "UTC" (IANA-идентификатор), `llm.model` = `claude-sonnet-4-6`,
`llm.max_context_messages` = 15, `llm.max_tokens` = 4096,
`vault.pull_interval_seconds` = 300, `session.idle_seconds` = 14400,
`session.check_interval_minutes` = 15, `session.min_messages_for_summary` = 4,
`session.min_wrap_interval_minutes` = 15, `session.summary_max_attempts` = 5)
и `personality.md` (отсутствует → пустая личность). Числовые ключи секции
`session` SHALL быть положительными целыми; `session.check_interval_minutes`
дополнительно SHALL быть не больше 60 — период задаётся cron-паттерном
`*/N * * * *`, который определён только для шага в пределах максимума части
(см. scheduler: «Периодическая задача на croner»); ошибка SHALL называть
поле, файл и границу. Пустой ключ секции (`session:` без содержимого) SHALL
трактоваться как её отсутствие — так же, как у `llm` и `vault`. Валидация
SHALL выполняться до подключения к Telegram, с внятной ошибкой, называющей
поле и файл; невалидный IANA-идентификатор `timezone` SHALL приводить к
ошибке на старте. Чтение YAML и personality SHALL терпеть BOM (файлы,
отредактированные на Windows).

Дефолты `llm.max_context_messages` и `session.idle_seconds` SHALL
использоваться как основа для рантайм-оверрайдов (см. settings): значение из
`config.yaml` действует, пока в БД нет оверрайда, и `config.yaml` SHALL NOT
переписываться при изменении настройки на лету.

#### Scenario: Нет owner_id
- **WHEN** в `config.yaml` отсутствует `owner_id`
- **THEN** старт падает сразу с ошибкой, называющей `owner_id` и файл
  (с подсказкой про @userinfobot)

#### Scenario: owner_id не число
- **WHEN** `owner_id` не приводится к целому числу
- **THEN** старт падает с ошибкой «owner_id должен быть числом»

#### Scenario: Пустой или невалидный YAML
- **WHEN** `config.yaml` пуст или не является YAML-словарём
- **THEN** старт падает с ошибкой, указывающей на файл и минимально
  необходимое содержимое

#### Scenario: Невалидная timezone
- **WHEN** `timezone` — не IANA-идентификатор (например «Мск»)
- **THEN** старт падает с ошибкой, называющей `timezone` и файл

#### Scenario: Дефолты vault-секции
- **WHEN** секция `vault` в config.yaml отсутствует
- **THEN** `pull_interval_seconds` = 300, старт продолжается

#### Scenario: Дефолты session-секции
- **WHEN** секция `session` в config.yaml отсутствует или пуста
- **THEN** `idle_seconds` = 14400, `check_interval_minutes` = 15,
  `min_messages_for_summary` = 4, `min_wrap_interval_minutes` = 15,
  `summary_max_attempts` = 5; старт продолжается

#### Scenario: Невалидное значение session
- **WHEN** `session.idle_seconds` — ноль, отрицательное или не число
- **THEN** старт падает с ошибкой, называющей поле и файл

#### Scenario: check_interval_minutes на верхней границе
- **WHEN** `session.check_interval_minutes` = 60
- **THEN** конфиг принят, старт продолжается

#### Scenario: check_interval_minutes за верхней границей
- **WHEN** `session.check_interval_minutes` = 61
- **THEN** старт падает на загрузке конфига с ошибкой, называющей поле,
  файл и границу 60; до создания cron-задачи процесс не доходит и
  `TypeError` из croner владелец не видит
