import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatDate } from "../../src/time.js";
import { initVault, SKELETON_DIRS } from "../../src/vault/init.js";

let dir: string;
let vault: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "pinky-vault-init-"));
	vault = join(dir, "vault");
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("initVault", () => {
	it("создаёт 7 папок скелета, _profile.md и tasks.md", () => {
		initVault(vault, "UTC");
		expect(SKELETON_DIRS).toHaveLength(7);
		for (const name of SKELETON_DIRS) {
			expect(statSync(join(vault, name)).isDirectory()).toBe(true);
		}
		const profile = readFileSync(join(vault, "_profile.md"), "utf8");
		expect(profile).toContain(`created: ${formatDate(new Date(), "UTC")}`);
		expect(profile).toContain("type: profile");
		for (const section of ["# Профиль", "## Кто я", "## Интересы", "## Текущие темы"]) {
			expect(profile).toContain(section);
		}
		expect(readFileSync(join(vault, "tasks.md"), "utf8")).toBe("# Задачи\n");
	});

	it("идемпотентен: существующий _profile.md не перезаписывается", () => {
		initVault(vault, "UTC");
		writeFileSync(join(vault, "_profile.md"), "моё", "utf8");
		initVault(vault, "UTC");
		expect(readFileSync(join(vault, "_profile.md"), "utf8")).toBe("моё");
	});

	it("досоздаёт недостающие папки, не трогая существующие файлы", () => {
		initVault(vault, "UTC");
		rmSync(join(vault, "daily"), { recursive: true });
		writeFileSync(join(vault, "tasks.md"), "# Задачи\n- [ ] дело\n", "utf8");
		initVault(vault, "UTC");
		expect(existsSync(join(vault, "daily"))).toBe(true);
		expect(readFileSync(join(vault, "tasks.md"), "utf8")).toBe("# Задачи\n- [ ] дело\n");
	});
});
