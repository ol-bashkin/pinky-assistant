import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Bot } from "grammy";
import type { UserFromGetMe } from "grammy/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createBotServer } from "../../src/server.js";

const SECRET = "test-secret";
const WEBHOOK_PATH = "/webhook/abc123";

const botInfo = {
	id: 42,
	is_bot: true,
	first_name: "Test",
	username: "test_bot",
	can_join_groups: true,
	can_read_all_group_messages: false,
	supports_inline_queries: false,
	can_connect_to_business: false,
	has_main_web_app: false,
} as UserFromGetMe;

let server: Server;
let base: string;

beforeAll(async () => {
	// botInfo в опциях — Bot не ходит в сеть за getMe
	const bot = new Bot("42:TEST_TOKEN", { botInfo });
	server = createBotServer(bot, WEBHOOK_PATH, SECRET);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await new Promise((resolve) => server.close(resolve));
});

function postUpdate(headers: Record<string, string>): Promise<Response> {
	return fetch(`${base}${WEBHOOK_PATH}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify({ update_id: 1 }),
	});
}

describe("webhook endpoint", () => {
	it("отвергает запрос без секрет-заголовка", async () => {
		const res = await postUpdate({});
		expect(res.ok).toBe(false);
	});

	it("отвергает запрос с неверным секретом", async () => {
		const res = await postUpdate({
			"x-telegram-bot-api-secret-token": "wrong",
		});
		expect(res.ok).toBe(false);
	});

	it("принимает апдейт с верным секретом", async () => {
		const res = await postUpdate({ "x-telegram-bot-api-secret-token": SECRET });
		expect(res.status).toBe(200);
	});

	it("GET /health отвечает ok", async () => {
		const res = await fetch(`${base}/health`);
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("ok");
	});

	it("незнакомый путь — 404", async () => {
		const res = await fetch(`${base}/webhook/other`, {
			method: "POST",
			body: "{}",
		});
		expect(res.status).toBe(404);
	});
});
