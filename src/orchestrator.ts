import type { Settings } from "./config.js";
import { wrapConversation } from "./conversation/index.js";
import type { LLMProvider } from "./llm/types.js";
import { logger } from "./logger.js";
import { reindex } from "./memory/index.js";
import type { MemoryStore } from "./memory/store.js";
import { buildSystemPrompt } from "./prompt.js";
import type { SettingsMutator, SettingsReader } from "./settings-store.js";
import { splitMessage } from "./split.js";
import { buildTools } from "./tools/definitions.js";
import { VaultWriter } from "./vault/writer.js";

const log = logger.child({ module: "orchestrator" });

/** Узкий интерфейс git-синка vault — центр знает только его; тесты подставляют фейк. */
export interface VaultSync {
	commitTurn(message: string): Promise<boolean>;
}

/** Результат turn'а: куски ответа + отложенный хвост (коммит vault, сворачивание). */
export interface TurnResult {
	/** Куски ответа для отправки (пусто — отвечать нечем). */
	chunks: string[];
	/**
	 * Отложенный хвост turn'а: коммит vault и — если модель просигналила конец
	 * беседы — сворачивание. Хендлер вызывает после отправки кусков: ответ не
	 * ждёт ни git, ни выжимку (design stage-2-vault §1, stage-3 §3). Все ошибки
	 * ловит и логирует сам: падение хвоста не трогает доставленный ответ.
	 */
	flush(): Promise<void>;
}

/**
 * Сигнал инструмента `end_conversation`: хендлер поднимает флаг, `flush`
 * читает его после доставки ответа. Объект, а не булева переменная, — чтобы
 * значение читалось на момент flush'а, а не на момент сборки замыкания.
 */
interface EndSignal {
	raised: boolean;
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
		private readonly settingsStore: SettingsReader & SettingsMutator,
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
		// слой 1 отвязан от беседы: последние N сообщений по времени, иначе сразу
		// после сворачивания бот терял бы нить на полуслове (design stage-3, §4)
		const context = this.memory.getRecentMessages(
			this.settingsStore.getEffective("max_context_messages"),
		);
		const system = buildSystemPrompt(this.settings);

		// `end_conversation` только поднимает флаг (гард антидребезга проверяет сам
		// хендлер инструмента); фактическое сворачивание — во flush, после доставки
		// ответа владельцу (design stage-3, §3)
		const endSignal: EndSignal = { raised: false };
		const tools = buildTools(writer, this.settingsStore, {
			guard: { settings: this.settings, memory: this.memory },
			setWrapFlag: () => {
				endSignal.raised = true;
			},
		});
		let response = await this.llm.chat(system, context, tools);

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
			flush: () => this.flush(writer, conversationId, endSignal),
		};
	}

	/**
	 * Отложенный хвост turn'а: сначала коммит записей, затем — по сигналу модели —
	 * сворачивание беседы. Оба шага ловят свои ошибки: ответ владельцу уже
	 * доставлен и от них страдать не должен (design stage-3, §3).
	 */
	private async flush(
		writer: VaultWriter,
		conversationId: number,
		endSignal: EndSignal,
	): Promise<void> {
		await this.commitVault(writer);
		if (!endSignal.raised) {
			return;
		}
		try {
			// свои отказы (пустая беседа, проигранный клейм, падение выжимки)
			// wrapConversation логирует сам; сюда доходят только сбои БД
			await wrapConversation(conversationId, {
				settings: this.settings,
				memory: this.memory,
				llm: this.llm,
				vaultGit: this.vaultGit,
			});
		} catch (err) {
			// беседа осталась кандидатом фонового прохода — потеряна только скорость
			log.error({ err, conversationId }, "deferred conversation wrap failed");
		}
	}

	/** Один коммит на turn; reindex — после commit (порт bot/handlers/messages.py). */
	private async commitVault(writer: VaultWriter): Promise<void> {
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
