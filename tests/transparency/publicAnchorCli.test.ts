/**
 * T-107: the compiled CLI's text output names the public log anchor state on each score and verify surface that prints a
 * summary: `verify all`, `run --score-only` and `quickscore --auto`.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { initWorkspace } from "../../src/workspace.js";

vi.setConfig({ testTimeout: 300_000 });
const CLI = join(process.cwd(), "dist", "cli.js");
let root = "", workspace = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "amc-anchor-cli-"));
  workspace = join(root, "ws");
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "anchor-cli-fixture-passphrase");
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function amc(...args: string[]): string {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd: workspace, encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1" } });
  return `${result.stdout}\n${result.stderr}`;
}

describe("the public log anchor line in CLI text output", () => {
  test("verify all prints the check and its line", () => {
    const out = amc("verify", "all");
    expect(out).toContain("- public-anchor: NOT_CONFIGURED");
    expect(out).toContain("Public log anchor: none (unanchored)");
  });

  test("run --score-only prints the line with its summary", () => {
    expect(amc("run", "--score-only")).toContain("Public log anchor: none (unanchored)");
  });

  test("quickscore --auto prints the line with its summary", () => {
    expect(amc("quickscore", "--auto")).toContain("Public log anchor: none (unanchored)");
  });
});
