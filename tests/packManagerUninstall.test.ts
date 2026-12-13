/**
 * Removing a pack is a file-system removal confined to the packs folder (T-098): a pack name is never put into a shell
 * command, and a name that resolves outside `.amc/packs` (or to the folder itself) is refused before anything is removed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PackManager } from "../src/packs/packManager.js";
import type { PackRegistryConfig } from "../src/packs/packTypes.js";

const config: PackRegistryConfig = { defaultRegistry: "https://registry.amc.example.com", registries: [], cache: { ttl: 3600, maxSize: 100 } };

let root: string;
let workspace: string;
let packs: string;

function lock(packages: Record<string, { dependencies?: Record<string, string> }>): void {
  const entries = Object.fromEntries(Object.entries(packages).map(([name, extra]) => [name, { version: "1.0.0", resolved: "local", integrity: "x", ...extra }]));
  writeFileSync(join(workspace, ".amc", "pack-lock.json"), JSON.stringify({ lockfileVersion: 1, packages: entries, dependencies: {} }));
}

const lockedNames = (): string[] => Object.keys(JSON.parse(readFileSync(join(workspace, ".amc", "pack-lock.json"), "utf8")).packages);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "amc-pack-uninstall-"));
  workspace = join(root, "workspace");
  mkdirSync(workspace);
  packs = join(workspace, ".amc", "packs");
  mkdirSync(join(packs, "other"), { recursive: true });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("PackManager.uninstall", () => {
  it("removes a pack whose name holds shell characters without running anything, and only that pack's folder", async () => {
    const marker = join(root, "shell-ran");
    const name = `evil"; touch "${marker}`;
    mkdirSync(join(packs, name), { recursive: true });
    lock({ [name]: {}, other: {} });
    await new PackManager(workspace, config).uninstall(name);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(join(packs, name))).toBe(false);
    expect(existsSync(join(packs, "other"))).toBe(true);
    expect(lockedNames()).toEqual(["other"]);
  });

  it("refuses a name that escapes the packs folder and removes nothing", async () => {
    mkdirSync(join(workspace, "victim"));
    lock({ "../../victim": {} });
    await expect(new PackManager(workspace, config).uninstall("../../victim")).rejects.toThrow(/escapes the packs folder/);
    expect(existsSync(join(workspace, "victim"))).toBe(true);
    expect(lockedNames()).toEqual(["../../victim"]);
  });

  it("refuses the packs folder itself", async () => {
    lock({ ".": {} });
    await expect(new PackManager(workspace, config).uninstall(".")).rejects.toThrow(/escapes the packs folder/);
    expect(existsSync(join(packs, "other"))).toBe(true);
  });

  it("refuses a name that leaves the packs folder through a linked folder", async () => {
    mkdirSync(join(root, "outside", "inner"), { recursive: true });
    symlinkSync(join(root, "outside"), join(packs, "link"));
    lock({ "link/inner": {} });
    await expect(new PackManager(workspace, config).uninstall("link/inner")).rejects.toThrow(/escapes the packs folder/);
    expect(existsSync(join(root, "outside", "inner"))).toBe(true);
  });

  it("checks every dependent before the first removal", async () => {
    mkdirSync(join(packs, "base"));
    mkdirSync(join(workspace, "victim"));
    lock({ base: {}, "../../victim": { dependencies: { base: "1.0.0" } } });
    await expect(new PackManager(workspace, config).uninstall("base", { removeDependents: true })).rejects.toThrow(/escapes the packs folder/);
    expect(existsSync(join(packs, "base"))).toBe(true);
    expect(existsSync(join(workspace, "victim"))).toBe(true);
  });

  it("removes a pack and its dependents inside the packs folder", async () => {
    mkdirSync(join(packs, "base"));
    mkdirSync(join(packs, "child"));
    lock({ base: {}, child: { dependencies: { base: "1.0.0" } }, other: {} });
    await new PackManager(workspace, config).uninstall("base", { removeDependents: true });
    expect(existsSync(join(packs, "base"))).toBe(false);
    expect(existsSync(join(packs, "child"))).toBe(false);
    expect(lockedNames()).toEqual(["other"]);
  });
});
