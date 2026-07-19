import { describe, expect, it } from "vitest";
import { splitMessage } from "../../src/split.js";

describe("splitMessage", () => {
	it("короткий текст остаётся одним куском", () => {
		expect(splitMessage("привет", 4096)).toEqual(["привет"]);
	});

	it("режет после переноса строки, если он есть", () => {
		const text = "абзац первый\nабзац второй, который не влезает";
		const chunks = splitMessage(text, 20);
		expect(chunks[0]).toBe("абзац первый\n");
	});

	it("режет после пробела, когда переноса нет", () => {
		const text = "слово ".repeat(10).trim();
		const chunks = splitMessage(text, 20);
		for (const chunk of chunks.slice(0, -1)) {
			expect(chunk.endsWith(" ")).toBe(true);
		}
	});

	it("жёсткий срез без единого разделителя", () => {
		const text = "а".repeat(50);
		const chunks = splitMessage(text, 20);
		expect(chunks.map((c) => c.length)).toEqual([20, 20, 10]);
	});

	it("конкатенация кусков равна исходному тексту", () => {
		const text = `${"строка\n".repeat(700)}хвост без переноса ${"и слов ".repeat(300)}`;
		expect(splitMessage(text, 100).join("")).toBe(text);
	});

	it("каждый кусок не длиннее лимита", () => {
		const text = "разные слова тут\nи переносы\n".repeat(500);
		for (const chunk of splitMessage(text, 4096)) {
			expect(chunk.length).toBeLessThanOrEqual(4096);
		}
	});

	it("не рвёт суррогатные пары", () => {
		// нечётный лимит на строке из пар гарантированно попал бы в середину пары
		const text = "🎉".repeat(30);
		const chunks = splitMessage(text, 21);
		expect(chunks.join("")).toBe(text);
		for (const chunk of chunks) {
			expect(chunk.length).toBeLessThanOrEqual(21);
			// кусок состоит из целых эмодзи — чётное число code units
			expect(chunk.length % 2).toBe(0);
		}
	});
});
