export interface ChatMessage {
	role: "user" | "assistant";
	content: string;
}

/**
 * Граница провайдер-независимости (docs/spec.md): оркестрация знает только
 * этот интерфейс. Параметр tools появится на этапе 2 вместе с tool-циклом.
 */
export interface LLMProvider {
	chat(system: string, messages: ChatMessage[]): Promise<string>;
}
