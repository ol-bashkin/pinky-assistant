# llm — Delta Spec (stage-1-skeleton)

## ADDED Requirements

### Requirement: Абстракция LLMProvider
Оркестрация SHALL зависеть только от интерфейса
`LLMProvider.chat(system, messages) -> Promise<string>` и SHALL NOT
импортировать SDK провайдера. Реализация выбирается в composition root
(`main.ts`). Сообщения — `{role: "user" | "assistant", content: string}`.

#### Scenario: Тестирование с фейковым провайдером
- **WHEN** оркестратор собирается с фейковой реализацией `LLMProvider`
- **THEN** цикл сообщения работает без сети и без Anthropic SDK

### Requirement: ClaudeAdapter вызывает Claude API
`ClaudeAdapter` SHALL реализовывать `LLMProvider` через Anthropic TS SDK:
один вызов messages-API с моделью `llm.model`, лимитом `llm.max_tokens` и
system-промптом отдельным параметром; возвращать текст ответа модели.
(Tool-цикл — этап 2.)

#### Scenario: Обычный ответ
- **WHEN** модель возвращает текстовый ответ
- **THEN** `chat` возвращает его текст

### Requirement: Маркер обрезки при max_tokens
Если ответ модели остановлен по лимиту токенов (`stop_reason ==
"max_tokens"`), адаптер SHALL дописать к тексту маркер
`\n\n[ответ обрезан: достигнут лимит max_tokens]` и записать warning в лог —
владелец видит, что ответ неполный, а не молча оборванный.

#### Scenario: Ответ упёрся в лимит
- **WHEN** ответ модели обрезан по `max_tokens`
- **THEN** отправленный текст заканчивается маркером обрезки

### Requirement: Устойчивость к пустому ответу
Если модель вернула пустой контент, адаптер SHALL вернуть пустую строку и
записать warning (со stop_reason) в лог, а SHALL NOT бросать исключение.

#### Scenario: Пустой контент от API
- **WHEN** ответ API приходит без контент-блоков
- **THEN** `chat` возвращает `""`, в логе warning

### Requirement: Ошибки API пробрасываются вызывающему
Сетевые и API-ошибки адаптер SHALL пробрасывать без перехвата — решение,
что показать владельцу, принимает вызывающая сторона (см. telegram:
«Ошибка вызова LLM»).

#### Scenario: API недоступен
- **WHEN** вызов Anthropic API завершается ошибкой
- **THEN** `chat` отклоняется этой ошибкой (не возвращает пустой ответ)
