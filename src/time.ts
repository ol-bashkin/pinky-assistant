/**
 * Форматтеры даты и времени на Intl.DateTimeFormat — без date-библиотек
 * (design stage-2-vault, §4). Таймзона — строка IANA, валидируется в config.
 */

function formatParts(
	date: Date,
	timeZone: string,
	options: Intl.DateTimeFormatOptions,
): Record<string, string> {
	const parts: Record<string, string> = {};
	for (const part of new Intl.DateTimeFormat("en", { timeZone, ...options }).formatToParts(date)) {
		parts[part.type] = part.value;
	}
	return parts;
}

/** Дата `YYYY-MM-DD` в заданной таймзоне. */
export function formatDate(date: Date, timeZone: string): string {
	const p = formatParts(date, timeZone, { year: "numeric", month: "2-digit", day: "2-digit" });
	return `${p.year}-${p.month}-${p.day}`;
}

/** Время `HH:MM` (24-часовое, полночь — `00:00`) в заданной таймзоне. */
export function formatTime(date: Date, timeZone: string): string {
	const p = formatParts(date, timeZone, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
	return `${p.hour}:${p.minute}`;
}

/** Английский день недели («Sunday») в заданной таймзоне. */
export function formatWeekday(date: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long" }).format(date);
}
