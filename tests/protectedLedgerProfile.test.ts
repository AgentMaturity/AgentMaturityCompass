import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterEach, expect, it, vi } from "vitest";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { assertSchemaNotNewer } from "../src/ledger/ledgerSchema.js";
import { closeLedgerDataKeys, rotateDataKey } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { isEncryptedField, openSealedMetadata } from "../src/ledger/encryption/ledgerCipher.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { createBackup, createBackupAsync, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { withBackupDeletion } from "../src/ops/backup/backupDeletion.js";
import { verifyRetention } from "../src/ops/retention/retentionEngine.js";
import { runRetentionAsync } from "../src/ops/retention/retentionRun.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { issueScopedLegalHold, releaseScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { SessionService } from "../src/session/sessionService.js";
import { readSessionSealBoundary } from "../src/session/sessionSealBoundary.js";
import { sha256Hex } from "../src/utils/hash.js";
import { closeGuardDb, emitGuardDecisionReceipt, emitGuardEvent, readGuardDecisionReceipts, verifyGuardEventChain } from "../src/enforce/evidenceEmitter.js";
import { backfillGuardEvents, compareGuardEventStores, currentStage, cutOverGuardEvents, guardEventStagePath, readGuardRows } from "../src/storage/consolidation/guardEventConsolidation.js";

