import { describe, expect, it } from "vitest";
import { formatDate, formatTime, formatWeekday } from "../../src/time.js";

// 2026-01-05 — понедельник; 07:09 UTC
const instant = new Date(Date.UTC(2026, 0, 5, 7, 9, 0));
// 21:30 UTC понедельника — в Москве (+3) уже вторник, 00:30
const lateEvening = new Date(Date.UTC(2026, 0, 5, 21, 30));

describe("formatDate", () => {
	it("YYYY-MM-DD в UTC с ведущими нулями", () => {
		expect(formatDate(instant, "UTC")).toBe("2026-01-05");
	});

	it("не-UTC зона сдвигает дату вперёд на границе суток", () => {
		expect(formatDate(lateEvening, "UTC")).toBe("2026-01-05");
		expect(formatDate(lateEvening, "Europe/Moscow")).toBe("2026-01-06");
	});

	it("отрицательный офсет сдвигает дату назад (через границу года)", () => {
		// 03:00 UTC 1 января — в Нью-Йорке (-5) ещё 31 декабря
		const earlyMorning = new Date(Date.UTC(2026, 0, 1, 3, 0));
		expect(formatDate(earlyMorning, "America/New_York")).toBe("2025-12-31");
	});
});

describe("formatTime", () => {
	it("HH:MM в UTC с ведущими нулями", () => {
		expect(formatTime(instant, "UTC")).toBe("07:09");
	});

	it("полночь — 00:00, не 24:00", () => {
		expect(formatTime(new Date(Date.UTC(2026, 0, 5, 0, 0)), "UTC")).toBe("00:00");
	});

	it("не-UTC зона со сдвигом часов", () => {
		expect(formatTime(instant, "Europe/Moscow")).toBe("10:09");
	});
});

describe("formatWeekday", () => {
	it("английский день недели в UTC", () => {
		expect(formatWeekday(instant, "UTC")).toBe("Monday");
	});

	it("день недели меняется на границе суток таймзоны", () => {
		expect(formatWeekday(lateEvening, "UTC")).toBe("Monday");
		expect(formatWeekday(lateEvening, "Europe/Moscow")).toBe("Tuesday");
	});
});
