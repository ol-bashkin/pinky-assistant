import type Anthropic from "@anthropic-ai/sdk";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { ClaudeAdapter, type ClaudeClient } from "../../src/llm/claude.js";
import type { Tool } from "../../src/llm/types.js";
import { logger } from "../../src/logger.js";

vi.mock("../../src/logger.js", () => {
	const log = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
		child: vi.fn(),
	};
	log.child.mockReturnValue(log);
	return { logger: log };
});

const warnMock = logger.warn as unknown as Mock;
const errorMock = logger.error as unknown as Mock;

function fakeResponse(overrides: Partial<Anthropic.Message>): Anthropic.Message {
	return {
		content: [{ type: "text", text: "Привет!" }],
		stop_reason: "end_turn",
		...overrides,
	} as Anthropic.Message;
}

/** Ответы отдаются по очереди; последний — на все последующие вызовы. */
function makeClient(...responses: Anthropic.Message[]): {
	client: ClaudeClient;
	create: ReturnType<typeof vi.fn>;
} {
	const create = vi.fn();
	for (const response of responses.slice(0, -1)) {
		create.mockResolvedValueOnce(response);
	}
	create.mockResolvedValue(responses.at(-1));
	return { client: { messages: { create } }, create };
}

function toolUseBlock(id: string, name: string, input: unknown): Anthropic.ContentBlock {
	return { type: "tool_use", id, name, input } as Anthropic.ContentBlock;
}

function makeTool(handler: Tool["handler"]): Tool {
	return {
		name: "create_note",
		description: "Создать заметку",
		inputSchema: { type: "object" },
		handler,
	};
}

beforeEach(() => {
	warnMock.mockClear();
	errorMock.mockClear();
});

describe("ClaudeAdapter", () => {
	it("возвращает текст ответа и передаёт параметры", async () => {
		const { client, create } = makeClient(fakeResponse({}));
		const adapter = new ClaudeAdapter("key", "claude-sonnet-4-6", 4096, client);

		const result = await adapter.chat("система", [{ role: "user", content: "привет" }]);

		expect(result).toBe("Привет!");
		expect(create).toHaveBeenCalledWith({
			model: "claude-sonnet-4-6",
			max_tokens: 4096,
			system: "система",
			messages: [{ role: "user", content: "привет" }],
		});
	});

	it("дописывает маркер обрезки на stop_reason max_tokens", async () => {
		const { client } = makeClient(
			fakeResponse({
				content: [{ type: "text", text: "начало ответа" } as Anthropic.ContentBlock],
				stop_reason: "max_tokens",
			}),
		);
		const adapter = new ClaudeAdapter("key", "m", 128, client);

		const result = await adapter.chat("s", [{ role: "user", content: "u" }]);
		expect(result).toBe("начало ответа\n\n[ответ обрезан: достигнут лимит max_tokens]");
	});

	it("склеивает несколько текстовых блоков через перевод строки", async () => {
		const { client } = makeClient(
			fakeResponse({
				content: [
					{ type: "text", text: "первый блок" } as Anthropic.ContentBlock,
					{ type: "text", text: "второй блок" } as Anthropic.ContentBlock,
				],
			}),
		);
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		await expect(adapter.chat("s", [{ role: "user", content: "u" }])).resolves.toBe(
			"первый блок\nвторой блок",
		);
	});

	it("возвращает пустую строку на пустом контенте", async () => {
		const { client } = makeClient(fakeResponse({ content: [], stop_reason: "end_turn" }));
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		await expect(adapter.chat("s", [{ role: "user", content: "u" }])).resolves.toBe("");
	});

	it("пробрасывает ошибку API", async () => {
		const create = vi.fn().mockRejectedValue(new Error("api down"));
		const adapter = new ClaudeAdapter("key", "m", 4096, {
			messages: { create },
		});

		await expect(adapter.chat("s", [{ role: "user", content: "u" }])).rejects.toThrow("api down");
	});

	it("не отправляет параметр tools, когда tools не переданы", async () => {
		const { client, create } = makeClient(fakeResponse({}));
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		await adapter.chat("s", [{ role: "user", content: "u" }]);

		expect(create.mock.calls[0]?.[0]).not.toHaveProperty("tools");
	});

	it("выполняет tool_use и возвращает финальный текст", async () => {
		const { client, create } = makeClient(
			fakeResponse({
				content: [toolUseBlock("tu_1", "create_note", { title: "тест" })],
				stop_reason: "tool_use",
			}),
			fakeResponse({ content: [{ type: "text", text: "готово" } as Anthropic.ContentBlock] }),
		);
		const handler = vi.fn().mockReturnValue("Создал заметку");
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		const result = await adapter.chat(
			"s",
			[{ role: "user", content: "запиши" }],
			[makeTool(handler)],
		);

		expect(result).toBe("готово");
		expect(handler).toHaveBeenCalledWith({ title: "тест" });
		expect(create).toHaveBeenCalledTimes(2);
		expect(create.mock.calls[0]?.[0].tools).toEqual([
			{ name: "create_note", description: "Создать заметку", input_schema: { type: "object" } },
		]);

		const second = create.mock.calls[1]?.[0];
		expect(second.messages).toHaveLength(3);
		expect(second.messages[1]).toEqual({
			role: "assistant",
			content: [expect.objectContaining({ type: "tool_use", id: "tu_1" })],
		});
		expect(second.messages[2]).toEqual({
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "tu_1", content: "Создал заметку" }],
		});
	});

	it("ошибка хендлера превращается в tool_result с is_error и не рвёт цикл", async () => {
		const { client, create } = makeClient(
			fakeResponse({
				content: [toolUseBlock("tu_1", "create_note", { kind: "письмо" })],
				stop_reason: "tool_use",
			}),
			fakeResponse({ content: [{ type: "text", text: "понял" } as Anthropic.ContentBlock] }),
		);
		const handler = vi.fn(() => {
			throw new Error("Неизвестный kind: письмо");
		});
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		const result = await adapter.chat("s", [{ role: "user", content: "u" }], [makeTool(handler)]);

		expect(result).toBe("понял");
		expect(create.mock.calls[1]?.[0].messages[2]).toEqual({
			role: "user",
			content: [
				{
					type: "tool_result",
					tool_use_id: "tu_1",
					content: "Ошибка: Неизвестный kind: письмо",
					is_error: true,
				},
			],
		});
		expect(errorMock).toHaveBeenCalled();
	});

	it("возвращает пустую строку с warning после 10 итераций tool_use", async () => {
		const { client, create } = makeClient(
			fakeResponse({
				content: [toolUseBlock("tu_1", "create_note", {})],
				stop_reason: "tool_use",
			}),
		);
		const handler = vi.fn().mockReturnValue("ок");
		const adapter = new ClaudeAdapter("key", "m", 4096, client);

		const result = await adapter.chat("s", [{ role: "user", content: "u" }], [makeTool(handler)]);

		expect(result).toBe("");
		expect(create).toHaveBeenCalledTimes(10);
		expect(warnMock).toHaveBeenCalledWith(
			expect.objectContaining({ maxIterations: 10 }),
			expect.stringContaining("лимита итераций"),
		);
	});
});
