/**
 * Рендер дословного лога беседы — порт bot/conversation/wrapping.py::render_transcript.
 * Таймстемпы в тело лога не попадают: время беседы живёт в имени файла
 * (docs/vault-format.md, раздел conversations/).
 */

/** Реплика беседы в том виде, в каком её отдаёт хранилище. */
export interface TranscriptMessage {
	role: string;
	content: string;
}

const ROLE_LABEL: Readonly<Record<string, string>> = {
	user: "Пользователь",
	assistant: "Ассистент",
};

/**
 * `**Роль:** текст` на реплику, реплики — через пустую строку.
 * Неизвестная роль рендерится своим сырым значением (как в референсе).
 */
export function renderTranscript(messages: readonly TranscriptMessage[]): string {
	return messages.map((m) => `**${ROLE_LABEL[m.role] ?? m.role}:** ${m.content}`).join("\n\n");
}
