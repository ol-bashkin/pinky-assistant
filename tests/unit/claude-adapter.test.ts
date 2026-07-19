import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { ClaudeAdapter, type ClaudeClient } from "../../src/llm/claude.js";

function fakeResponse(overrides: Partial<Anthropic.Message>): Anthropic.Message {
	return {
		content: [{ type: "text", text: "Привет!" }],
		stop_reason: "end_turn",
		...overrides,
	} as Anthropic.Message;
}

function makeClient(response: Anthropic.Message): {
	client: ClaudeClient;
	create: ReturnType<typeof vi.fn>;
} {
	const create = vi.fn().mockResolvedValue(response);
	return { client: { messages: { create } }, create };
}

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
});
