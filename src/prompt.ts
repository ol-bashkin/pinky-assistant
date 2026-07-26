import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Settings } from "./config.js";
import { formatDate, formatTime, formatWeekday } from "./time.js";

// Дисциплина работы с инструментами записи. Живёт в коде, а не в personality.md:
// это не характер бота (его настраивает владелец), а инвариант, который должен
// действовать в любом инстансе и не теряться при кастомизации. Ссылается на
// маркер «[записано: …]», который оркестратор дописывает в историю.
// Текст — из bot/prompt.py дословно.
const TOOL_USAGE_RULES =
	"Как работать с записью (create_note, daily_append, save_media): сохраняй " +
	"что-либо только когда владелец явно просит запомнить/записать или явно " +
	"делится тем, что стоит сохранить отдельно. Короткие реплики-реакции и " +
	"подтверждения («ага», «отлично», «спасибо», «вот теперь точно не потеряется») " +
	"— это часть разговора, а не команда что-то записать. Если в твоих прошлых " +
	"ответах уже есть пометка «[записано: …]» про эту мысль — не сохраняй её " +
	"повторно, просто продолжай беседу.\n\n" +
	"end_conversation — инструмент явного завершения беседы (НЕ в питон-версии, " +
	"это триггер «явная смена темы» из docs/spec.md). Вызывай его, только когда " +
	"владелец чётко закрыл тему и перешёл к совершенно другому. НЕ вызывай на " +
	"паузу, молчание или на смену подтемы внутри одного разговора — иначе беседа " +
	"режется без причины. Если сигнал отклонен гардом (минимальный интервал между " +
	"сворачиваниями), модель скажет причину в tool_result — не повторяй попытку.";

/**
 * personality + текущая дата + _profile.md (если есть и непустой) + правила tools.
 * Порядок — design stage-2-vault §9; правила последним блоком (recency).
 * `_profile.md` читается на каждый turn — правки из Obsidian действуют немедленно.
 */
export function buildSystemPrompt(settings: Settings): string {
	const now = new Date();
	const { timezone } = settings;
	const dateLine = `Сейчас ${formatDate(now, timezone)} ${formatTime(now, timezone)}, ${formatWeekday(now, timezone)}.`;

	const parts = [settings.personality, dateLine];
	const profilePath = join(settings.vaultPath, "_profile.md");
	if (existsSync(profilePath)) {
		const profile = readFileSync(profilePath, "utf8").trim();
		if (profile) {
			parts.push(`Профиль владельца:\n${profile}`);
		}
	}
	parts.push(TOOL_USAGE_RULES); // в конце — для лучшего следования (recency)
	return parts.filter((p) => p).join("\n\n");
}
