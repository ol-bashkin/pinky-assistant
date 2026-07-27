# ops Specification

## Purpose

Эксплуатация бота: конфигурация с fail-fast валидацией, контейнерные пути с
`PINKY_*`-оверрайдами, Docker-образ, мульти-инстансный compose, скрипты
создания инстанса и обновления с бэкапом, crash-only поведение процесса.

## Requirements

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

### Requirement: Контейнерные пути с PINKY_*-оверрайдами
Пути SHALL иметь контейнерные дефолты — `/data/memory.db`,
`/app/config.yaml`, `/app/personality.md` — и SHALL переопределяться
переменными `PINKY_DB_PATH`, `PINKY_CONFIG_PATH`, `PINKY_PERSONALITY_PATH`
(запуск без Docker). `.env` SHALL загружаться до резолва путей, чтобы
`PINKY_*` из него действовали.

#### Scenario: Локальный запуск без Docker
- **WHEN** заданы `PINKY_*`-переменные
- **THEN** база, конфиг и personality читаются по указанным путям

### Requirement: Docker-образ
Образ SHALL запускать процесс не от root (uid 1000), содержать каталоги
`/data` и `/vault`, принадлежащие этому пользователю, бинарь `git`
(vault-синк вызывает системный git), и HEALTHCHECK, опрашивающий
`GET /health` на 8080. Сборка SHALL ставить зависимости из lockfile
(`npm ci`), собирать `tsc` и вычищать dev-зависимости из финального образа.

#### Scenario: Непривилегированный процесс
- **WHEN** контейнер запущен
- **THEN** процесс работает от uid 1000, `/data` и `/vault` доступны на запись

#### Scenario: Git внутри контейнера
- **WHEN** бот в контейнере выполняет commit vault
- **THEN** системный `git` доступен и коммит проходит

#### Scenario: Healthcheck в webhook-режиме
- **WHEN** контейнер работает в webhook-режиме
- **THEN** статус контейнера healthy по `GET /health`

### Requirement: Мульти-инстанс через compose
`docker-compose.yml` SHALL параметризоваться переменной `INSTANCE`:
контейнер `pinky-${INSTANCE}`, `env_file` и volumes из
`instances/${INSTANCE}/` (каталог `vault` → `/vault`, каталог `data` →
`/data` — каталог, не файл: SQLite-журналы должны переживать пересоздание;
`config.yaml`, `personality.md`; каталог `ssh` → `/ssh` read-only —
деплой-ключ для push vault в Gitea, пустой каталог — push пропускается),
порт `127.0.0.1:${WEBHOOK_PORT}` → 8080, `restart: unless-stopped`.
Каталоги реальных инстансов SHALL NOT попадать в git
(`.gitignore`: `instances/*/` кроме `instances/template/`).

#### Scenario: Два инстанса на одном хосте
- **WHEN** подняты `INSTANCE=oleg` (порт 8080) и `INSTANCE=lena` (порт 8081)
- **THEN** каждый контейнер видит только свой vault, базу и конфиг

#### Scenario: Инстанс без деплой-ключа
- **WHEN** каталог `instances/<name>/ssh` пуст или отсутствует
- **THEN** контейнер стартует, vault работает локально без push

### Requirement: Скрипт создания инстанса
`scripts/new-instance.sh <name>` SHALL создавать `instances/<name>/` с
каталогами `vault/` (git-репозиторий с пустым начальным коммитом) и
`data/`, копиями `.env`, `config.yaml`, `personality.md` из
`instances/template/`, и печатать команду запуска. Шаблон
`instances/template/config.yaml.example` SHALL содержать секцию `session`
с закомментированными пояснениями к каждому ключу.

#### Scenario: Новый инстанс
- **WHEN** выполняется `new-instance.sh lena`
- **THEN** создан каталог инстанса с болванками конфигов и git-vault,
  напечатана команда `INSTANCE=lena docker compose --env-file ... up -d bot`

#### Scenario: Шаблон описывает session
- **WHEN** владелец открывает `instances/template/config.yaml.example`
- **THEN** он видит секцию `session` со всеми ключами, дефолтами и
  комментариями, что каждый из них делает

### Requirement: Скрипт обновления с бэкапом
`scripts/update-all.sh` SHALL для каждого инстанса (кроме `template`)
сначала бэкапить `data/memory.db` в `backups/` с таймстампом (ротация:
последние 10 на инстанс), затем пересоздавать контейнер
(`docker compose --env-file instances/<name>/.env up -d bot`).

#### Scenario: Раскатка обновления
- **WHEN** выполняется `update-all.sh` при двух инстансах
- **THEN** для каждого сделан бэкап базы и пересоздан контейнер;
  бэкапов на инстанс не больше 10

### Requirement: Crash-only процесс
`unhandledRejection` и `uncaughtException` SHALL логироваться и завершать
процесс с ненулевым кодом — рестарт делает Docker
(`restart: unless-stopped`), процесс не продолжает работу в
неопределённом состоянии.

#### Scenario: Необработанная ошибка
- **WHEN** в рантайме возникает unhandled rejection
- **THEN** ошибка в логе, процесс завершается, Docker перезапускает контейнер
