/**
 * VaultGit на реальном git (docs/dev.md: vault-операции не мокаем) —
 * порт tests/integration/test_vault_git.py. Remote — локальный bare-репо
 * в temp-каталоге. Логгер замокан, чтобы проверить однократность
 * «vault has no remote».
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { logger } from "../../src/logger.js";
import { VaultGit } from "../../src/vault/git.js";

vi.mock("../../src/logger.js", () => {
	const log = {
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
		debug: vi.fn(),
		child: vi.fn(),
	};
	log.child.mockReturnValue(log);
	return { logger: log };
});

// много git-спавнов на тест — на Windows дефолтных 5 секунд может не хватить
vi.setConfig({ testTimeout: 30_000 });

const infoMock = logger.info as unknown as Mock;
const errorMock = logger.error as unknown as Mock;

let dir: string;
let vault: string;

/** Аналог питоньего helper'а: git с тестовой identity, упавшая команда — ошибка. */
function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@t", ...args], {
		cwd,
		encoding: "utf8",
	}).trim();
}

/** Фикстура vault_with_remote: init + seed-коммит + origin на локальный bare-репо. */
function setupRemote(): string {
	const remote = join(dir, "remote.git");
	execFileSync("git", ["init", "--bare", "--initial-branch=main", remote], { encoding: "utf8" });
	git(vault, "init", "--initial-branch=main");
	git(vault, "add", "-A");
	git(vault, "commit", "-m", "seed");
	git(vault, "remote", "add", "origin", remote);
	return remote;
}

function cloneRemote(remote: string): string {
	const clone = join(dir, "clone");
	execFileSync("git", ["clone", remote, clone], { encoding: "utf8" });
	return clone;
}

beforeEach(() => {
	vi.clearAllMocks();
	dir = mkdtempSync(join(tmpdir(), "pinky-vault-git-"));
	vault = join(dir, "vault");
	mkdirSync(vault);
	writeFileSync(join(vault, "seed.md"), "seed", "utf8");
});

afterEach(() => {
	// git-объекты на Windows read-only; rm с ретраями их дочищает
	rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe("VaultGit.ensureRepo", () => {
	it("инициализирует репо и коммитит скелет", async () => {
		const vg = new VaultGit(vault, "Pinky");
		await vg.ensureRepo();
		expect(git(vault, "rev-parse", "--is-inside-work-tree")).toBe("true");
		expect(git(vault, "log", "--oneline")).toContain("vault: initial");
	});

	it("noop на существующем репо", async () => {
		setupRemote();
		await new VaultGit(vault, "Pinky").ensureRepo();
		expect(git(vault, "log", "--oneline").split("\n")).toHaveLength(1); // остался один коммит
	});
});

describe("VaultGit.commitTurn", () => {
	it("без remote не падает и логирует «no remote» один раз", async () => {
		const vg = new VaultGit(vault, "Pinky");
		await vg.ensureRepo();
		writeFileSync(join(vault, "note.md"), "x", "utf8");
		expect(await vg.commitTurn("add note: x")).toBe(true);
		expect(git(vault, "log", "--oneline")).toContain("add note: x");

		writeFileSync(join(vault, "note2.md"), "y", "utf8");
		expect(await vg.commitTurn("add note: y")).toBe(true);

		const noRemote = infoMock.mock.calls.filter((call: unknown[]) =>
			call.some((arg) => typeof arg === "string" && arg.includes("no remote")),
		);
		expect(noRemote).toHaveLength(1);
	});

	it("nothing to commit → false", async () => {
		setupRemote();
		expect(await new VaultGit(vault, "Pinky").commitTurn("empty")).toBe(false);
	});

	it("пушит коммит на remote", async () => {
		const remote = setupRemote();
		const vg = new VaultGit(vault, "Pinky");
		writeFileSync(join(vault, "note.md"), "x", "utf8");
		await vg.commitTurn("add note: x");
		expect(git(remote, "log", "--oneline", "--all")).toContain("add note: x");
	});

	it("remote-ahead ребейзится", async () => {
		const remote = setupRemote();
		const vg = new VaultGit(vault, "Pinky");
		writeFileSync(join(vault, "a.md"), "a", "utf8");
		await vg.commitTurn("first"); // создаёт ветку на remote

		const clone = cloneRemote(remote);
		writeFileSync(join(clone, "obsidian.md"), "из Obsidian", "utf8");
		git(clone, "add", "-A");
		git(clone, "commit", "-m", "edit from obsidian");
		git(clone, "push");

		writeFileSync(join(vault, "b.md"), "b", "utf8");
		await vg.commitTurn("second");

		const log = git(vault, "log", "--oneline");
		expect(log).toContain("edit from obsidian");
		expect(log).toContain("second");
		expect(existsSync(join(vault, "obsidian.md"))).toBe(true);
	});

	it("конфликт → rebase --abort, локальный коммит цел", async () => {
		const remote = setupRemote();
		const vg = new VaultGit(vault, "Pinky");
		writeFileSync(join(vault, "x.md"), "base", "utf8");
		await vg.commitTurn("base");

		const clone = cloneRemote(remote);
		writeFileSync(join(clone, "x.md"), "их версия", "utf8");
		git(clone, "add", "-A");
		git(clone, "commit", "-m", "theirs");
		git(clone, "push");

		writeFileSync(join(vault, "x.md"), "наша версия", "utf8");
		await vg.commitTurn("ours"); // rebase конфликтует → abort, без исключений

		expect(git(vault, "status", "--porcelain")).toBe(""); // ребейз не завис, дерево чистое
		expect(git(vault, "log", "--oneline")).toContain("ours");
		const rebaseFailures = errorMock.mock.calls.filter((call: unknown[]) =>
			call.some((arg) => typeof arg === "string" && arg.includes("rebase aborted")),
		);
		expect(rebaseFailures).toHaveLength(1);
	});
});

describe("VaultGit.pull", () => {
	it("приносит правки с remote", async () => {
		const remote = setupRemote();
		const vg = new VaultGit(vault, "Pinky");
		writeFileSync(join(vault, "a.md"), "a", "utf8");
		await vg.commitTurn("first");

		const clone = cloneRemote(remote);
		writeFileSync(join(clone, "new.md"), "new", "utf8");
		git(clone, "add", "-A");
		git(clone, "commit", "-m", "remote new");
		git(clone, "push");

		await vg.pull();
		expect(existsSync(join(vault, "new.md"))).toBe(true);
	});

	it("без remote молчит и не бросает", async () => {
		const vg = new VaultGit(vault, "Pinky");
		await vg.ensureRepo();
		await vg.pull(); // не бросает
		expect(errorMock).not.toHaveBeenCalled();
	});
});
