/**
 * Режет текст на куски ≤ limit UTF-16 code units (лимит Telegram — 4096).
 *
 * Предпочитает резать после переноса строки, затем после пробела; жёсткий
 * срез — только если в куске нет ни одного разделителя. Конкатенация кусков
 * всегда равна исходному тексту; суррогатные пары не разрываются.
 */
export function splitMessage(text: string, limit = 4096): string[] {
	const chunks: string[] = [];
	let rest = text;
	while (rest.length > limit) {
		let head = rest.slice(0, limit);
		// длина строки в JS уже в UTF-16 code units; осталось не разрезать пару
		const last = head.charCodeAt(head.length - 1);
		if (last >= 0xd800 && last <= 0xdbff) {
			head = head.slice(0, -1);
		}
		let cut = head.lastIndexOf("\n") + 1; // разделитель остаётся в куске
		if (cut <= 0) {
			cut = head.lastIndexOf(" ") + 1;
		}
		if (cut <= 0) {
			cut = head.length;
		}
		chunks.push(rest.slice(0, cut));
		rest = rest.slice(cut);
	}
	chunks.push(rest);
	return chunks;
}
