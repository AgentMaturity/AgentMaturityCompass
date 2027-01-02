import { pinWorkspaceMonitor } from "./helpers/trustContext.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { runDiagnostic } from "../src/diagnostic/runner.js";
import { lockVault } from "../src/vault/vault.js";

// `--run` is required, and `--run latest` names the newest run.
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); } });

describe("amc bundle export as the page Commands by job shows it", () => {
  test("the documented command names a run, and --run latest exports the newest run", async () => {
    const shown = readFileSync(resolve("docs/COMMANDS_BY_JOB.md"), "utf8").split("\n").filter((row) => row.startsWith("amc bundle export"));
    expect(shown.length).toBeGreaterThan(0);
    for (const line of shown) expect(line).toContain("--run ");

    const passphrase = "synthetic-bundle-export-latest";
    const root = mkdtempSync(join(tmpdir(), "amc-bundle-latest-"));
    roots.push(root);
    const previous = process.env.AMC_VAULT_PASSPHRASE;
    process.env.AMC_VAULT_PASSPHRASE = passphrase;
    try {
      initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
      pinWorkspaceMonitor(root); // the operator pins the monitor key recorded at creation
      await runDiagnostic({ workspace: root, window: "14d", targetName: "default", claimMode: "auto" });
    } finally { if (previous === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = previous; }
    const run = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"),
      "bundle", "export", "--run", "latest", "--out", "evidence.amcbundle"],
      { cwd: root, env: { ...process.env, NO_COLOR: "1", HOME: root, AMC_VAULT_PASSPHRASE: passphrase }, encoding: "utf8", timeout: 120_000 });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(`${run.stdout}${run.stderr}`).not.toContain("ENOENT");
    expect(existsSync(join(root, "evidence.amcbundle"))).toBe(true);
  }, 180_000);
});
