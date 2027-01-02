/**
 * A restore verifies its staged copy before it lands. A signed ledger checkpoint names the workspace id that the folder
 * path names (the folder after the last `workspaces` segment, or the default id). The destination owns this ID,
 * independent of the operator folder. Offline inspection checks the original path supplied by the operator.
 */
import { existsSync, statSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { openLedger } from "../src/ledger/ledger.js";
import * as contained from "../src/utils/containedFs.js";
import * as audit from "../src/ops/audit.js";
import { verifyControlCheckpoints } from "../src/ops/backup/verifyBackupPayload.js";
import { createBackup, restoreBackup, verifyBackup } from "../src/ops/backup/backupEngine.js";
import { keyRevocationLocation } from "../src/keys/keyRevocations.js";
import * as highWater from "../src/keys/highWater.js";
import { nextRevocationList, publishRevocationList, readAnchoredRevocationList, revocationListSha256 } from "../src/keys/revocationList.js";
import { getSigningKey } from "../src/keys/signingKeys.js";
import { logRevocationSequence } from "../src/keys/anchorLog.js";
import { otherAnchoredPaths } from "../src/session/ledgerHeadPaths.js";
import { headScope, readPathIdentity, readStoreHead } from "../src/session/ledgerHeadAnchor.js";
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
  expect(restored.disposition).toBe("recovered");
  expect(restored.outcomeEventHash).toMatch(/^[a-f0-9]{64}$/);
  const checked = verifyLedgerIntegrity(target, { trust: workspaceKeyTrust(source), headAnchor: true });
  expect(otherAnchoredPaths(target)).toEqual([]);
  expect(checked.headAnchor).toMatchObject({ checked: true, status: "matched", position: readStoreHead(target, "sqlite").count });
});

test.each([true, false])("the restore warns if this machine cannot retain the signed restore position (warning storage %s)", async available => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const target = join(realpathSync.native(folder("restored")), "fresh");
  const record = highWater.recordHighWater;
  const prefix = `ledger-head:sqlite:${headScope(target)}:`;
  const save = contained.writeContained;
  const warning = vi.spyOn(contained, "writeContained").mockImplementation((root, rel, ...args) => {
    if (!available && rel === ".amc/RESTORE_WARNING.txt") throw new Error("No warning storage");
    return save(root, rel, ...args);
  });
  const write = vi.spyOn(highWater, "recordHighWater").mockImplementation((key, ...args) => {
    if (key.startsWith(prefix)) return false;
    return record(key, ...args);
  });
  try {
    const restored = await backUpAndRestore(source, operator, target);
    expect(write.mock.calls.some(([key]) => key.startsWith(prefix))).toBe(true);
    expect(restored.report.trusted).toBe(true);
    expect(restored.trusted).toBe(false);
    expect(restored.ledger).toMatchObject({ ok: false, status: "head-anchor-unavailable" });
    expect(restored.warnings.join(" ")).toMatch(/offline/i);
    expect(restored.disposition).toBe("unverified");
    expect(restored.restoredTo).toBe(realpathSync.native(target));
    if (available) expect(readFileSync(join(target, ".amc/RESTORE_WARNING.txt"), "utf8")).toContain("signed restore position");
    else expect(restored.warnings.join(" ")).toContain("could not save the warning file");
    const ledger = openLedger(operator, { readonly: true });
    try {
      const outcome = ledger.getAllEvents().find(row => row.event_hash === restored.outcomeEventHash);
      const result = JSON.parse(outcome!.payload_inline!);
      expect(result).toMatchObject({ auditType: "BACKUP_RESTORE_RESULT", disposition: "unverified", ledger: "head-anchor-unavailable" });
      const copy = openLedger(target, { readonly: true });
      try {
        const staged = copy.getAllEvents().find(row => row.event_hash === result.stagedEventHash);
        expect(JSON.parse(staged!.payload_inline!)).toMatchObject({ auditType: "BACKUP_RESTORED", phase: "staged" });
      } finally { copy.close(); }
    } finally { ledger.close(); }
    expect(verifyLedgerIntegrity(target, { headAnchor: true }).headAnchor?.checked).toBe(false);
  } finally { write.mockRestore(); warning.mockRestore(); }
});

