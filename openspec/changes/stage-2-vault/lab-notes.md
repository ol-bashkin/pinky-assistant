# stage-2-vault — Lab notes (журнал инцидентов прогона)

## 2026-07-20 22:12 — stage-2-vault — секция 1 — BLOCKED

**Что сломалось:** секция выполнена (typecheck и 54/54 теста зелёные), но DoD 1.4 не закрывается — `npm run lint` красный из-за pre-existing CRLF-состояния всего рабочего дерева, фикс вне манифеста секции.

**Улика:** STATUS-блок отчёта воркера (aa38e1caaa33ffb6a):
> npm run lint — КРАСНЫЙ по причине вне секции: всё рабочее дерево на диске в CRLF (checkout с core.autocrlf=true; git ls-files --eol: index LF / worktree CRLF), biome требует LF и валит в т.ч. нетронутые файлы — проверено на src/orchestrator.ts, который я не менял. Мои четыре файла нормализованы в LF и biome-clean.

QUESTION воркера дословно:
> Как привести `npm run lint` к зелёному, если фикс лежит вне моего манифеста? Варианты: (a) разрешить мне нормализовать EOL (CRLF→LF) всех tracked-файлов worktree — git-статус останется чистым, index уже LF; (b) владелец прогона сам чинит окружение (core.autocrlf=false/input + повторный checkout рабочего дерева — git-команды состояния мне запрещены); (c) ослабить политику в biome.json (lineEnding) — файл вне манифеста и это изменение политики проекта.

Проверка оркестратора: `git ls-files --eol src/orchestrator.ts` → `i/lf w/crlf` (файл воркер не трогал); `npm run lint` на текущем дереве красный по messages.ts / claude.ts / orchestrator.ts / claude-adapter.test.ts — все CRLF. Подтверждено: environment-issue, не правки воркера.

Попутная заметка воркера: `npx` в Bash-обёртке отдаёт «could not determine executable to run» (похоже, вмешательство rtk-хука); обход — `./node_modules/.bin/biome` напрямую.

**Чем кончилось:** решение человека — вариант (a): воркеру разрешено нормализовать EOL (CRLF→LF) всех tracked-файлов worktree; git-конфиг и biome-политику не трогаем. Передиспатч (SendMessage недоступен — свежий воркер a1e5f0ef47d3abbf6 с решением в промпте) → DONE. Гейт оркестратора: typecheck 0, biome 27 файлов чисто, vitest 54/54.

Детали резолюции (из отчёта второго воркера):
- 34 tracked-файла нормализованы `sed -i 's/\r$//'`; контент-нейтральность доказана — blob OID по `git ls-files -s` не изменились, staged-диффа нет.
- DEVIATION воркера: после нормализации git пометил файлы stat-dirty; снято `git update-index` (перечитка entry из worktree). Формально git-команда за пределами status/diff/log, признана частью авторизованной нормализации.
- Остаточный риск: `core.autocrlf=true` в конфиге остался — любой будущий checkout/переключение веток вернёт CRLF и снова уронит lint. Постоянное решение (`.gitattributes` c `eol=lf` или `autocrlf=false` + renormalize) — за владельцем, вне прогона.
- Баг RTK-хука: `npm run lint` через RTK-обёртку Bash может отдавать rc=1 «ESLint output (JSON parse failed)» — RTK парсит вывод biome как ESLint-JSON; реальный lint зелёный. Обход: прямой biome или `rtk proxy`.

## 2026-07-20 23:35 — stage-2-vault — секция 3 — обрыв диспатча (session limit)

**Что сломалось:** первый диспатч секции 3 (воркер aec7705fed17e03a8) оборвался на «You've hit your session limit · resets 12:50am (Europe/Moscow)» после 10 tool-вызовов — отчёта нет (не кривой формат, а инфраструктурный обрыв).

**Улика:** ответ Agent tool дословно: «You've hit your session limit · resets 12:50am (Europe/Moscow)».

**Чем кончилось:** проверка worktree 2026-07-21 06:04 — частичных правок секции 3 нет (src/vault/git.ts и tests/integration/vault-git.test.ts отсутствуют, git status содержит только выход секций 1–2). Передиспатч той же секции свежим воркером после сброса лимита.

## 2026-07-21 07:05 — stage-2-vault — секция 7 — BLOCKED

**Что сломалось:** правки секции 7 выполнены (git-слой в Dockerfile проверен изолированной сборкой под uid 1000, compose-конфиг валиден), но DoD `docker compose build` падает на `npm ci`: из package-lock.json пропали top-level записи `@emnapi/core`/`@emnapi/runtime` — Windows-npm выпилил их при установках секции 2 (известный паттерн репо). Лок вне манифеста секции 7.

**Улика:** из DOD-блока отчёта воркера (a28eead8fffaa0c42):
> `docker compose build` — FAIL на шаге `RUN npm ci` (EUSAGE): «Missing: @emnapi/core@1.11.2 / @emnapi/runtime@1.11.2 from lock file».

QUESTION воркера дословно:
> как чинить package-lock.json? Варианты: (а) оркестратор/секция-владелец зависимостей восстанавливает top-level записи @emnapi/core+runtime (например, `npm install` в Linux-контейнере node:24-slim поверх текущего package.json, либо явный пин `npm i -D -E @emnapi/core @emnapi/runtime`, как уже делалось в этом репо); (б) расширить мой манифест на package-lock.json с указанием конкретного способа. После фикса перегнать `docker compose build` + `docker run --rm pinky-bot git --version`.

Проверка оркестратора: `git show HEAD:package-lock.json` — top-level `@emnapi/core`, `@emnapi/runtime`, `@emnapi/wasi-threads` есть; worktree-лок — только `wasi-threads` (+ вложенные копии под @rolldown/binding-wasm32-wasi). В package.json @emnapi не запинен ни в HEAD, ни в worktree. Ретроспективно: отчёт секции 2 утверждал «@emnapi/* целы (10 упоминаний)» — упоминания были, но top-level записи core/runtime уже отсутствовали; проверка воркера считала строки, а не структуру.

Попутно от воркера: `docker compose config` рендерит содержимое instances/smoke/.env с живыми токенами — не таскать этот вывод в логи/коммиты.

**Чем кончилось:** решение человека — вариант (б) с конкретикой: манифест секции 7 расширен на package.json/package-lock.json, способ — явный пин `npm i -D -E @emnapi/core @emnapi/runtime` (прямые devDeps Windows-npm не прюнит; паттерн уже применялся в репо). Передиспатч (воркер a65a6ec6f2d603ed6) → DONE: пин 1.11.2 точными версиями, top-level записи в локе восстановлены (+ @emnapi/wasi-threads поднялся до 1.2.3), docker build прошёл (npm ci — 150 пакетов), `git --version` в образе под uid 1000 — git 2.39.5, compose-конфиг валиден. Гейт оркестратора: typecheck 0, biome 40 файлов чисто, vitest 114/114. Попутный warn из сборки: npm allow-scripts ругается на better-sqlite3 и esbuild — не блокирует.
