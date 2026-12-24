/**
 * P2-06-D4: `amc backup restore` decides every refusal before it writes. A restore with --force into another
 * workspace's initialised directory is refused and leaves that workspace's bytes unchanged.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createBackup, printBackup, restoreBackup, verifyBackup } from "../src/ops/backup/backupEngine.js";
import { openLedger } from "../src/ledger/ledger.js";
import { setMode } from "../src/mode/mode.js";
import { readStoreHead } from "../src/session/ledgerHeadAnchor.js";
import { closeSqlitePool } from "../src/storage/sqlitePool.js";
import { JsonlSessionEventStore } from "../src/persistence/jsonl/jsonlSessionEventStore.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { acquireWorkspaceSetup, withRestoreLock, withWriterAdmission } from "../src/lifecycle/restoreLock.js";
import { checkOfflineDestination } from "../src/ops/backup/restoreCommit.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { issueScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { initWorkspaceAsync } from "../src/workspaceInitializationAsync.js";
import { withControlFileLockAsync } from "../src/lifecycle/controlFileLock.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";

const cleanupFault = vi.hoisted(() => ({ operator: "", attempts: 0 }));
vi.mock("node:fs", async original => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, rmSync(...args: Parameters<typeof fs.rmSync>) {
    if (cleanupFault.operator && String(args[0]).startsWith(join(cleanupFault.operator, ".amc-backup-scratch-"))) {
      cleanupFault.attempts++;
      throw new Error("Injected staging cleanup failure");
    }
    return fs.rmSync(...args);
  } };
});

const BACKUP_PASS = "restore-refusal-backup-passphrase";
const roots: string[] = [];
afterEach(() => {
  cleanupFault.operator = "";
  cleanupFault.attempts = 0;
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) {
    for (const ws of ["a", "b", "c"]) lockVault(join(root, ws));
    rmSync(root, { recursive: true, force: true });
  }
});

/** Every file under dir with its bytes, so a test can show a tree is byte-for-byte unchanged. */
function treeBytes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (path: string): void => {
    for (const name of readdirSync(path)) {
      const full = join(path, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full)] = readFileSync(full).toString("base64");
    }
  };
  walk(dir);
  return out;
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "amc-restore-refusal-"));
  roots.push(root);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", BACKUP_PASS);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "restore-refusal-vault-passphrase");
  const a = join(root, "a"), b = join(root, "b");
  mkdirSync(a); mkdirSync(b);
  initWorkspace({ workspacePath: a, trustBoundaryMode: "isolated" });
  initWorkspace({ workspacePath: b, trustBoundaryMode: "isolated" });
  const backup = createBackup({ workspace: a, outFile: join(root, "a.amcbackup") });
  return { root, a, b, backup };
}

it("amc backup restore asks for the owner of the workspace it names, also when it starts in another folder", () => {
  const { root, a, backup } = setup(), target = join(root, "c"), elsewhere = join(root, "elsewhere");
  mkdirSync(elsewhere);
  const restore = () => {
    const run = spawnSync(process.execPath, ["--import", resolve("node_modules/tsx/dist/loader.mjs"), resolve("src/cli.ts"), "backup", "restore", backup.outFile,
      "--workspace", a, "--to", target, "--pubkey", join(a, ".amc", "keys", "auditor_ed25519.pub")], { cwd: elsewhere, env: { ...process.env, NO_COLOR: "1" }, encoding: "utf8", timeout: 120_000 });
    return { status: run.status, said: `${run.stdout}${run.stderr}` };
  };
  const records = () => {
    const ledger = openLedger(a, { readonly: true });
    try { return ledger.getAllEvents().filter(event => event.meta_json.includes("BACKUP_RESTORE_RESULT")).length; } finally { ledger.close(); }
  };
  setMode(a, "agent");
  const refused = restore();
  expect(refused.status, refused.said).toBe(1);
  expect(refused.said).toContain("Command 'backup restore' is blocked in agent mode. Switch to owner mode with: amc mode owner");
  expect({ target: existsSync(target), records: records() }).toEqual({ target: false, records: 0 });

  setMode(a, "owner");
  const restored = restore();
  expect(restored.said).toContain(target);
  expect({ target: existsSync(target), records: records() }).toEqual({ target: true, records: 1 });
}, 120_000);

it("refuses --force into another workspace and leaves its bytes unchanged", async () => {
  const { a, b, backup } = setup();
  const before = treeBytes(b);
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: b, force: true, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) }))
    .rejects.toThrow(/another workspace/);
  expect(treeBytes(b)).toEqual(before);
});

