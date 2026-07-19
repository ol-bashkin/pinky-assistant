import type { Settings } from "./config.js";
import type { LLMProvider } from "./llm/types.js";
import type { MemoryStore } from "./memory/store.js";
import { splitMessage } from "./split.js";

/**
 * Цикл одного сообщения: контекст → LLM → ответ. Центр архитектуры —
 * не знает ни grammY, ни SDK провайдера (docs/architecture.md).
 */
export class Orchestrator {
	constructor(
		private readonly settings: Settings,
		private readonly memory: MemoryStore,
		private readonly llm: LLMProvider,
	) {}

	/**
	 * Возвращает куски ответа для отправки (пусто — отвечать нечем).
	 * Ошибки LLM пробрасываются краю; реплика владельца к этому моменту
	 * уже сохранена — контекст не теряется.
	 */
	async handleTurn(text: string): Promise<string[]> {
		const conversationId = this.memory.ensureActiveConversation();
		this.memory.saveMessage(conversationId, "user", text);

		const context = this.memory.getContext(conversationId, this.settings.llm.maxContextMessages);
		const response = await this.llm.chat(this.settings.personality, context);
		if (!response) {
			return [];
		}

		this.memory.saveMessage(conversationId, "assistant", response);
		return splitMessage(response);
	}
}
