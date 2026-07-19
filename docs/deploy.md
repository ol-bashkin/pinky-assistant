---
title: Deploy на VPS
created: 2026-06-05
updated: 2026-07-19
status: active
---

# Deploy на VPS

Инструкция для чистой установки. Переезд живого инстанса с питон-версии —
отдельная процедура, см. `docs/migration.md`.

## Требования к серверу

- Ubuntu 22.04 LTS (или 24.04)
- 1 CPU, 1 GB RAM минимум (2 GB рекомендуется если 2+ инстансов)
- Домен, указывающий на IP сервера — нужен для webhook
- Открытые порты: 80, 443 (webhook), 22 (SSH)

---

## 1. Подготовка сервера

```bash
# Обновить систему
sudo apt update && sudo apt upgrade -y

# Установить Docker
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
newgrp docker   # применить без перелогина

# Установить nginx, certbot и утилиты
sudo apt install -y nginx certbot python3-certbot-nginx git jq
```

---

## 2. DNS

Направить A-запись на IP сервера:

```
bot.yourdomain.com  →  <IP сервера>
```

Если планируется несколько инстансов на разных субдоменах:

```
pinky.yourdomain.com  →  <IP>
lena.yourdomain.com   →  <IP>
```

Или один домен, разные пути — тогда один nginx-блок на все инстансы (см. раздел nginx ниже).

---

## 3. Клонирование репозитория

```bash
sudo mkdir -p /srv/pinky
sudo chown $USER:$USER /srv/pinky
git clone <repo-url> /srv/pinky
cd /srv/pinky
```

---

## 4. Создание первого инстанса

```bash
./scripts/new-instance.sh oleg
```

Скрипт создаёт:
```
instances/oleg/
├── .env            ← скопирован из template, нужно заполнить
├── config.yaml     ← скопирован из template, нужно заполнить
├── personality.md  ← скопирован из template, можно отредактировать
├── vault/          ← пустой git-репо
├── data/           ← каталог под memory.db (база создаётся ботом при старте)
└── ssh/            ← деплой-ключ для push vault в Gitea (см. раздел 12)
```

### Заполнить .env

```bash
nano instances/oleg/.env
```

```dotenv
TELEGRAM_TOKEN=7123456789:AAxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
ANTHROPIC_API_KEY=sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
WEBHOOK_HOST=https://bot.yourdomain.com
WEBHOOK_SECRET=<openssl rand -hex 32>
WEBHOOK_PORT=8080   # у каждого инстанса свой: 8080, 8081, ...
```

`WEBHOOK_HOST` — публичный URL, на который Telegram будет слать апдейты. Должен быть HTTPS.

`WEBHOOK_SECRET` — секрет для верификации апдейтов
(`X-Telegram-Bot-Api-Secret-Token`). Запросы без правильного заголовка
отбрасываются. Если оставить пустым, бот сгенерирует секрет при старте
(работает, но путь webhook будет меняться при каждом рестарте).

### Заполнить config.yaml

```bash
nano instances/oleg/config.yaml
```

```yaml
owner_id: 123456789        # Telegram user ID (узнать через @userinfobot)
bot_name: "Pinky"
vault_path: "/vault"
timezone: "Europe/Moscow"  # IANA-имя; дата дневника и frontmatter считаются в нём
llm:
  model: claude-sonnet-4-6
  max_context_messages: 15
vault:
  pull_interval_seconds: 300   # фоновый pull правок из Obsidian
```

