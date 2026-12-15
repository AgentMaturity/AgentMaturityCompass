/**
 * A restore verifies its staged copy before it lands. A signed ledger checkpoint names the workspace id that the folder
 * path names (the folder after the last `workspaces` segment, or the default id). The destination owns this ID,
 * independent of the operator folder. Offline inspection checks the original path supplied by the operator.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { createBackup, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { otherAnchoredPaths } from "../src/session/ledgerHeadPaths.js";
import { readPathIdentity, readStoreHead } from "../src/session/ledgerHeadAnchor.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { appendSession, checkpointedWorkspace, checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { pinnedTrust, workspaceKeyTrust } from "./helpers/trustContext.js";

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
  // The original operator has just signed the deletion admission at the source, so its record must survive.
  const checked = verifyLedgerIntegrity(target, { trust: workspaceKeyTrust(source), headAnchor: true });
  expect(otherAnchoredPaths(target)).toEqual([expect.objectContaining({ path: realpathSync.native(source), hasStore: true })]);
  expect(checked.headAnchor).toMatchObject({ checked: false, status: "copy" });
});

test("a single workspace with checkpoints restores into another plain folder from a plain-folder operator", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const target = join(folder("restored"), "copy");
  const restored = await backUpAndRestore(source, operator, target);
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(restored.trusted, restored.warnings.join(", ")).toBe(true);
  const checked = verifyLedgerIntegrity(target, { trust: workspaceKeyTrust(source), headAnchor: true });
  expect(otherAnchoredPaths(target)).toEqual([]);
  expect(checked.headAnchor).toMatchObject({ checked: true, status: "matched", position: readStoreHead(target, "sqlite").count });
});

test("a workspace with no checkpoint restores from its own folder as before", async () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  appendSession(source, "only", ["one"]);
  const restored = await backUpAndRestore(source, source, join(folder("workspaces"), "alpha"));
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
});

test("recovery at the original path never lowers the last evidence position the machine observed", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const trust = workspaceKeyTrust(source);
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "earlier.amcbackup") });
  appendSession(source, "newer", ["later", "still later", "last", "final"]);
  const before = readStoreHead(source, "sqlite");
  lockVault(source);
  renameSync(source, join(folder("archive"), "original"));
  await restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: source, passphrase: BACKUP_PASS, trust });
  const checked = verifyLedgerIntegrity(source, { trust, headAnchor: true });
  expect(checked.headAnchor).toMatchObject({ checked: true, status: "store-shorter", position: before.count });
  expect(otherAnchoredPaths(source)).toEqual([]);
});

test("an offline inspection creates no head for the copy or its scratch directory", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  workspaces.push(source);
  const operator = operatorAt(folder("operator"));
  const target = join(folder("recovery"), "offline");
  const trust = workspaceKeyTrust(source);
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "archive.amcbackup") });
  freshHome(roots);
  const restored = await restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: target, passphrase: BACKUP_PASS, trust, inspectionSource: source });
  expect(restored.trusted).toBe(false);
  expect(readPathIdentity(target)).toBeNull();
  expect(otherAnchoredPaths(target)).toEqual([]);
});

test("allowing unpinned material does not create a trusted local reference point", async () => {
  const source = checkpointWorkspace(roots, folder("source"));
  workspaces.push(source);
  appendSession(source, "first", ["original"]);
  const operator = operatorAt(folder("operator"));
  const target = join(folder("recovery"), "unchecked");
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "archive.amcbackup") });
  freshHome(roots);
  const restore = await restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: target,
    passphrase: BACKUP_PASS, trust: pinnedTrust([], { allowUnpinned: true }) });
  expect(restore.report.trusted).toBe(false);
  expect(readPathIdentity(target)).toBeNull();
  expect(otherAnchoredPaths(target)).toEqual([]);
});

test("a signed checkpoint from another workspace ID stops publication even if the operator's ID matches", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const target = join(folder("workspaces"), "alpha");
  await expect(backUpAndRestore(source, operator, target)).rejects.toThrow(/workspace (?:mismatch|id)/i);
  expect(existsSync(target)).toBe(false);
  expect(readPathIdentity(target)).toBeNull();
  expect(otherAnchoredPaths(source)).toEqual([]);
});

test("a plain recovery operator can restore signed records to their correct named workspace", async () => {
  const source = await checkpointedWorkspace(roots, folder("workspaces", "alpha"));
  const operator = operatorAt(folder("operator"));
  const target = join(folder("workspaces"), "alpha");
  const restored = await backUpAndRestore(source, operator, target);
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  const checked = verifyLedgerIntegrity(target, { trust: workspaceKeyTrust(source), headAnchor: true });
  expect(checked).toMatchObject({ ok: true, headAnchor: { checked: true, status: "matched" } });
});