it("refuses --force into another workspace on a machine that holds no marks for it", async () => {
  const { root, a, b, backup } = setup();
  vi.stubEnv("AMC_HOME", join(root, "other-machine"));
  const before = treeBytes(b);
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: b, force: true, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) }))
    .rejects.toThrow(/another workspace/);
  expect(treeBytes(b)).toEqual(before);
});

it("refuses a path where this machine accepted another key set, even with no workspace left there", async () => {
  const { root, a, b, backup } = setup();
  renameSync(join(b, ".amc"), join(root, "b-amc-moved"));
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: b, force: true, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) }))
    .rejects.toThrow(/FORK_DETECTED/);
  expect(readdirSync(b)).toEqual([]);
});

it("refuses without --force into an existing directory and leaves it unchanged", async () => {
  const { a, b, backup } = setup();
  const before = treeBytes(b);
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: b, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) }))
    .rejects.toThrow(/already exists/);
  expect(treeBytes(b)).toEqual(before);
});

function closeWorkspace(path: string) {
  lockVault(path);
  for (const alias of new Set([path, realpathSync.native(path)])) closeSqlitePool("ledger:" + alias + ":" + join(alias, ".amc/evidence.sqlite"));
}

function replacement() {
  const { root, a, b } = setup();
  const trust = workspaceKeyTrust(a);
  const target = join(root, "c");
  closeWorkspace(a);
  cpSync(a, target, { recursive: true });
  const current = createBackup({ workspace: a, outFile: join(root, "more.amcbackup") });
  return { workspace: b, backupFile: current.outFile, toDir: target, force: true, passphrase: BACKUP_PASS, trust };
}

it("cannot recreate a missing .amc directory between the two restore renames", () => {
  const { root, a, b } = setup();
  closeWorkspace(a);
  withRestoreLock(a, b, () => {
    renameSync(join(a, ".amc"), join(root, "paused"));
    for (const start of [() => openLedger(a), () => new JsonlSessionEventStore(a),
      () => openSessionEventStore(a, "sqlite"), () => openSessionEventStore(a, "jsonl")]) {
      expect(start).toThrow(/restore owns/);
      expect(readdirSync(a)).not.toContain(".amc");
    }
    renameSync(join(root, "paused"), join(a, ".amc"));
  });
});

it.each(["sqlite", "jsonl"])("a sealed empty %s session on the destination cannot disappear during replacement", async backend => {
  const params = replacement(), target = params.toDir;
  const store = backend === "sqlite" ? openLedger(target) : new JsonlSessionEventStore(target);
  try {
    store.startSession({ sessionId: "only-here", runtime: "unknown", binaryPath: "backup-test", binarySha256: "fixture" });
    store.sealSession("only-here");
  } finally { store.close(); closeWorkspace(target); }
  const before = readStoreHead(target, "sqlite");
  await expect(restoreBackup(params)).rejects.toThrow(/newer or different session/i);
  expect(readStoreHead(target, "sqlite")).toEqual(before);
  expect(readdirSync(target).some(name => name.startsWith(".amc-pre-restore-"))).toBe(false);
});

it("holds child workspace creation when its parent starts recovery, even before the first database", () => {
  const { a, b } = setup();
  const nested = join(a, ".amc", "archive", "new-team");
  mkdirSync(nested, { recursive: true });
  withRestoreLock(a, b, () => {
    expect(() => openSessionEventStore(nested, "jsonl")).toThrow(/restore owns/);
    expect(readdirSync(nested)).toEqual([]);
  });
  withWriterAdmission(nested, () => {
    expect(() => withRestoreLock(a, b, () => checkOfflineDestination(a, b))).toThrow(/nested workspace/i);
  });
});

it("keeps both setup entry points from writing under a parent during restore", async () => {
  const { a, b } = setup();
  const child = join(a, ".amc", "archive", "team");
  mkdirSync(child, { recursive: true });
  const input = { workspacePath: child, trustBoundaryMode: "isolated" as const };
  await withControlFileLockAsync({ root: a, name: "amc-restore", operation: async () => {
    expect(() => initWorkspace(input)).toThrow(/restore owns/);
    expect.soft(readdirSync(child)).toEqual([]);
    await expect(initWorkspaceAsync(input)).rejects.toThrow(/restore owns/);
  } });
  expect(readdirSync(child)).toEqual([]);
  await initWorkspaceAsync(input);
  expect(readdirSync(child)).toContain(".amc");
  closeWorkspace(child);
});

