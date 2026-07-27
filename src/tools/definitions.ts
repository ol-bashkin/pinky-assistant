/**
 * Схемы tools для Claude и привязка к VaultWriter — порт bot/tools/definitions.py.
 * Zod-схемы строят и input_schema для API (z.toJSONSchema), и типы входа
 * хендлеров (design stage-2-vault, §7); enum'ы — из констант (writer'а для записи,
 * TUNABLE_ALIASES для настроек), чтобы схема и валидация не расходились.
 * Описания — на русском: модель видит их в каждом запросе, язык совпадает
 * с языком диалога.
 */

import { z } from "zod";
import { checkWrapDebounce, type WrapGuardDeps } from "../conversation/index.js";
import type { Tool } from "../llm/types.js";
import { type SettingsMutator, TUNABLE_ALIASES } from "../settings-store.js";
import { MEDIA_KINDS, MEDIA_STATUSES, NOTE_FOLDERS, type VaultWriter } from "../vault/writer.js";

const createNoteInput = z.object({
	title: z.string().describe("Заголовок заметки"),
	content: z.string().describe("Markdown-содержимое; ссылки на связанные заметки — [[wikilinks]]"),
	type: z
		.enum(Object.keys(NOTE_FOLDERS) as [string, ...string[]])
		.describe(
			"general — мысль/идея, people — человек, project — проект, topic — тема для развития",
		),
	tags: z.array(z.string()).describe("Теги (опционально)").optional(),
});

const dailyAppendInput = z.object({
	content: z.string().describe("Запись для дневника (markdown)"),
});

const saveMediaInput = z.object({
	title: z.string().describe("Название тайтла (оригинальное или общепринятое)"),
	kind: z.enum(MEDIA_KINDS),
	status: z
		.enum(MEDIA_STATUSES)
		.describe("По умолчанию want («хочу посмотреть/прочитать»)")
		.optional(),
	source_url: z.string().describe("Откуда пришла рекомендация (ссылка)").optional(),
	notes: z.string().describe("Заметки: почему заинтересовало, кто посоветовал").optional(),
});

const updateSettingInput = z.object({
	setting: z
		.enum(TUNABLE_ALIASES)
		.describe(
			"context — сколько последних сообщений помнить (1–100); idle — через сколько тишины сворачивать беседу (например 6h, 90m)",
		),
	value: z.coerce.string().describe("Новое значение: число для context, длительность для idle"),
});

const endConversationInput = z.object({
	reason: z.string().describe("Причина завершения (для лога)").optional(),
});

/**
 * parse с компактной ошибкой: ZodError.message — многострочный JSON issues,
 * а текст исключения уходит модели в tool_result — сворачиваем в одну строку
 * (тот же приём, что у ошибок конфига в src/config.ts).
 */
function parseInput<Schema extends z.ZodType>(schema: Schema, input: unknown): z.infer<Schema> {
	const result = schema.safeParse(input);
	if (!result.success) {
		const details = result.error.issues
			.map((issue) => `${issue.path.join(".") || "(корень)"}: ${issue.message}`)
			.join("; ");
		throw new Error(`Невалидный вход: ${details}`);
	}
	return result.data;
}

/**
 * Инструменты записи и изменения настроек, привязанные к текущему состоянию.
 * Хендлеры валидируют вход parse'ом схемы; ошибка валидации и ошибка writer'а
 * уходят наверх исключением — в is_error их превращает tool-цикл адаптера.
 * `end_conversation` — сигнал о смене темы (design stage-3 §3); не пишет в vault,
 * проверяет гард антидребезга и поднимает флаг сворачивания (интеграция — секция 8).
 * Параметр `endConversationSetup` связывает гард и флаг в один опциональный объект,
 * чтобы частичное подключение было невозможно на уровне типов.
 */
export function buildTools(
	writer: VaultWriter,
	settingsStore: SettingsMutator,
	endConversationSetup?: { guard: WrapGuardDeps; setWrapFlag: () => void },
): Tool[] {
	return [
		{
			name: "create_note",
			description:
				"Создать заметку в vault владельца. Используй, когда просят запомнить " +
				"мысль, человека, проект или тему, достойную отдельной заметки.",
			inputSchema: z.toJSONSchema(createNoteInput),
			handler(input) {
				const args = parseInput(createNoteInput, input);
				const path = writer.createNote(args.title, args.content, args.type, args.tags);
				return `Заметка создана: ${path}`;
			},
		},
		{
			name: "daily_append",
			description:
				"Дописать запись в дневник за сегодня. Для мимолётных мыслей, событий " +
				"дня и всего, что не тянет на отдельную заметку.",
			inputSchema: z.toJSONSchema(dailyAppendInput),
			handler(input) {
				const args = parseInput(dailyAppendInput, input);
				return `Записано в дневник: ${writer.dailyAppend(args.content)}`;
			},
		},
		{
			name: "save_media",
			description:
				"Сохранить тайтл в медиа-журнал (аниме, сериал, книга, манга, фильм). " +
				"Используй, когда владелец упоминает, что хочет посмотреть/читает/посмотрел что-то.",
			inputSchema: z.toJSONSchema(saveMediaInput),
			handler(input) {
				const args = parseInput(saveMediaInput, input);
				const path = writer.saveMedia(
					args.title,
					args.kind,
					args.status ?? "want",
					args.source_url,
					args.notes,
				);
				return `Тайтл сохранён: ${path}`;
			},
		},
		{
			name: "update_setting",
			description:
				"Изменить настройку бота по явной просьбе владельца: context " +
				"(объём рабочей памяти) или idle (через сколько тишины сворачивать беседу).",
			inputSchema: z.toJSONSchema(updateSettingInput),
			handler(input) {
				const args = parseInput(updateSettingInput, input);
				return settingsStore.apply(args.setting, String(args.value));
			},
		},
		{
			name: "end_conversation",
			description:
				"Завершить беседу, когда владелец явно закрыл тему и перешёл к другой. " +
				"НЕ используй на паузу в разговоре или смену подтемы — только на полное завершение.",
			inputSchema: z.toJSONSchema(endConversationInput),
			handler(input) {
				// Валидируем вход (parseInput выпустит ошибку, если невалиден)
				parseInput(endConversationInput, input);
				// Если setup не подключён, это ошибка интеграции (должна быть подключена в секции 8)
				if (!endConversationSetup) {
					return "Ошибка: end_conversation не интегрирована с оркестратором";
				}
				// Гард антидребезга синхронно проверяется (design §3, §5)
				const verdict = checkWrapDebounce(endConversationSetup.guard);
				if (!verdict.allowed) {
					// Отказ гарда — return причину, флаг не поднимаем
					return `Не могу свернуть беседу: ${verdict.reason}`;
				}
				// Гард пропустил — поднимаем флаг и сообщаем модели
				endConversationSetup.setWrapFlag();
				return "Беседа будет свёрнута после моего ответа.";
			},
		},
	];
}
