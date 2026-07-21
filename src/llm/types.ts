export interface ChatMessage {
	role: "user" | "assistant";
	content: string;
}

/**
 * Инструмент записи: описание для модели (JSON Schema) + хендлер.
 * Живёт здесь, а не в SDK-типах, чтобы оркестрация и tools/ не зависели
 * от провайдера (docs/architecture.md: llm/ — LLMProvider (+ Tool)).
 */
export interface Tool {
	name: string;
	description: string;
	/** JSON Schema объекта входа (уходит в API как `input_schema`). */
	inputSchema: Record<string, unknown>;
	/** Файловый IO у нас синхронный, но интерфейс этого не фиксирует. */
	handler(input: unknown): string | Promise<string>;
}

/**
 * Граница провайдер-независимости (docs/spec.md): оркестрация знает только
 * этот интерфейс. `tools` опционален — вызов без него работает как на этапе 1.
 */
export interface LLMProvider {
	chat(system: string, messages: ChatMessage[], tools?: Tool[]): Promise<string>;
}