const canary = "G19 local canary: sensitive evidence";
const roots: string[] = [];
afterEach(() => {
  closeGuardDb();
  closeLedgerDataKeys();
  for (const workspace of roots.splice(0)) {
    lockVault(workspace);
    rmSync(workspace, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "amc-protected-ledger-"));
  roots.push(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "g19-local-vault-fixture");
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", "g19-local-backup-fixture");
  vi.stubEnv("AMC_NO_SIGN", "0");
  initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" });
  return root;
}

function policy(root: string, protectedLedger: boolean, ledgerEncryptionEnabled = false): void {
  const config = loadOpsPolicy(root);
  Object.assign(config.opsPolicy.encryption, { protectedLedger, ledgerEncryptionEnabled, blobEncryptionEnabled: false });
  config.opsPolicy.backups.requireEncryptedBackups = false;
  writeFileSync(opsPolicyPath(root), YAML.stringify(config));
  signOpsPolicy(root);
}

const event = { runtime: "unknown", eventType: "stdout", payload: canary, meta: { source: "test", reason: canary } } as const;

it("preserves native writer fencing and records the seal checkpoint without exposing session metadata", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  vi.stubEnv("AMC_HOME", join(root, "fresh-checkpoint-home"));
  const warnings = vi.spyOn(process, "emitWarning");
  const service = new SessionService(root);
  service.open({ agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  const ledger = openLedger(root);
  try {
    const boundary = () => {
      const rows = ledger.getAllEvents();
      return readSessionSealBoundary(root, "sqlite", {
        eventCount: rows.length, eventHashAt: position => rows[position - 1]?.event_hash
      });
    };
    expect(boundary()).toEqual({ status: "unchecked" });
    expect(() => ledger.appendEvidence({ ...event, sessionId: service.sessionId, inline: true })).toThrow(/requires a writer fence/);
    service.startTurn({ trigger: "user" });
    service.recordUserMessage(canary);
    service.assertWritable();
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    service.close({ reason: "completed" });
    expect(boundary()).toMatchObject({ status: "checked" });
    expect(ledger.getAllEvents().filter(row => row.session_id === service.sessionId).map(row => row.meta_json).join()).not.toContain(canary);
    const verified = verifyLedgerIntegrity(root, { trust: workspaceKeyTrust(root) });
    expect(verified.errors).toEqual([]);
    expect(verified.sealDowngradeChecked).toBe(true);
    expect(warnings.mock.calls.some(call => call[1] === "AmcSessionSealWarning")).toBe(false);
  } finally {
    warnings.mockRestore();
    service.disposeWithoutClosing();
    ledger.close();
  }
});
function record(root: string, sessionId: string, inline: boolean, ts?: number) {
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
    const id = ledger.appendEvidence({ ...event, sessionId, inline, ts });
    ledger.sealSession(sessionId);
    return ledger.getAllEvents().find(row => row.id === id)!;
  } finally { ledger.close(); }
}

it("verifies the signed archive after pruning native and migrated encrypted inline payloads", async () => {
  const root = workspace(), ts = Date.now() - 365 * 86_400_000;
  policy(root, false);
  const historical = record(root, "historical-retention", true, ts);
  policy(root, true);
  await encryptExistingLedger(root);
  const native = record(root, "native-retention", true, ts + 1);
  expect((await runRetentionAsync({ workspace: root, dryRun: false })).prunedEventCount).toBe(2);
  expect(await verifyRetention(root)).toMatchObject({ ok: true, errors: [], segmentCount: 1 });
  const ledger = openLedger(root);
  try {
    for (const original of [historical, native]) {
      expect(ledger.getAllEvents().find(row => row.id === original.id)).toMatchObject({
        payload_inline: null, payload_pruned: 1, event_hash: original.event_hash, writer_sig: original.writer_sig
      });
    }
  } finally { ledger.close(); }
});

it("verifies immutable archive proofs signed before enabling protection without rewriting them", async () => {
  const root = workspace();
  policy(root, false);
  record(root, "pre-protection-archive", true, Date.now() - 365 * 86_400_000);
  const { segmentPath } = await runRetentionAsync({ workspace: root, dryRun: false });
  const original = readFileSync(segmentPath!);
  policy(root, true);
  await encryptExistingLedger(root);
  expect(await verifyRetention(root)).toMatchObject({ ok: true, segmentCount: 1 });
  expect(readFileSync(segmentPath!)).toEqual(original);
  expect(() => createBackup({ workspace: root, outFile: join(root, "legacy-archive.amcbackup") })).toThrow(/plaintext retention archives/);
});

it("seals guard cutover without changing receipts or hashes and retains held legacy copies and the chain anchor", async () => {
  const root = workspace(), legacyDbPath = join(root, ".amc", "guard_events.sqlite");
  const params = { workspace: root, legacyDbPath }, stagePath = guardEventStagePath(root);
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "DUAL_WRITE");
  const guard = { workspace: root, agentId: "a", moduleCode: "M1", reason: canary };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() - 30 * 86_400_000);
  const receipt = emitGuardDecisionReceipt({ ...guard, decision: "block", matchedRule: "r", inputHash: sha256Hex("i"), outputHash: sha256Hex("o") });
  expect(receipt).not.toBeNull();
  expect(emitGuardEvent({ ...guard, decision: "deny", severity: "high" })).toBe(true);
  vi.useRealTimers();
  closeGuardDb();
  const legacy = new Database(legacyDbPath, { readonly: true });
  const original = readGuardRows(legacy);
  legacy.close();
  const ledger = openLedger(root);
  try { ledger.db.prepare("DELETE FROM amc_guard_events WHERE id = ?").run(original[1]!.id); }
  finally { ledger.close(); }
  policy(root, true);
  const config = loadOpsPolicy(root);
  config.opsPolicy.retention.pruneGuardEventsAfterDays = 5;
  writeFileSync(opsPolicyPath(root), YAML.stringify(config));
  signOpsPolicy(root);
  await encryptExistingLedger(root);
  expect(currentStage(root)).toBe("PROTECTED_PENDING");
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "CUTOVER");
  expect(emitGuardEvent({ ...guard, decision: "deny", severity: "high" })).toBe(false);
  expect(cutOverGuardEvents(params)).toMatchObject({ cutOver: false, comparison: { identical: false } });
  expect(backfillGuardEvents(params)).toEqual({ copied: 1 });
  expect(compareGuardEventStores(params).identical).toBe(true);
  expect(cutOverGuardEvents(params).cutOver).toBe(true);
  expect(readGuardDecisionReceipts("a", undefined, root)).toEqual([receipt]);
  expect(verifyGuardEventChain(root)).toMatchObject({ ok: true, chained: 2 });
  const readActive = () => {
    const active = openLedger(root, { readonly: true });
    try { return readGuardRows(active.db); } finally { active.close(); }
  };
  const sealed = readActive();
  expect(sealed.map(row => row.event_hash)).toEqual(original.map(row => row.event_hash));
  expect(sealed.every(row => isEncryptedField(row.reason) && (row.meta_json === null || isEncryptedField(row.meta_json)))).toBe(true);
  expect(readFileSync(join(root, ".amc", "evidence.sqlite")).includes(Buffer.from(canary))).toBe(false);
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "DUAL_WRITE");
  expect(currentStage(root)).toBe("CUTOVER");
  const marker = readFileSync(stagePath);
  rmSync(stagePath);
  expect(emitGuardEvent({ ...guard, decision: "deny", severity: "high" })).toBe(false);
  writeFileSync(stagePath, marker);
  const backup = { workspace: root, outFile: join(root, "guard.amcbackup") };
  expect(() => createBackup(backup)).toThrow(/plaintext guard copy/);

  registerTenant({ tenantId: "acme", workspaceId: "protected-guard", region: "eu-west-1" }, root);
  const hold = issueScopedLegalHold({ workspace: root, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: ["guard-events"] }, reason: "fixture", issuedBy: "legal" });
  expect((await runRetentionAsync({ workspace: root, dryRun: false })).prunedGuardEventCount).toBe(0);
  expect(readActive()).toEqual(sealed);
  expect(releaseScopedLegalHold(root, hold.holdId)).toBe(true);
  expect((await runRetentionAsync({ workspace: root, dryRun: false })).prunedGuardEventCount).toBe(1);
  expect(readActive()).toEqual(sealed.slice(1));
  expect(emitGuardEvent({ ...guard, decision: "deny", severity: "high" })).toBe(true);
  expect(readActive().at(-1)!.prev_hash).toBe(sealed[1]!.event_hash);
  expect(verifyGuardEventChain(root)).toMatchObject({ ok: true, chained: 2 });
  const frozen = new Database(legacyDbPath, { readonly: true });
  try { expect(readGuardRows(frozen)).toEqual(original); } finally { frozen.close(); }
  renameSync(legacyDbPath, join(root, "fixture-quarantine.sqlite"));
  expect(() => createBackup(backup)).toThrow(/plaintext guard copy: .*guard_events\.sqlite-wal/);
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const sidecar = `${legacyDbPath}${suffix}`;
    if (existsSync(sidecar)) renameSync(sidecar, join(root, `fixture-quarantine.sqlite${suffix}`));
  }
  expect(createBackup(backup).backupId).toBeTruthy();
});

