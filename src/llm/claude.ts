import Anthropic from "@anthropic-ai/sdk";
import { logger } from "../logger.js";
import type { ChatMessage, LLMProvider, Tool } from "./types.js";

const log = logger.child({ module: "llm" });

/** Порт MAX_TOOL_ITERATIONS из bot/llm/claude.py — стоимость цикла ограничена константой. */
const MAX_TOOL_ITERATIONS = 10;

/** Узкий структурный тип клиента — тесты подставляют фейк без SDK-моков. */
export interface ClaudeClient {
	messages: {
		create(params: {
			model: string;
			max_tokens: number;
			system: string;
			messages: Anthropic.MessageParam[];
			tools?: Anthropic.Tool[];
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

	async chat(system: string, messages: ChatMessage[], tools?: Tool[]): Promise<string> {
		const handlers = new Map((tools ?? []).map((t) => [t.name, t.handler]));
		const apiTools: Anthropic.Tool[] | undefined = tools?.length
			? tools.map((t) => ({
					name: t.name,
					description: t.description,
					input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
				}))
			: undefined;
		// Историю turn'а копит адаптер (порт bot/llm/claude.py): вход не мутируем
		const history: Anthropic.MessageParam[] = [...messages];

		for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
			const response = await this.client.messages.create({
				model: this.model,
				max_tokens: this.maxTokens,
				system,
				messages: history,
				...(apiTools ? { tools: apiTools } : {}),
			});

			if (response.stop_reason !== "tool_use") {
				return this.extractText(response);
			}

			history.push({ role: "assistant", content: response.content });
			const results: Anthropic.ToolResultBlockParam[] = [];
			for (const block of response.content) {
				if (block.type === "tool_use") {
					results.push(await this.executeTool(handlers, block));
				}
			}
			// Результаты одного ответа — одним user-сообщением
			history.push({ role: "user", content: results });
		}

		log.warn({ maxIterations: MAX_TOOL_ITERATIONS }, "Tool-цикл достиг лимита итераций, сдаюсь");
		return "";
	}

	/** Исключение хендлера → tool_result c is_error, цикл живёт (порт _execute_tool). */
	private async executeTool(
		handlers: Map<string, Tool["handler"]>,
		block: Anthropic.ToolUseBlock,
	): Promise<Anthropic.ToolResultBlockParam> {
		try {
			const handler = handlers.get(block.name);
			if (!handler) {
				throw new Error(`Неизвестный инструмент: ${block.name}`);
			}
			const content = await handler(block.input);
			return { type: "tool_result", tool_use_id: block.id, content };
		} catch (err) {
			log.error({ err, tool: block.name }, "Инструмент упал");
			const message = err instanceof Error ? err.message : String(err);
			return {
				type: "tool_result",
				tool_use_id: block.id,
				content: `Ошибка: ${message}`,
				is_error: true,
			};
		}
	}

	/** Порт _extract_text: склейка всех текстовых блоков — хвост многоблочного ответа не теряется. */
	private extractText(response: Anthropic.Message): string {
		if (response.content.length === 0) {
			log.warn({ stopReason: response.stop_reason }, "Claude вернул пустой контент");
			return "";
		}

		let text = response.content
			.filter((block): block is Anthropic.TextBlock => block.type === "text")
			.map((block) => block.text)
			.join("\n");
		if (response.stop_reason === "max_tokens") {
			log.warn({ maxTokens: this.maxTokens }, "Ответ обрезан по max_tokens");
			text += "\n\n[ответ обрезан: достигнут лимит max_tokens]";
		}
		return text;
	}
}
