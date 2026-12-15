/**
 * A restore verifies its staged copy before it lands. A signed ledger checkpoint names the workspace id that the folder
 * path names (the folder after the last `workspaces` segment, or the default id). A restore stages its copy inside the
 * operator workspace, so these restores are run from a folder that names the same id as the backed-up workspace.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { createBackup, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { appendSession, checkpointedWorkspace, checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

vi.setConfig({ testTimeout: 120_000 });
const BACKUP_PASS = "checkpoint-restore-backup-passphrase";
const roots: string[] = [];
const workspaces: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "checkpoint-restore-vault");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", BACKUP_PASS);
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const ws of workspaces.splice(0)) lockVault(ws);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(...parts: string[]): string {
  const base = mkdtempSync(join(tmpdir(), "amc-checkpoint-restore-"));
  roots.push(base);
  const path = join(base, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}

function operatorAt(path: string): string {
  initWorkspace({ workspacePath: path, trustBoundaryMode: "isolated" });
  workspaces.push(path);
  return path;
}

async function backUpAndRestore(source: string, operator: string, target: string) {
  workspaces.push(source);
  const trust = workspaceKeyTrust(source);
  expect(verifyLedgerIntegrity(source, { trust }).errors).toEqual([]);
  const out = folder("out");
  const backup = createBackup({ workspace: source, outFile: join(out, "source.amcbackup") });
  freshHome(roots);
  return restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: target, passphrase: BACKUP_PASS, trust });
}

test("a workspace whose checkpoints name its id restores from its own folder into another path that names that id", async () => {
  const source = await checkpointedWorkspace(roots, folder("workspaces", "alpha"));
  const target = join(folder("workspaces"), "alpha");
  const restored = await backUpAndRestore(source, source, target);
  // The copy carries the checkpoint files, so the staged ledger was compared with them.
  expect(existsSync(join(target, ".amc", "time", "checkpoints", "1.json"))).toBe(true);
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(restored.warnings.filter(warning => warning.startsWith("ledger:"))).toEqual([]);
});

test("a single workspace with checkpoints restores into another plain folder from a plain-folder operator", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const restored = await backUpAndRestore(source, operator, join(folder("restored"), "copy"));
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
});

test("a workspace with no checkpoint restores from its own folder as before", async () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  appendSession(source, "only", ["one"]);
  const restored = await backUpAndRestore(source, source, join(folder("workspaces"), "alpha"));
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
});