it("refuses a restore until the last setup writer has finished", () => {
  const { a, b } = setup();
  const first = acquireWorkspaceSetup(a), last = acquireWorkspaceSetup(a);
  try {
    expect(() => withRestoreLock(a, b, () => true)).toThrow(/setup is still running/);
    first();
    expect(() => withRestoreLock(a, b, () => true)).toThrow(/setup is still running/);
  } finally { last(); }
  expect(withRestoreLock(a, b, () => true)).toBe(true);
  expect(readdirSync(a).filter(name => name.startsWith(".amc-setup-writer-"))).toEqual([]);
});

it("keeps a fresh restore out of a parent being restored", async () => {
  const { a, b, backup } = setup();
  const toDir = join(b, ".amc", "archive", "child");
  const params = { workspace: a, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a), toDir, backupFile: backup.outFile };
  await withControlFileLockAsync({ root: b, name: "amc-restore", operation: async () => {
    await expect(restoreBackup(params)).rejects.toThrow(/restore owns/);
  } });
  expect(readdirSync(join(b, ".amc"))).not.toContain("archive");
  const result = await restoreBackup(params);
  expect(result.ledger.ok).toBe(true);
  expect(readdirSync(toDir)).toContain(".amc");
});

it("stops before moving an open unsigned practice ledger", async () => {
  const params = replacement();
  const target = params.toDir, previous = process.env.AMC_NO_SIGN;
  vi.stubEnv("AMC_NO_SIGN", "1");
  const unsigned = openLedger(target, { store: "unsigned" });
  vi.stubEnv("AMC_NO_SIGN", previous);
  try {
    const events = unsigned.getAllEvents();
    await expect(restoreBackup(params)).rejects.toThrow(/still open|stop.*writer/i);
    expect(unsigned.getAllEvents()).toEqual(events);
    expect(readdirSync(target).some(name => name.startsWith(".amc-pre-restore-"))).toBe(false);
  } finally {
    unsigned.close();
    for (const path of new Set([target, realpathSync.native(target)]))
      closeSqlitePool("ledger:" + path + ":" + join(path, ".amc/unsigned/evidence.sqlite"));
  }
});



it("does not replace another workspace inside an affected directory", async () => {
  const params = replacement();
  const nested = join(params.toDir, ".amc", "archive", "team");
  mkdirSync(nested, { recursive: true });
  initWorkspace({ workspacePath: nested, trustBoundaryMode: "isolated" });
  closeWorkspace(nested);
  const before = treeBytes(nested);
  await expect(restoreBackup(params)).rejects.toThrow(/nested workspace/i);
  expect(treeBytes(nested)).toEqual(before);
  expect(readdirSync(params.toDir).some(name => name.startsWith(".amc-pre-restore-"))).toBe(false);
});

it("reports both recovery locations and the final operator record when scratch cleanup fails after a swap", async () => {
  const params = replacement();
  cleanupFault.operator = realpathSync(params.workspace);
  const outcome = await restoreBackup(params);
  expect(outcome).toMatchObject({ restoredTo: realpathSync(params.toDir), trusted: false, disposition: "unverified" });
  expect(outcome.outcomeEventHash).toMatch(/^[0-9a-f]{64}$/);
  expect(readdirSync(outcome.replacedTo!)).toContain(".amc");
  expect(outcome.warnings.join(" ")).toMatch(/staging.*(preserved|remain)/i);
  expect(cleanupFault.attempts).toBe(1);
  const db = new Database(join(params.workspace, ".amc/evidence.sqlite"), { readonly: true });
  try {
    const result = db.prepare("SELECT payload_inline FROM evidence_events WHERE event_hash=?").pluck().get(outcome.outcomeEventHash);
    expect(String(result)).toContain("unverified");
  } finally { db.close(); }
});

it("blocks incoming ledger and session writers through publication, then releases the folder", () => {
  const { a, b } = setup();
  withRestoreLock(a, b, () => {
    expect(() => openLedger(a)).toThrow(/restore owns/);
    expect(() => new JsonlSessionEventStore(a)).toThrow(/restore owns/);
  });
  const ledger = openLedger(a);
  ledger.close();
});

it("refuses to replace a newer destination even if the operator never saw the destination on this machine", async () => {
  const { root, a, b, backup } = setup();
  const trust = workspaceKeyTrust(a);
  lockVault(a);
  for (const path of new Set([a, realpathSync.native(a)])) closeSqlitePool("ledger:" + path + ":" + join(path, ".amc/evidence.sqlite"));
  const before = readStoreHead(a, "sqlite");
  vi.stubEnv("AMC_HOME", join(root, "separate-operator"));
  await expect(restoreBackup({ workspace: b, backupFile: backup.outFile, toDir: a,
    force: true, passphrase: BACKUP_PASS, trust })).rejects.toThrow(/newer or different evidence/i);
  expect(readStoreHead(a, "sqlite")).toEqual(before);
  expect(readdirSync(a).some(file => file.startsWith(".amc-pre-restore-"))).toBe(false);
});