it("migrates metadata once and preserves historical hashes and signatures, including a legacy blob locator", async () => {
  const root = workspace();
  policy(root, false);
  const inline = record(root, "historical-inline", true), blob = record(root, "historical-blob", false);
  policy(root, true);
  await encryptExistingLedger(root);
  const ledger = openLedger(root);
  try {
    expect(() => assertSchemaNotNewer(ledger.db, 16)).toThrow(/ledger schema version 17 is newer/);
    for (const original of [inline, blob]) {
      const row = ledger.getAllEvents().find(candidate => candidate.id === original.id)!;
      expect(row).toMatchObject({ event_hash: original.event_hash, writer_sig: original.writer_sig, canonical_payload_path: original.canonical_payload_path });
      expect(row.meta_json).not.toContain(canary);
      expect(openSealedMetadata(root, row.id, row.meta_json)).toBe(original.meta_json);
      expect(readEventPayload(root, row)).toEqual({ status: "ok", bytes: Buffer.from(canary) });
    }
    const update = ledger.db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?");
    expect(() => update.run(inline.meta_json, inline.id)).toThrow(/immutable/);
    expect(() => update.run(ledger.getAllEvents().find(row => row.id === blob.id)!.meta_json, inline.id)).toThrow(/immutable/);
  } finally { ledger.close(); }
  expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
  expect(readFileSync(join(root, ".amc", "evidence.sqlite")).includes(Buffer.from(canary))).toBe(false);
  expect(readFileSync(join(root, blob.canonical_payload_path!)).includes(Buffer.from(canary))).toBe(false);
});

