import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { distrustEntry } from "./trustFixtures.js";

const shipped = vi.hoisted(() => ({ text: "" }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const readFileSync = ((path: unknown, ...rest: unknown[]) => /[\\/]trust[\\/]amc-distrust\.json$/.test(String(path)) && shipped.text
    ? shipped.text
    : (actual.readFileSync as (...args: unknown[]) => unknown)(path, ...rest)) as typeof actual.readFileSync;
  return { ...actual, default: { ...actual, readFileSync }, readFileSync };
});
const { readFileSync, readdirSync } = await import("node:fs");
const { trustFromFlags } = await import("../../src/cli-trust-flags.js");
const { initPluginRegistry, verifyPluginRegistry } = await import("../../src/plugins/pluginRegistry.js");
const { verdictExitCode } = await import("../../src/trust/index.js");

/**
 * P0-09 verify surfaces: the inventory, the CLI registrations and the handlers agree that portable verifiers take the
 * operator's pins, and that no handler builds a verdict from the workspace's own keys.
 */
const roots: string[] = [];
afterEach(() => { shipped.text = ""; });
afterAll(() => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });

const PR3_COMMANDS = [
  "audit binder verify", "bench verify", "benchmark verify", "backup verify", "plugin verify", "plugin registry verify",
  "prompt pack verify", "federate verify-bundle"
];

function inventoryRows(): Array<{ command: string; kind: string; pinning: string }> {
  return readFileSync(resolve("docs/security/verifier-inventory.md"), "utf8").split("\n")
    .filter(line => line.startsWith("| `amc "))
    .map(line => line.split(" | ").map(cell => cell.replace(/^\|\s*|\s*\|$/g, "").trim()))
    .map(cells => ({ command: cells[0]!.replace(/^`amc |`$/g, ""), kind: cells[2]!, pinning: cells[3]! }));
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory()
    ? sourceFiles(join(directory, entry.name))
    : /\.(ts|js)$/.test(entry.name) ? [join(directory, entry.name)] : []);
}

describe("verify surfaces (P0-09)", () => {
  it("lists every registered verify path once with a reviewed class and pinning rule", () => {
    const current = spawnSync(process.execPath, [resolve("dist/cli.js"), "commands", "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    expect(current.status, current.stderr).toBe(0);
    const paths = (JSON.parse(current.stdout).commands as Array<{ path: string }>).map(item => item.path)
      .filter(path => /(^|[ -])verify($|[ -])/.test(path));
    const rows = inventoryRows();
    expect(rows.map(row => row.command).sort()).toEqual(paths.sort());
    for (const row of rows) {
      expect(["workspace self-check", "portable artifact", "pinned export", "local diagnostic"]).toContain(row.kind);
      expect(row.pinning.trim().length).toBeGreaterThan(10);
    }
  }, 90_000);
  it("lists every PR 3 command as a wired portable verifier", () => {
    const rows = new Map(inventoryRows().map(row => [row.command, row]));
    for (const command of PR3_COMMANDS) {
      expect(rows.get(command), command).toMatchObject({ kind: "portable artifact" });
      expect(rows.get(command)?.pinning, command).toMatch(/^Wired \(PR 3/);
    }
    const unreviewed = inventoryRows().filter(row => /not yet reviewed|^PR 3 \(/.test(row.pinning));
    expect(unreviewed.map(row => row.command)).toEqual([]);
  });

  it("registers --trust-list on every portable command (P0-09 step 10, the last ten wired by P0-51)", () => {
    // Step 10 puts the flags on every portable verify command. P0-09 left ten open; P0-51 wired them. The list must
    // shrink, never grow, and is now empty.
    const open: string[] = [];
    const portable = inventoryRows().filter(row => row.kind === "portable artifact").map(row => row.command);
    expect(portable.length).toBeGreaterThanOrEqual(24);
    const missing = portable.filter(command => {
      const help = spawnSync(process.execPath, [resolve("dist/cli.js"), ...command.split(" "), "--help"], { encoding: "utf8", timeout: 60_000 });
      expect(help.status, command).toBe(0);
      return !(help.stdout.includes("--trust-list") && help.stdout.includes("--allow-unpinned"));
    });
    expect(missing.sort()).toEqual(open);
    const wired = inventoryRows().filter(row => row.pinning.startsWith("Wired") && row.kind === "portable artifact");
    expect(wired.filter(row => open.includes(row.command))).toEqual([]);
  }, 300_000);

  it("never imports workspaceSelfTrust into a CLI or API handler", () => {
    const handler = /(^src\/cli[^/]*\.ts$)|(Cli\.ts$)|(^src\/api\/)|(Router\.ts$)|(^src\/studio\/studioServer\.ts$)/;
    const offenders = sourceFiles(resolve("src")).map(file => file.slice(resolve(".").length + 1).replace(/\\/g, "/"))
      .filter(file => handler.test(file) && readFileSync(resolve(file), "utf8").includes("workspaceSelfTrust"));
    expect(offenders).toEqual([]);
  });

  it("refuses a key in an injected built-in distrust entry even with --pubkey", () => {
    const dir = mkdtempSync(join(tmpdir(), "amc-surface-registry-"));
    roots.push(dir);
    const registry = initPluginRegistry({ dir });
    shipped.text = JSON.stringify({ distrust: [distrustEntry(registry.fingerprint, { reason: "exposed-in-public-history", source: "amc-project" })] });
    for (const allowUnpinned of [false, true]) {
      const trust = trustFromFlags({ pubkey: registry.pubPath, allowUnpinned }, ["artifact-seal"]);
      const out = verifyPluginRegistry(dir, trust);
      expect(out.ok).toBe(false);
      expect(out.report.issuerAdmission.signatures[0]).toMatchObject({ status: "distrusted", keyId: registry.fingerprint });
      expect(verdictExitCode(out.report)).toBe(1);
    }
  });
});
