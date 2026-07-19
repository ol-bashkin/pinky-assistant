import { describe, expect, it } from "vitest";
import { resolveWebhookSecretAndPath } from "../../src/webhook.js";

describe("resolveWebhookSecretAndPath", () => {
	it("путь — производный hex-слаг, не сам секрет", () => {
		const { secret, path } = resolveWebhookSecretAndPath("my-configured-secret");
		expect(secret).toBe("my-configured-secret");
		expect(path).toMatch(/^\/webhook\/[0-9a-f]{32}$/);
		expect(path).not.toContain(secret);
	});

	it("путь детерминирован от секрета", () => {
		const a = resolveWebhookSecretAndPath("s1");
		const b = resolveWebhookSecretAndPath("s1");
		const c = resolveWebhookSecretAndPath("s2");
		expect(a.path).toBe(b.path);
		expect(a.path).not.toBe(c.path);
	});

	it("пустой секрет — генерится случайный", () => {
		const a = resolveWebhookSecretAndPath("");
		const b = resolveWebhookSecretAndPath("");
		expect(a.secret).not.toBe("");
		expect(a.secret).not.toBe(b.secret);
		expect(a.path).not.toBe(b.path);
	});
});