it("distinguishes an offline copy and refuses even an idle open ledger before replacing an older closed workspace", async () => {
  const { root, a, backup } = setup();
  const c = join(root, "c"), first = join(root, "first");
  const fresh = await restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: first, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) });
  expect(fresh.restoredTo).toBe(realpathSync(first));
  expect(fresh.disposition).toBe("offline-copy");
  const operator = join(root, "b");
  const trust = workspaceKeyTrust(a);
  lockVault(a);
  for (const path of new Set([a, realpathSync.native(a)])) closeSqlitePool("ledger:" + path + ":" + join(path, ".amc/evidence.sqlite"));
  cpSync(a, c, { recursive: true });
  const current = createBackup({ workspace: a, outFile: join(root, "next.amcbackup") });
  const params = { workspace: operator, backupFile: current.outFile, toDir: c, force: true, passphrase: BACKUP_PASS, trust };
  const db = new Database(join(c, ".amc/evidence.sqlite"), { fileMustExist: true });
  try {
    db.pragma("journal_mode = WAL");
    const rows = db.prepare("SELECT count(*) FROM evidence_events").pluck();
    const count = rows.get();
    await expect(restoreBackup(params)).rejects.toThrow(/still open|stop.*writer/i);
    expect(rows.get()).toBe(count);
    expect(readdirSync(c).some(file => file.startsWith(".amc-pre-restore-"))).toBe(false);
  } finally { db.close(); }
  const again = await restoreBackup(params);
  expect(again.restoredTo).toBe(realpathSync(c));
  expect(again.replacedTo).toMatch(/\.amc-pre-restore-/);
  expect(readdirSync(again.replacedTo!)).toContain(".amc");
  expect(readdirSync(a).some(name => name.startsWith(".amc-backup-scratch-"))).toBe(false);
  const ledger = openLedger(a, { readonly: true });
  try {
    expect(ledger.getAllEvents().some(row => row.payload_inline?.includes('"executor":"backup.restore-scratch"'))).toBe(true);
  } finally { ledger.close(); }
});

it("verifies and prints offline without extraction, and refuses restore without an operator workspace", async () => {
  const { root, a, backup } = setup();
  const before = treeBytes(root);
  const trust = workspaceKeyTrust(a);
  expect(verifyBackup({ backupFile: backup.outFile, passphrase: BACKUP_PASS, trust }).ok).toBe(true);
  expect(printBackup(backup.outFile).backupId).toBe(backup.backupId);
  await expect(restoreBackup({ workspace: "", backupFile: backup.outFile, toDir: join(root, "c"), trust }))
    .rejects.toThrow(/explicit operator workspace/);
  expect(treeBytes(root)).toEqual(before);
});

it("leaves no partial workspace when a write after the checks fails (new directory)", async () => {
  const { root, a, backup } = setup();
  const c = join(root, "c");
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "not-the-vault-passphrase"); // the restore's own audit row cannot be signed
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: c, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) })).rejects.toThrow();
  expect(readdirSync(root).sort()).toEqual(["a", "a.amcbackup", "b"]);
});

it("refuses scratch under an operator hold without touching the target", async () => {
  const { a, b, backup } = setup();
  registerTenant({ tenantId: "acme", workspaceId: "operator", region: "eu-west-1" }, a);
  issueScopedLegalHold({ workspace: a, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: ["blobs"] },
    reason: "restore scratch hold fixture", issuedBy: "legal" });
  const before = treeBytes(b);
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: b, force: true, trust: workspaceKeyTrust(a) }))
    .rejects.toThrow(/held/);
  expect(treeBytes(b)).toEqual(before);
  expect(readdirSync(a).some(name => name.startsWith(".amc-backup-scratch-"))).toBe(false);
});

it("leaves the workspace unchanged when a write after the checks fails (--force over the same workspace)", async () => {
  const { root, a, backup } = setup();
  const c = join(root, "c");
  await restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: c, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) });
  lockVault(c);
  const before = treeBytes(c);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "not-the-vault-passphrase");
  await expect(restoreBackup({ workspace: a, backupFile: backup.outFile, toDir: c, force: true, passphrase: BACKUP_PASS, trust: workspaceKeyTrust(a) })).rejects.toThrow();
  expect(treeBytes(c)).toEqual(before);
});