test("an unavailable signed outcome leaves the recovery location available but never reports service readiness", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  const operator = operatorAt(folder("operator"));
  const target = join(folder("restored"), "audit");
  const append = audit.appendOpsAuditEvent;
  const failed = vi.spyOn(audit, "appendOpsAuditEvent").mockImplementation(event => {
    if (event.auditType === "BACKUP_RESTORE_RESULT") throw new Error("No space for outcome");
    return append(event);
  });
  try {
    const restored = await backUpAndRestore(source, operator, target);
    expect(restored).toMatchObject({ trusted: false, disposition: "unverified", outcomeEventHash: null, restoredTo: realpathSync.native(target) });
    expect(restored.warnings.join(" ")).toContain("could not record the final restore result");
  } finally { failed.mockRestore(); }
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
  const restored = await restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: source, passphrase: BACKUP_PASS, trust });
  expect(restored.report.trusted).toBe(true); // the archive signature alone still checks out
  expect(restored.trusted).toBe(false);
  expect(restored.ledger).toMatchObject({ ok: false, status: "failed" });
  expect(restored.ledger.errors.join(" ")).toContain("position " + before.count);
  expect(readFileSync(join(source, ".amc", "RESTORE_WARNING.txt"), "utf8")).toContain("position " + before.count);
  const checked = verifyLedgerIntegrity(source, { trust, headAnchor: true });
  expect(checked.headAnchor).toMatchObject({ checked: true, status: "store-shorter", position: before.count });
  expect(otherAnchoredPaths(source)).toEqual([]);
});

test("even --force leaves a newer workspace intact when a signed backup would lose observed evidence", async () => {
  const source = await checkpointedWorkspace(roots, folder("source"));
  workspaces.push(source);
  const operator = operatorAt(folder("operator"));
  const trust = workspaceKeyTrust(source);
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "past.amcbackup") });
  appendSession(source, "newer-signed-session", ["later", "later still"]);
  const before = readStoreHead(source, "sqlite");
  lockVault(source);
  await expect(restoreBackup({
    workspace: operator, backupFile: backup.outFile, toDir: source, passphrase: BACKUP_PASS, trust, force: true
  })).rejects.toThrow(/position|evidence history/i);
  expect(readStoreHead(source, "sqlite")).toEqual(before);
  expect(readdirSync(source).some(name => name.startsWith(".amc-pre-restore-"))).toBe(false);
  expect(verifyLedgerIntegrity(source, { trust, headAnchor: true })).toMatchObject({ ok: true, headAnchor: { status: "matched" } });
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

test("backup verify follows the same physical destination as restore for links and relative paths", () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  workspaces.push(source);
  appendSession(source, "only", ["one"]);
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "source.amcbackup") });
  const params = { backupFile: backup.outFile, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(source) };
  const alias = join(folder("linked"), "copy");
  symlinkSync(source, alias, process.platform === "win32" ? "junction" : "dir");
  const wrong = join(folder("workspaces"), "alpha");
  symlinkSync(folder("plain"), wrong, process.platform === "win32" ? "junction" : "dir");
  freshHome(roots);
  expect.soft(verifyBackup({ ...params, checkpointWorkspace: alias }).ok).toBe(true);
  expect.soft(verifyBackup({ ...params, checkpointWorkspace: wrong }).ok).toBe(false);
  const cwd = vi.spyOn(process, "cwd").mockReturnValue(source);
  try {
    expect(verifyBackup({ ...params, checkpointWorkspace: "." }).ok).toBe(true);
  } finally {
    cwd.mockRestore();
  }
});

test("backup refuses a present key list with an unreadable workspace ID at creation and payload verification", () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  workspaces.push(source);
  appendSession(source, "only", ["one"]);
  const rel = keyRevocationLocation(source).rel;
  const bytes = Buffer.from(JSON.stringify({ list: { listId: "keys:invalid/id" } }));
  writeFileSync(join(source, rel), bytes);
  expect(() => createBackup({ workspace: source, outFile: join(folder("out"), "unreadable.amcbackup") }))
    .toThrow(/revocation-list/);
  // Creation already stopped. Exercise the read boundary separately as it
  // would see the bytes from an older archive with a valid outer manifest.
  expect(verifyControlCheckpoints(new Map([[rel, { bytes, mode: 0o600 }]]), source))
    .toEqual(["The workspace ID on the backup's key records could not be read."]);
});

