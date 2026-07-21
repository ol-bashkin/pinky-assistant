import type { Settings } from "./config.js";
import type { LLMProvider } from "./llm/types.js";
import { logger } from "./logger.js";
import { reindex } from "./memory/index.js";
import type { MemoryStore } from "./memory/store.js";
import { buildSystemPrompt } from "./prompt.js";
import { splitMessage } from "./split.js";
import { buildTools } from "./tools/definitions.js";
import { VaultWriter } from "./vault/writer.js";

const log = logger.child({ module: "orchestrator" });

/** Узкий интерфейс git-синка vault — центр знает только его; тесты подставляют фейк. */
export interface VaultSync {
	commitTurn(message: string): Promise<boolean>;
}

/** Результат turn'а: куски ответа + отложенный коммит vault. */
export interface TurnResult {
	/** Куски ответа для отправки (пусто — отвечать нечем). */
	chunks: string[];
	/**
	 * Коммит-пайплайн vault; хендлер вызывает после отправки кусков — ответ
	 * не ждёт git (design stage-2-vault, §1). Все ошибки ловит и логирует
	 * сам: падение коммита не трогает уже доставленный ответ.
	 */
	flush(): Promise<void>;
}

/**
 * Цикл одного сообщения: контекст → LLM (tool-цикл) → ответ → flush. Центр
 * архитектуры — не знает ни grammY, ни SDK провайдера (docs/architecture.md).
 */
export class Orchestrator {
	constructor(
		private readonly settings: Settings,
		private readonly memory: MemoryStore,
		private readonly llm: LLMProvider,
		private readonly vaultGit: VaultSync,
	) {}

	/**
	 * Ошибки LLM пробрасываются краю; реплика владельца к этому моменту
	 * уже сохранена — контекст не теряется. Файлы, записанные tools до
	 * падения, подберёт `git add -A` следующего turn'а.
	 */
	async handleTurn(text: string): Promise<TurnResult> {
		const conversationId = this.memory.ensureActiveConversation();
		this.memory.saveMessage(conversationId, "user", text);

		// свежий writer на каждый turn: dirty и commit message скоуплены turn'ом по построению
		const writer = new VaultWriter(this.settings.vaultPath, this.settings.timezone);
		const context = this.memory.getContext(conversationId, this.settings.llm.maxContextMessages);
		const system = buildSystemPrompt(this.settings);
		let response = await this.llm.chat(system, context, buildTools(writer));

		if (!response && writer.dirty) {
			response = "✓"; // tools отработали, текста нет — молчать нельзя
		}
		if (response) {
			// владельцу — чистый текст; в историю — с пометкой о записанном, чтобы на
			// следующем turn'е модель видела, что уже сохранила, и не плодила дубли
			const stored = writer.dirty
				? `${response}\n\n[записано: ${writer.actionsSummary()}]`
				: response;
			this.memory.saveMessage(conversationId, "assistant", stored);
		}

		return {
			chunks: response ? splitMessage(response) : [],
			flush: () => this.flush(writer),
		};
	}

	/** Один коммит на turn; reindex — после commit (порт bot/handlers/messages.py). */
	private async flush(writer: VaultWriter): Promise<void> {
		if (!writer.dirty) {
			return;
		}
		try {
			await this.vaultGit.commitTurn(writer.commitMessage());
			reindex(writer.written);
		} catch (err) {
			log.error({ err }, "vault commit pipeline failed");
		}
	}
}