**Как узнать свой Telegram user ID:** написать боту [@userinfobot](https://t.me/userinfobot) — он ответит числом.

---

## 5. Nginx + SSL

### Получить сертификат

```bash
sudo certbot --nginx -d bot.yourdomain.com
```

Certbot сам добавит SSL-блоки в nginx-конфиг.

### Настроить проксирование webhook

Создать конфиг:

```bash
sudo nano /etc/nginx/sites-available/pinky
```

Схема: **поддомен на инстанс**, nginx проксирует весь поддомен на порт
инстанса. Точный webhook-путь nginx знать не нужно — бот сам регистрирует
случайный слаг, а апдейты верифицируются заголовком
`X-Telegram-Bot-Api-Secret-Token` (см. `WEBHOOK_SECRET` в `.env`).

```nginx
server {
    listen 443 ssl;
    server_name bot.yourdomain.com;

    # certbot добавит ssl_certificate и ssl_certificate_key автоматически

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}

server {
    listen 80;
    server_name bot.yourdomain.com;
    return 301 https://$host$request_uri;
}
```

> Если инстансов несколько — по такому же server-блоку на каждый поддомен:
> `lena.yourdomain.com → proxy_pass http://127.0.0.1:8081;` и т.д.
> Порты 8080, 8081... соответствуют `WEBHOOK_PORT` в `.env` инстансов.

```bash
sudo ln -s /etc/nginx/sites-available/pinky /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

### Автообновление сертификата

Certbot ставит таймер systemd автоматически. Проверить:

```bash
sudo systemctl status certbot.timer
```

---

## 6. Сборка образа и запуск

```bash
cd /srv/pinky

# Собрать Docker-образ (npm ci + tsc внутри)
docker compose build

# Запустить инстанс
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d bot
```

> `--env-file` обязателен: он делает `WEBHOOK_PORT` инстанса видимым для
> интерполяции `docker-compose.yml` (маппинг порта). Секция `env_file:`
> внутри сервиса задаёт только окружение контейнера и для интерполяции
> не используется.

### Проверить что запустилось

```bash
docker ps                          # контейнер pinky-oleg должен быть Up
docker logs pinky-oleg --tail 50  # смотреть логи
```

Логи — pino, JSON-строки. Должно быть что-то вроде:
```
{"level":30,"msg":"webhook set","host":"https://bot.yourdomain.com"}
{"level":30,"msg":"listening","port":8080}
```

Полный webhook-URL в логи не пишется намеренно — путь содержит слаг,
который не должен утекать.

### Проверить регистрацию webhook

```bash
source instances/oleg/.env
curl -s "https://api.telegram.org/bot${TELEGRAM_TOKEN}/getWebhookInfo" | jq
```

`url` должен указывать на `WEBHOOK_HOST/webhook/<слаг>`,
`pending_update_count` — не расти, `last_error_message` — отсутствовать.

---

## 7. Добавить второй инстанс

```bash
./scripts/new-instance.sh lena
# заполнить instances/lena/.env и instances/lena/config.yaml
INSTANCE=lena docker compose --env-file instances/lena/.env up -d bot
```

Каждый инстанс — отдельный контейнер `pinky-lena` с полностью изолированными данными.

---

## 8. Обновление

```bash
cd /srv/pinky
git pull
docker compose build
./scripts/update-all.sh
```

`update-all.sh` делает:
1. Бэкапит `memory.db` каждого инстанса в `backups/` с меткой времени
   (хранятся последние 10 на инстанс)
2. Пересоздаёт контейнер каждого инстанса из нового образа

Vault и `memory.db` не трогаются — они монтируются снаружи.

---

## 9. Откат

```bash
# Если новый код сломался — откатить git и пересобрать
git revert HEAD
docker compose build
./scripts/update-all.sh

# Или восстановить memory.db из бэкапа
INSTANCE=oleg docker compose --env-file instances/oleg/.env stop bot
cp backups/oleg_memory_20260605_123456.db instances/oleg/data/memory.db
INSTANCE=oleg docker compose --env-file instances/oleg/.env up -d bot
```

---

## 10. Полезные команды

```bash
# Логи конкретного инстанса
docker logs pinky-oleg -f

# Зайти в контейнер
docker exec -it pinky-oleg sh

# Остановить инстанс
INSTANCE=oleg docker compose --env-file instances/oleg/.env stop bot

# Полностью удалить контейнер (данные сохранятся)
docker rm -f pinky-oleg

# Посмотреть все инстансы
docker ps --filter name=pinky-
```

---

## 11. Автозапуск при перезагрузке

Docker daemon уже настроен на автозапуск. Контейнеры с `restart: unless-stopped` поднимутся сами.

Проверить:
```bash
sudo systemctl is-enabled docker  # должно быть: enabled
```

---

## 12. Gitea и синхронизация vault

Бот коммитит каждую запись в vault локально всегда; push в Gitea включается,
как только у vault появляется remote. Пока remote не настроен, бот полностью
рабочий — pull/push просто пропускаются (одно INFO-сообщение в логе).

### Развернуть Gitea (однократно на VPS)

```bash
cd /srv/pinky
docker compose -f docker-compose.gitea.yml up -d gitea
# поднимает Gitea и создаёт общую сеть pinky-gitea (alias gitea) — в неё
# подключаются контейнеры ботов, чтобы пушить vault напрямую (см. ниже).
# веб-интерфейс слушает только loopback — открыть через SSH-туннель:
#   ssh -L 3000:127.0.0.1:3000 root@<vps>
# в браузере http://127.0.0.1:3000: завершить установку, создать
# пользователя-админа и пустой репозиторий vault-<instance> (например vault-oleg).
# ВАЖНО: НЕ ставить галку "Initialize Repository" — иначе remote получит свой
# README-коммит, и первый push снизу отклонится (rejected, fetch first).
# Если уже инициализировал: добавь --force к первому push (репо новое, не клонировано).
```

### Как бот достаёт Gitea (общая Docker-сеть)

Бот работает внутри контейнера, где `127.0.0.1` — это сам контейнер. Доступ к
Gitea через опубликованный на хосте порт 2222 (`host.docker.internal`) на VPS
с ufw/iptables режется файрволом (hairpin контейнер→хост даёт
`Connection timed out`). Поэтому бот и Gitea подключены к **общей Docker-сети**
`pinky-gitea`, и бот пушит **напрямую в контейнер** по `ssh://git@gitea:22` —
минуя хост и файрвол. `gitea` — сетевой alias контейнера Gitea (см.
`docker-compose.gitea.yml`); порт 22 — внутренний SSH-порт Gitea (наружу он
опубликован как 2222, но изнутри сети это 22).

### Деплой-ключ бота (на каждый инстанс)

```bash
# каталог ssh/ создаёт new-instance.sh; ключи генерируются вручную
ssh-keygen -t ed25519 -N "" -f instances/oleg/ssh/deploy_key
# known_hosts под именем gitea, порт 22 (хост-ключ Gitea тот же, что отдаёт 2222);
# scan делаем через опубликованный 2222 и переименовываем хост в "gitea"
ssh-keyscan -p 2222 127.0.0.1 \
  | sed 's/^\[127.0.0.1\]:2222/gitea/' \
  > instances/oleg/ssh/known_hosts
sudo chown -R 1000:1000 instances/oleg/ssh
cat instances/oleg/ssh/deploy_key.pub
# публичный ключ instances/oleg/ssh/deploy_key.pub добавить в Gitea:
#   репозиторий vault-oleg → Settings → Deploy keys → Enable write access
```

### Привязать vault и запушить историю

Remote для бота — `gitea:22` (резолвится только внутри Docker-сети). Разовый
seed-push делаем **с хоста** через опубликованный порт (хост сеть `pinky-gitea`
не видит), затем оставляем в `origin` адрес `gitea:22` для бота:

```bash
cd /srv/pinky/instances/oleg/vault
git remote add origin ssh://git@gitea:22/<gitea-user>/vault-oleg.git
# new-instance.sh оставляет ветку master (дефолт git на Ubuntu) — привести к main,
# иначе push даст «src refspec main does not match any»
git branch -M main
# seed-push с хоста: явный URL на 127.0.0.1:2222 + временный known_hosts
GIT_SSH_COMMAND="ssh -i ../ssh/deploy_key -o StrictHostKeyChecking=accept-new \
  -o UserKnownHostsFile=/tmp/kh_seed" \
  git push -u ssh://git@127.0.0.1:2222/<gitea-user>/vault-oleg.git main
git branch --set-upstream-to=origin/main main   # tracking на gitea:22 для бота
```

Можно проще: seed-push не делать вовсе — бот сам создаст ветку на remote при
первой записи (`ls-remote` вернёт «ветки нет» → push её заведёт). Тогда
достаточно `git remote add origin ssh://git@gitea:22/...` и `git branch -M main`.

Дальше бот пушит сам: ключ монтируется как `/ssh`, контейнер в сети
`pinky-gitea`, remote — `gitea:22`, пайплайн каждой записи —
`commit → pull --rebase → push`. Конфликт rebase бот разруливает откатом
(`rebase --abort`), ошибка уходит в лог, push откладывается до следующей записи.

### Obsidian на компьютере

Порядок важен: **сначала clone, потом открыть клон как vault**. Если создать
пустой vault и тянуть в него — словишь конфликт несвязанных историй (тот же
случай, что с README выше).

**1. Дать компьютеру доступ к Gitea — своим SSH-ключом (не ключом бота).**
Ключ бота (`deploy_key`) живёт на VPS; для компьютера нужен отдельный.

```bash
cat ~/.ssh/id_ed25519.pub      # если ключа нет: ssh-keygen -t ed25519
```

Вставить вывод в Gitea: **аватар (правый верх) → Настройки → SSH-ключи /
GPG-ключи** (это настройки *аккаунта*, не вкладка Settings репозитория).
Через SSH-туннель прямой URL: `http://127.0.0.1:3000/user/settings/keys`.
Кнопка «Добавить ключ» именно в блоке **SSH-ключи** — не GPG (GPG ждёт
armored PGP-блок и ответит `no armored data found` на ssh-строку).
Аккаунтный ключ даёт доступ ко всем репозиториям пользователя; как
альтернатива — добавить ключ компьютера вторым deploy key на сам репозиторий
с правом записи.

**2. Склонировать репозиторий в обычную папку** (порт 2222 опубликован наружу
именно для этого):

```bash
git clone ssh://git@<vps-host>:2222/<gitea-user>/vault-oleg.git pinky-vault
```

`<vps-host>` — публичный адрес VPS (домен или IP).

**3. В Obsidian:** *Open folder as vault* → выбрать папку `pinky-vault`.

**4. Установить плагин obsidian-git** (Community plugins) и включить —
он будет авто-pull/push. Правки из Obsidian бот подтянет фоновым pull
(интервал — `vault.pull_interval_seconds`).

> Свежий инстанс — клон почти пустой (только коммит `vault: init`);
> заметки появятся по мере общения с ботом.

### Troubleshooting

- `dubious ownership` / `Permission denied` на `.git` в логах бота → файлы
  vault (включая `.git/`) должны принадлежать uid 1000. Часто ломается после
  ручных git-команд под root в каталоге vault — вернуть владельца:
  `sudo chown -R 1000:1000 instances/<name>/vault`.
- `Permission denied (publickey)` при push → deploy key не добавлен в Gitea с
  правом записи, либо смонтирован не тот `/ssh/deploy_key`.
- `! [rejected] main -> main (fetch first)` при первом push → репозиторий в
  Gitea создан с README. Force-push поверх (репо новое, не клонировано):
  `git push -u origin main --force`.
- `src refspec main does not match any` → в локальном vault нет коммитов
  (`git commit` падал без настроенного git-identity). Создать:
  `git -c user.name=Pinky -c user.email=bot@pinky.local commit --allow-empty -m "vault: init"`.
- `Connection timed out` на `127.0.0.1:2222` / `host.docker.internal:2222` в
  логах бота → remote указывает мимо общей сети, файрвол хоста режет hairpin.
  Перевести на сеть: `git remote set-url origin ssh://git@gitea:22/...` и
  добавить хост `gitea` в known_hosts бота
  (`ssh-keyscan -p 2222 127.0.0.1 | sed 's/^\[127.0.0.1\]:2222/gitea/' >> instances/<name>/ssh/known_hosts`).
- `Could not resolve hostname gitea` у бота → контейнер не в сети `pinky-gitea`.
  Проверить `networks:` в `docker-compose.yml` и что Gitea поднята (она владеет
  сетью): `docker network inspect pinky-gitea` — там должны быть оба контейнера.
- `Host key verification failed` у бота → в `instances/<name>/ssh/known_hosts`
  нет записи для хоста `gitea` (порт 22). Добавить — команда ssh-keyscan выше.

Проверить связь с Gitea из контейнера бота:

```bash
docker exec pinky-oleg sh -c \
  'GIT_SSH_COMMAND="ssh -i /ssh/deploy_key -o UserKnownHostsFile=/ssh/known_hosts" \
   git -C /vault ls-remote origin'
# должен вывести refs/heads/main без ошибок
```

---

## Итоговая структура на VPS

```
/srv/pinky/
├── src/                        ← код (git)
├── migrations/
├── scripts/
├── instances/
│   ├── template/               ← шаблоны (git)
│   ├── oleg/                  ← данные (не в git!)
│   │   ├── .env
│   │   ├── config.yaml
│   │   ├── personality.md
│   │   ├── vault/              ← Obsidian vault (отдельный git-репо)
│   │   ├── data/
│   │   │   └── memory.db
│   │   └── ssh/                ← deploy_key + known_hosts для Gitea
│   └── lena/
│       └── ...
├── backups/                    ← автобэкапы memory.db
├── package.json / tsconfig.json / biome.json
├── Dockerfile
└── docker-compose.yml
```
