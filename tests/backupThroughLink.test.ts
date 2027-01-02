/**
 * A folder that a link leads to has two paths, and the two can give it two workspace names. Its keys work under one of
 * them. A backup and Studio take the path the keys were made for, whichever of the two a person typed.
 */
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadStudioRuntimeConfig } from "../src/config/loadConfig.js";
import { workspacePathForKeys } from "../src/keys/keyRevocations.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { createBackup, createBackupAsync, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { lockVault } from "../src/vault/vault.js";
import { appendSession, checkpointedWorkspace, checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

vi.setConfig({ testTimeout: 120_000 });
const PASS = "backup-through-link-passphrase";
const roots: string[] = [];
const workspaces: string[] = [];
beforeEach(() => {
  freshHome(roots);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "backup-through-link-vault");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", PASS);
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const workspace of workspaces.splice(0)) lockVault(workspace);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function folder(...parts: string[]): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "amc-backup-link-")));
  roots.push(base);
  const path = join(base, ...parts);
  mkdirSync(path, { recursive: true });
  return path;
}

/** A link at <tmp>/<parts...>/<name> to `target`. */
function link(target: string, name: string, ...parts: string[]): string {
  const path = join(folder(...parts), name);
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
  return path;
}

async function restoreInto(target: string, backupFile: string, operator: string, trusted: string): Promise<void> {
  const trust = workspaceKeyTrust(trusted);
  freshHome(roots);
  const restored = await restoreBackup({ workspace: operator, backupFile, toDir: target, passphrase: PASS, trust });
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(verifyLedgerIntegrity(target).errors).toEqual([]);
}

test("a workspace made at its real place and opened through a link that gives another name is backed up and restored", async () => {
  const place = checkpointWorkspace(roots, folder("volume", "data"));
  appendSession(place, "work", ["one"]);
  const typed = link(place, "proj", "workspaces");
  workspaces.push(place, typed);
  expect(loadStudioRuntimeConfig({}, { workspaceDir: typed }).workspaceDir).toBe(place);
  const backup = await createBackupAsync({ workspace: typed, outFile: join(folder("out"), "a.amcbackup") });
  await restoreInto(join(folder("restored"), "copy"), backup.outFile, typed, place);
});

test("a workspace whose real place is under workspaces/ and that is opened through a plain link is backed up", async () => {
  const place = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  appendSession(place, "work", ["one"]);
  const typed = link(place, "project", "home");
  workspaces.push(place, typed);
  expect(loadStudioRuntimeConfig({ AMC_WORKSPACE_DIR: typed }).workspaceDir).toBe(place);
  const backup = createBackup({ workspace: typed, outFile: join(folder("out"), "b.amcbackup") });
  await restoreInto(join(folder("workspaces"), "alpha"), backup.outFile, typed, place);
});

test("a workspace made through a link is backed up through that link, by the same workspace", async () => {
  const typed = link(folder("volume", "data"), "proj", "workspaces");
  await checkpointedWorkspace(roots, typed);
  workspaces.push(typed);
  expect(verifyLedgerIntegrity(typed).errors).toEqual([]);
  expect(loadStudioRuntimeConfig({}, { workspaceDir: typed }).workspaceDir).toBe(typed);
  const sync = createBackup({ workspace: typed, outFile: join(folder("out"), "c.amcbackup") });
  const backup = await createBackupAsync({ workspace: typed, outFile: join(folder("out"), "d.amcbackup") });
  expect(sync.backupId).not.toBe(backup.backupId);
  expect(readdirSync(typed).filter(name => name.startsWith(".amc-backup-scratch-"))).toEqual([]);
  await restoreInto(join(folder("workspaces"), "proj"), backup.outFile, typed, typed);
});

test("a link that gives no other name, and a path that does not exist, stay as typed", () => {
  const place = checkpointWorkspace(roots, folder("volume", "data"));
  workspaces.push(place);
  const typed = link(place, "project", "home");
  expect(workspacePathForKeys(typed)).toBe(typed);
  expect(workspacePathForKeys(join(place, "missing"))).toBe(join(place, "missing"));
});
