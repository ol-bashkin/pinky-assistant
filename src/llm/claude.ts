import Anthropic from "@anthropic-ai/sdk";
import { logger } from "../logger.js";
import type { ChatMessage, LLMProvider } from "./types.js";

const log = logger.child({ module: "llm" });

/** Узкий структурный тип клиента — тесты подставляют фейк без SDK-моков. */
export interface ClaudeClient {
	messages: {
		create(params: {
			model: string;
			max_tokens: number;
			system: string;
			messages: ChatMessage[];
		}): Promise<Anthropic.Message>;
	};
}

export class ClaudeAdapter implements LLMProvider {
	private readonly client: ClaudeClient;

	constructor(
		apiKey: string,
		private readonly model: string,
		private readonly maxTokens = 4096,
		client?: ClaudeClient,
	) {
		this.client = client ?? new Anthropic({ apiKey });
	}

	async chat(system: string, messages: ChatMessage[]): Promise<string> {
		const response = await this.client.messages.create({
			model: this.model,
			max_tokens: this.maxTokens,
			system,
			messages,
		});

		const first = response.content[0];
		if (!first) {
			log.warn({ stopReason: response.stop_reason }, "Claude вернул пустой контент");
			return "";
		}

		let text = first.type === "text" ? first.text : JSON.stringify(first);
		if (response.stop_reason === "max_tokens") {
			log.warn({ maxTokens: this.maxTokens }, "Ответ обрезан по max_tokens");
			text += "\n\n[ответ обрезан: достигнут лимит max_tokens]";
		}
		return text;
	}
}
