/**
 * assertProtectedBackupCopy, called directly: each refusal it makes before a protected backup is published or
 * restored, and the accepted copy. Workspace built as in protectedLedgerProfile.test.ts; no real evidence.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { closeLedgerDataKeys } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { assertProtectedBackupCopy } from "../src/ops/backup/protectedBackup.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { pinnedTrust, workspaceKeyTrust } from "./helpers/trustContext.js";

const canary = "protected backup refusal canary";
const roots: string[] = [];
afterEach(() => {
  closeLedgerDataKeys();
  for (const root of roots.splice(0)) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-protected-backup-"));
  roots.push(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "protected-backup-vault-fixture");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

async function protectedWorkspace(): Promise<{ root: string; rowId: string }> {
  const root = workspace();
  const config = loadOpsPolicy(root);
  Object.assign(config.opsPolicy.encryption, { protectedLedger: true, ledgerEncryptionEnabled: false, blobEncryptionEnabled: false });
  writeFileSync(opsPolicyPath(root), YAML.stringify(config));
  signOpsPolicy(root);
  await encryptExistingLedger(root);
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId: "backup", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
    const rowId = ledger.appendEvidence({ runtime: "unknown", eventType: "stdout", payload: canary, meta: { source: "test" }, sessionId: "backup", inline: true });
    ledger.sealSession("backup");
    return { root, rowId };
  } finally { ledger.close(); }
}

describe("protected backup copy checks", () => {
  it("refuses a workspace without the protected-ledger marker", () => {
    const root = workspace();
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow("protected backup requires .amc/protected-ledger");
  });

  it("accepts a protected copy with recognised blob index files, and refuses a non-SQLite session store", async () => {
    const { root } = await protectedWorkspace();
    mkdirSync(join(root, ".amc", "blobs"), { recursive: true });
    writeFileSync(join(root, ".amc", "blobs", "index.jsonl"), "");
    writeFileSync(join(root, ".amc", "session-store.json"), JSON.stringify({ backend: "sqlite" }));
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).not.toThrow();
    writeFileSync(join(root, ".amc", "session-store.json"), JSON.stringify({ backend: "jsonl" }));
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow("protected backup requires the SQLite session store");
  }, 30_000);

  it("refuses each unsupported evidence store file", async () => {
    const { root } = await protectedWorkspace();
    for (const path of [".amc/unsigned/evidence.sqlite", ".amc/postgres-store.json"]) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), "x");
      expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow(`protected backup refuses unsupported evidence store: ${path}`);
      rmSync(join(root, path));
    }
  }, 30_000);

  it("refuses a legacy plaintext guard store or any of its SQLite sidecars", async () => {
    const { root } = await protectedWorkspace();
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const path = `.amc/guard_events.sqlite${suffix}`;
      writeFileSync(join(root, path), "x");
      expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow(`protected backup refuses plaintext guard copy: ${path}`);
      rmSync(join(root, path));
    }
  }, 30_000);

  it("refuses a non-empty action stream table and an unrecognised blob entry", async () => {
    const { root } = await protectedWorkspace();
    const ledger = openLedger(root);
    try {
      ledger.db.exec('CREATE TABLE "action_fixture" (id TEXT)');
      ledger.db.prepare('INSERT INTO "action_fixture" (id) VALUES (?)').run("one");
    } finally { ledger.close(); }
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow("protected backup refuses unsupported evidence stream: action_fixture");
    const again = openLedger(root);
    try { again.db.exec('DELETE FROM "action_fixture"'); } finally { again.close(); }
    mkdirSync(join(root, ".amc", "blobs", "nested"), { recursive: true });
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow(/unrecognized or legacy blob storage: \.amc\/blobs\/nested/);
    rmSync(join(root, ".amc", "blobs", "nested"), { recursive: true });
    writeFileSync(join(root, ".amc", "blobs", "stray.bin"), "x");
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow(/unrecognized or legacy blob storage: \.amc\/blobs\/stray\.bin/);
  }, 30_000);

  it("refuses a payload it cannot authenticate", async () => {
    const { root, rowId } = await protectedWorkspace();
    const ledger = openLedger(root);
    try { ledger.db.prepare("UPDATE evidence_events SET payload_inline = ? WHERE id = ?").run(canary, rowId); }
    finally { ledger.close(); }
    expect(() => assertProtectedBackupCopy(root, workspaceKeyTrust(root))).toThrow(`protected backup cannot authenticate payload of event ${rowId}`);
  }, 30_000);

  it("refuses an unanchored monitor root unless the source is local and its monitor admitted", async () => {
    const { root } = await protectedWorkspace();
    expect(() => assertProtectedBackupCopy(root, pinnedTrust([]))).toThrow("protected backup ledger requires an admitted monitor trust root");
    expect(() => assertProtectedBackupCopy(root, pinnedTrust([]), { localSource: true })).toThrow("protected backup ledger requires an admitted monitor trust root");
    expect(() => assertProtectedBackupCopy(root, workspaceSelfTrust(root), { localSource: true })).not.toThrow();
  }, 30_000);
});
