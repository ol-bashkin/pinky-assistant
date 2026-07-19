---
title: Формат vault
created: 2026-06-13
updated: 2026-07-19
status: active
---

# Формат vault

Канон форматов, которые бот пишет в vault. Код: `src/vault/writer.ts`.

## Правило эволюции

**Новые поля frontmatter — всегда optional.** Старые заметки без них обязаны
продолжать работать. Формат не ломается ретроактивно.

## Маппинг тип → папка

| `type` | Папка | Что это |
|---|---|---|
| `general` | `notes/` | Мысль/идея, не доросшая до темы |
| `people` | `people/` | Человек |
| `project` | `projects/` | Проект |
| `topic` | `topics/` | Тема, растущая со временем |
| `media` | `media/` | Тайтл медиа-журнала (отдельный tool `save_media`) |

## Имена файлов

Слаг от заголовка: транслитерация кириллицы («Атака титанов» →
`ataka-titanov`), kebab-case, ≤80 символов; при коллизии — суффикс `-2`, `-3`.
Оригинальный заголовок живёт в frontmatter (`title`). Код: `src/vault/slug.ts`.

## Заметка (`create_note`)

```yaml
---
title: Свобода воли
created: 2026-06-13      # дата в часовом поясе владельца (config: timezone)
type: general            # general / people / project / topic
tags: [philosophy]       # [] если не переданы
---

Текст заметки. [[wikilinks]] на связанные заметки приветствуются.
```

## Медиа (`save_media`)

```yaml
---
type: media
kind: anime              # anime / series / book / manga / film
status: want             # want / watching / done / dropped
title: Attack on Titan
rating: null             # заполняется вручную после просмотра
added: 2026-06-13
source: https://t.me/... # откуда пришла рекомендация (null если нет)
anilist_id: null         # заполнит этап 7a
tags: [anime]
---

Заметки: почему заинтересовало, кто посоветовал.
```

## Дневник (`daily_append`)

Файл `daily/YYYY-MM-DD.md`, дата — в поясе владельца. Создаётся с заголовком,
каждая запись добавляется строго append-only (безопасно при одновременной
правке из Obsidian):

```markdown
# 2026-06-13

**14:32** — мысль, пойманная на лету

**18:05** — ещё одна
```

## Служебные файлы

- `_profile.md` — rolling summary владельца; включается в каждый системный
  промпт; обновляется вручную (tool `update_profile` — этап 4)
- `tasks.md` — задачи в формате Tasks-плагина (`- [ ] текст 📅 YYYY-MM-DD`),
  пишется начиная с этапа 5

## Git

Один коммит на turn (все записи tool-цикла вместе). Сообщения:
одна запись — `add note: {title}` / `daily: {date}` / `media: {title}`;
несколько — `bot: add note: X; daily: 2026-06-13`.
Пайплайн: `commit → pull --rebase → push` (см. `docs/deploy.md`).