test("a signed key list above 1 MiB still binds an archive without ledger checkpoints to its original workspace ID", () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  workspaces.push(source);
  appendSession(source, "only", ["one"]);
  const location = keyRevocationLocation(source);
  const current = readAnchoredRevocationList(location)!.list;
  const previous = { sequence: current.sequence, sha256: revocationListSha256(current) };
  const rows = Array.from({ length: 280 }, (_, index) => ({
    kind: "key" as const, id: index.toString(16).padStart(64, "0"), revokedAt: new Date().toISOString(),
    reason: "superseded: " + "fixture ".repeat(496)
  }));
  const next = nextRevocationList(location.listId, previous, rows, 0);
  publishRevocationList(location, next, getSigningKey(source, "revocation-list"), logRevocationSequence);
  expect(statSync(join(source, location.rel)).size).toBeGreaterThan(1024 * 1024);
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "source.amcbackup") });
  const params = { backupFile: backup.outFile, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(source) };
  freshHome(roots);
  expect(verifyBackup({ ...params, checkpointWorkspace: source }).ok).toBe(true);
  const wrong = verifyBackup({ ...params, checkpointWorkspace: folder("workspaces", "delta") });
  expect(wrong.ok).toBe(false);
  expect(wrong.errors.join(" ")).toMatch(/bound to workspace id alpha.*names delta/);
});

test("a restore into a path that names another id than the checkpoints is refused and says which path to restore into", async () => {
  const source = await checkpointedWorkspace(roots, folder("workspaces", "alpha"));
  const operator = operatorAt(folder("workspaces", "beta"));
  const target = join(folder("workspaces"), "delta");
  await expect(backUpAndRestore(source, operator, target)).rejects.toThrow(
    /^backup verify failed: restore refused: this backup's key records are bound to workspace id alpha, and the restore target .+[\\/]workspaces[\\/]delta names delta\. Restore into a folder whose real path ends in workspaces\/alpha$/);
  expect(existsSync(target)).toBe(false);
  expect(readdirSync(operator).filter(name => name.startsWith(".amc-backup-scratch-"))).toEqual([]);
});

test("a workspace with no checkpoint restored into a plain folder from a path that names its id is refused the same way", async () => {
  const source = checkpointWorkspace(roots, folder("workspaces", "alpha"));
  appendSession(source, "only", ["one"]);
  const target = join(folder("restored"), "copy");
  await expect(backUpAndRestore(source, source, target)).rejects.toThrow(
    /^backup verify failed: restore refused: this backup's key records are bound to workspace id alpha, and the restore target .+[\\/]restored[\\/]copy names default\. Restore into a folder whose real path ends in workspaces\/alpha$/);
  expect(existsSync(target)).toBe(false);
});

test("a workspace made through a link restores into a path that names the id its key records carry", async () => {
  const link = join(folder("workspaces"), "proj");
  symlinkSync(folder("volume", "data"), link, process.platform === "win32" ? "junction" : "dir");
  const source = await checkpointedWorkspace(roots, link);
  workspaces.push(source);
  const operator = operatorAt(folder("operator"));
  const trust = workspaceKeyTrust(source);
  // The manifest records the real path, which names the default id. The key records name the id of the link's path.
  const backup = createBackup({ workspace: source, outFile: join(folder("out"), "linked.amcbackup"), operatorWorkspace: operator });
  freshHome(roots);
  const target = join(folder("workspaces"), "proj");
  const restored = await restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: target, passphrase: BACKUP_PASS, trust });
  expect(restored.ledger).toEqual({ ok: true, status: "verified", errors: [] });
  expect(verifyLedgerIntegrity(target).errors).toEqual([]);
  const plain = join(folder("restored"), "copy");
  await expect(restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: plain, passphrase: BACKUP_PASS, trust })).rejects.toThrow(
    /^backup verify failed: restore refused: this backup's key records are bound to workspace id proj, and the restore target .+[\\/]restored[\\/]copy names default\. Restore into a folder whose real path ends in workspaces\/proj$/);
  expect(existsSync(plain)).toBe(false);
  // A target typed under a link named workspaces: its real path names the default id, and the message shows that path.
  const typed = join(folder("typed"), "workspaces");
  symlinkSync(folder("store"), typed, process.platform === "win32" ? "junction" : "dir");
  await expect(restoreBackup({ workspace: operator, backupFile: backup.outFile, toDir: join(typed, "proj"), passphrase: BACKUP_PASS, trust })).rejects.toThrow(
    /^backup verify failed: restore refused: this backup's key records are bound to workspace id proj, and the restore target .+[\\/]store[\\/]proj names default\. Restore into a folder whose real path ends in workspaces\/proj$/);
  expect(existsSync(join(typed, "proj"))).toBe(false);
  expect(readdirSync(operator).filter(name => name.startsWith(".amc-backup-scratch-"))).toEqual([]);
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