it("rejects clear-to-clear metadata edits and malformed markers before the one permitted transition", async () => {
  const root = workspace(), row = record(root, "trigger", true);
  const ledger = openLedger(root);
  try {
    const update = ledger.db.prepare("UPDATE evidence_events SET meta_json = ? WHERE id = ?");
    for (const invalid of ["{", "{}", '{"__amcProtectedMetaV1":null}', '{"__amcProtectedMetaV1":1}',
      '{"__amcProtectedMetaV1":"wrong:v1:1:a:b:c"}', '{"__amcProtectedMetaV1":"amcenc:v1:bad"}', '{"__amcProtectedMetaV1":"amcenc:v1:1:::"}']) {
      expect(() => update.run(invalid, row.id)).toThrow(/immutable/);
    }
  } finally { ledger.close(); }
  policy(root, true);
  await expect(encryptExistingLedger(root)).resolves.toBeDefined();
});

it("refuses a migration receipt while a real reader prevents WAL truncation", async () => {
  const root = workspace();
  record(root, "wal", true);
  policy(root, false, true);
  const reader = new Database(join(root, ".amc", "evidence.sqlite"), { readonly: true });
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM evidence_events").get();
    await expect(encryptExistingLedger(root)).rejects.toThrow(/WAL truncation did not complete/);
    expect(existsSync(join(root, ".amc", "ledger-encryption"))).toBe(false);
  } finally { reader.close(); }
  await expect(encryptExistingLedger(root)).resolves.toBeDefined();
}, 20_000);

it("keeps protection after policy downgrade or removal and refuses raw payload paths and unavailable keys", async () => {
  const root = workspace();
  policy(root, true);
  await rotateDataKey(root);
  expect(isEncryptedField(record(root, "inline", true).payload_inline)).toBe(true);
  policy(root, false);
  expect(record(root, "blob", false).blob_ref).toMatch(/^blob_/);
  rmSync(opsPolicyPath(root));
  expect(isEncryptedField(record(root, "no-policy", true).payload_inline)).toBe(true);
  const ledger = openLedger(root);
  try {
    ledger.startSession({ sessionId: "denied", runtime: "unknown", binaryPath: "test", binarySha256: "fixture" });
    const before = ledger.getAllEvents().length;
    expect(() => ledger.appendEvidence({ ...event, sessionId: "denied", payloadPath: "raw.txt" })).toThrow(/payloadPath/);
    expect(existsSync(join(root, "raw.txt"))).toBe(false);
    closeLedgerDataKeys(root);
    lockVault(root);
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
    expect(() => ledger.appendEvidence({ ...event, sessionId: "denied", inline: true })).toThrow();
    expect(ledger.getAllEvents()).toHaveLength(before);
  } finally { ledger.close(); }
});

