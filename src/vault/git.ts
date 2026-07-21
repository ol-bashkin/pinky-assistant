/**
 * Git-операции vault — порт bot/vault/git.py. Системный git через
 * промисифицированный execFile, cwd = vault, identity через `-c`;
 * stdout+stderr склеиваются в одну строку для логов. Все операции — под
 * общим промис-локом (design stage-2-vault, §5): он сериализует
 * turn-пайплайн и фоновый pull.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { logger } from "../logger.js";

const log = logger.child({ module: "vault" });

const SSH_KEY = "/ssh/deploy_key";

const execFileAsync = promisify(execFile);

export class GitError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GitError";
	}
}

interface GitResult {
	rc: number;
	text: string;
}

function buildEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	if (existsSync(SSH_KEY)) {
		env.GIT_SSH_COMMAND = `ssh -i ${SSH_KEY} -o IdentitiesOnly=yes -o UserKnownHostsFile=/ssh/known_hosts`;
	}
	return env;
}

/** Git-операции vault. Лок сериализует turn-пайплайн и фоновый pull. */
export class VaultGit {
	private readonly config: string[];
	private readonly env: NodeJS.ProcessEnv;
	private lock: Promise<void> = Promise.resolve();
	private noRemoteLogged = false;

	constructor(
		private readonly vault: string,
		botName: string,
	) {
		this.config = ["-c", `user.name=${botName}`, "-c", "user.email=bot@pinky.local"];
		this.env = buildEnv();
	}

	/** Промис-чейн вместо пакета async-mutex (design §5); ошибка op цепочку не рвёт. */
	private withLock<T>(op: () => Promise<T>): Promise<T> {
		const result = this.lock.then(op);
		this.lock = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	private async run(args: string[], check = true): Promise<GitResult> {
		let rc = 0;
		let stdout = "";
		let stderr = "";
		try {
			({ stdout, stderr } = await execFileAsync("git", [...this.config, ...args], {
				cwd: this.vault,
				env: this.env,
			}));
		} catch (err) {
			const e = err as { code?: unknown; stdout?: unknown; stderr?: unknown };
			if (typeof e.code !== "number") {
				throw err; // git не запустился (ENOENT и т.п.) — это не ненулевой exit code
			}
			rc = e.code;
			stdout = typeof e.stdout === "string" ? e.stdout : "";
			stderr = typeof e.stderr === "string" ? e.stderr : "";
		}
		const text = [stdout.trim(), stderr.trim()].filter(Boolean).join("\n");
		if (check && rc !== 0) {
			throw new GitError(`git ${args.join(" ")} failed (${rc}): ${text}`);
		}
		return { rc, text };
	}

	async ensureRepo(): Promise<void> {
		return this.withLock(async () => {
			if (existsSync(join(this.vault, ".git"))) {
				return;
			}
			await this.run(["init"]);
			await this.run(["add", "-A"]);
			await this.run(["commit", "-m", "vault: initial skeleton"]);
		});
	}

	/** add -A → commit → pull --rebase → push. True — коммит создан. */
	async commitTurn(message: string): Promise<boolean> {
		return this.withLock(async () => {
			await this.run(["add", "-A"]);
			const { rc } = await this.run(["commit", "-m", message], false);
			const committed = rc === 0;
			if (!committed) {
				log.info(`vault: nothing to commit (${message})`);
			}
			await this.sync();
			return committed;
		});
	}

	/** Фоновый pull правок из Obsidian; без remote — тишина. */
	async pull(): Promise<void> {
		return this.withLock(async () => {
			if (!(await this.checkRemote())) {
				return;
			}
			await this.pullRebase(await this.currentBranch());
		});
	}

	private async currentBranch(): Promise<string> {
		const { text } = await this.run(["rev-parse", "--abbrev-ref", "HEAD"]);
		return text;
	}

	private async checkRemote(): Promise<boolean> {
		const { rc } = await this.run(["remote", "get-url", "origin"], false);
		if (rc === 0) {
			return true;
		}
		if (!this.noRemoteLogged) {
			log.info("vault has no remote — pull/push skipped (Gitea: см. docs/deploy.md)");
			this.noRemoteLogged = true;
		}
		return false;
	}

	/** True — можно пушить (включая «удалённой ветки ещё нет»). */
	private async pullRebase(branch: string): Promise<boolean> {
		const probe = await this.run(["ls-remote", "--exit-code", "--heads", "origin", branch], false);
		if (probe.rc !== 0) {
			return true; // ветки на remote ещё нет — наш push её создаст
		}
		const { rc, text } = await this.run(["pull", "--rebase", "origin", branch], false);
		if (rc !== 0) {
			await this.run(["rebase", "--abort"], false);
			log.error(`vault pull --rebase failed, rebase aborted: ${text}`);
			return false;
		}
		return true;
	}

	/** pull --rebase → push; ошибки в лог, бот живёт. Вызывать под локом. */
	private async sync(): Promise<void> {
		if (!(await this.checkRemote())) {
			return;
		}
		const branch = await this.currentBranch();
		if (!(await this.pullRebase(branch))) {
			return; // push отложен до следующей записи
		}
		const { rc, text } = await this.run(["push", "-u", "origin", branch], false);
		if (rc !== 0) {
			log.error(`vault push failed: ${text}`);
		}
	}
}

/**
 * Фоновая таска: подтягивает правки из Obsidian — рекурсивный setTimeout
 * (design §5, croner не тащим до этапа 3). Ошибки итерации в лог, цикл живёт;
 * unref — чтобы таймер не держал процесс при завершении.
 */
export function periodicPull(vaultGit: VaultGit, intervalSeconds: number): void {
	setTimeout(() => {
		vaultGit
			.pull()
			.catch((err: unknown) => log.error({ err }, "background vault pull failed"))
			.finally(() => periodicPull(vaultGit, intervalSeconds));
	}, intervalSeconds * 1000).unref();
}
