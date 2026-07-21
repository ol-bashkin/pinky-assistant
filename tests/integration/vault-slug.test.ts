import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeSlug, uniquePath } from "../../src/vault/slug.js";

describe("makeSlug", () => {
	it("транслитерирует кириллицу", () => {
		expect(makeSlug("Атака титанов")).toBe("ataka-titanov");
	});

	it("коллапсирует пунктуацию в дефис", () => {
		expect(makeSlug("Re:Zero")).toBe("re-zero");
	});

	it("режет длинный заголовок до ≤80 по границе слова", () => {
		const slug = makeSlug("слово ".repeat(40));
		expect(slug.length).toBeLessThanOrEqual(80);
		expect(slug).toMatch(/^slovo(-slovo)*$/); // без обрубков слов на конце
	});

	it("пустой результат слагификации → note", () => {
		expect(makeSlug("⭐️")).toBe("note");
		expect(makeSlug("…!!!")).toBe("note");
	});
});

describe("uniquePath", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pinky-slug-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("без коллизии — slug.md", () => {
		expect(uniquePath(dir, "x")).toBe(join(dir, "x.md"));
	});

	it("коллизии получают суффиксы -2, -3, …", () => {
		writeFileSync(join(dir, "x.md"), "");
		writeFileSync(join(dir, "x-2.md"), "");
		expect(uniquePath(dir, "x")).toBe(join(dir, "x-3.md"));
	});
});
