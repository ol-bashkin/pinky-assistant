/**
 * Слаги имён файлов vault — порт bot/vault/slug.py.
 * Транслитерация и kebab-case — @sindresorhus/slugify (выбран по референс-кейсам
 * design stage-2-vault, §2); обрезка ≤80 по границе слова — своя, как у
 * python-slugify (max_length=80, word_boundary=True).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import slugify from "@sindresorhus/slugify";

export const MAX_SLUG_LEN = 80;

/** Режет слаг до maxLen, не разрывая слова; одно слишком длинное слово режется жёстко. */
function truncateAtWordBoundary(slug: string, maxLen: number): string {
	if (slug.length <= maxLen) return slug;
	let truncated = "";
	for (const word of slug.split("-")) {
		const candidate = truncated ? `${truncated}-${word}` : word;
		if (candidate.length > maxLen) break;
		truncated = candidate;
	}
	return truncated || slug.slice(0, maxLen);
}

/** Слаг заголовка: кириллица транслитерируется, пунктуация коллапсируется, пустой → `note`. */
export function makeSlug(title: string): string {
	return truncateAtWordBoundary(slugify(title), MAX_SLUG_LEN) || "note";
}

/** Свободный путь в directory: slug.md, slug-2.md, slug-3.md, … Существующее не перезаписывается. */
export function uniquePath(directory: string, slug: string): string {
	let candidate = join(directory, `${slug}.md`);
	let n = 2;
	while (existsSync(candidate)) {
		candidate = join(directory, `${slug}-${n}.md`);
		n += 1;
	}
	return candidate;
}