it("verifies protected backup contents before publication and refuses restore with no payload key", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const row = record(root, "backup", true);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", "");
  const params = { workspace: root, outFile: "protected.amcbackup" };
  expect(() => createBackup(params)).toThrow(/required for encrypted backups/);
  await expect(createBackupAsync(params)).rejects.toThrow(/required for encrypted backups/);
  vi.stubEnv("AMC_BACKUP_PASSPHRASE", "g19-local-backup-fixture");
  const backup = await createBackupAsync(params);
  expect(readFileSync(backup.outFile).includes(Buffer.from(canary))).toBe(false);
  const trust = workspaceKeyTrust(root), toDir = join(root, "restored");
  closeLedgerDataKeys();
  lockVault(root);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  await expect(restoreBackup({ workspace: root, backupFile: backup.outFile, toDir, trust })).rejects.toThrow();
  expect(existsSync(toDir)).toBe(false);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "g19-local-vault-fixture");
  await expect(restoreBackup({ workspace: root, backupFile: backup.outFile, toDir, trust })).resolves.toMatchObject({ ledger: { ok: true } });
  const ledger = openLedger(root);
  try { ledger.db.prepare("UPDATE evidence_events SET payload_inline = ? WHERE id = ?").run(canary, row.id); }
  finally { ledger.close(); }
  expect(() => createBackup({ workspace: root, outFile: "refused.amcbackup" })).toThrow(/cannot authenticate payload/);
  expect(existsSync(join(root, "refused.amcbackup"))).toBe(false);
}, 30_000);

it("inherits both hold kinds across all backup sources and never deletes an unknown-source backup", () => {
  const first = workspace(), second = workspace(), effect = vi.fn();
  expect(() => withBackupDeletion(null, "backup.replace", effect)).toThrow(/unknown source/);
  for (const [root, kind] of [[first, "evidence-payloads"], [second, "blobs"]] as const) {
    registerTenant({ tenantId: "acme", workspaceId: kind, region: "eu-west-1" }, root);
    const hold = issueScopedLegalHold({ workspace: root, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: [kind] }, reason: "test hold", issuedBy: "legal" });
    expect(() => withBackupDeletion([first, second], "backup.replace", effect)).toThrow(/held/);
    expect(effect).not.toHaveBeenCalled();
    expect(releaseScopedLegalHold(root, hold.holdId)).toBe(true);
  }
  withBackupDeletion([first, second], "backup.replace", effect);
  expect(effect).toHaveBeenCalledOnce();
  for (const root of [first, second]) {
    const ledger = openLedger(root, { readonly: true });
    try {
      const allowed = ledger.getAllEvents().filter(row => JSON.parse(row.meta_json).auditType === "DELETION_ALLOWED");
      expect(allowed.map(row => readEventPayload(root, row)).filter(result => result.status === "ok")
        .map(result => result.bytes.toString()).join(" ")).toContain("backup.replace");
    } finally { ledger.close(); }
  }
});

it("enforces the signed union of nested workspace holds on real archive replacement", () => {
  const first = workspace(), second = join(first, "nested");
  initWorkspace({ workspacePath: second, trustBoundaryMode: "isolated" });
  const config = loadOpsPolicy(first);
  config.opsPolicy.backups.includePaths.push("nested/.amc");
  writeFileSync(opsPolicyPath(first), YAML.stringify(config));
  signOpsPolicy(first);
  registerTenant({ tenantId: "acme", workspaceId: "root", region: "eu-west-1" }, first);
  registerTenant({ tenantId: "acme", workspaceId: "nested", region: "eu-west-1" }, second);
  const params = { workspace: first, operatorWorkspace: workspace(), outFile: "union.amcbackup" };
  const archive = createBackup(params), original = readFileSync(archive.outFile);
  for (const [root, kind] of [[first, "evidence-payloads"], [second, "blobs"]] as const) {
    const hold = issueScopedLegalHold({ workspace: root, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: [kind] }, reason: "archive hold", issuedBy: "legal" });
    expect(() => createBackup(params)).toThrow(/held/);
    expect(readFileSync(archive.outFile)).toEqual(original);
    expect(releaseScopedLegalHold(root, hold.holdId)).toBe(true);
  }
  expect(createBackup(params).backupId).not.toBe(archive.backupId);
  const foreign = createBackup({ workspace: workspace(), outFile: archive.outFile + ".foreign" });
  writeFileSync(archive.outFile, readFileSync(foreign.outFile));
  expect(() => createBackup(params)).toThrow(/unknown source/);
});
