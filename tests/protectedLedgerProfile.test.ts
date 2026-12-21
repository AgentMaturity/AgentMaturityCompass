import Database from "better-sqlite3";
import { Command } from "commander";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import YAML from "yaml";
import { afterEach, expect, it, vi } from "vitest";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { assertSchemaNotNewer } from "../src/ledger/ledgerSchema.js";
import { closeLedgerDataKeys, readDataKeyFile, rotateDataKey, withLocalLedgerKeys } from "../src/ledger/encryption/dataKeys.js";
import { encryptExistingLedger } from "../src/ledger/encryption/encryptMigration.js";
import { evidenceForSessionVerification, evidenceWithOpenedMetadata, isEncryptedField, LedgerFieldAuthError, MalformedStoredMetadata, openSealedMetadata } from "../src/ledger/encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "../src/ledger/encryption/protectedProfile.js";
import { verifyEvents } from "../src/ledger/ledgerEventChecks.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { readEventPayload } from "../src/session/eventPayload.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { createBackup, createBackupAsync, printBackup, restoreBackup } from "../src/ops/backup/backupEngine.js";
import { withBackupDeletion } from "../src/ops/backup/backupDeletion.js";
import { verifyRetention } from "../src/ops/retention/retentionEngine.js";
import { runRetentionAsync } from "../src/ops/retention/retentionRun.js";
import { workspaceSelfTrust } from "../src/trust/trustContext.js";
import { issueScopedLegalHold, releaseScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { workspaceKeyTrust } from "./helpers/trustContext.js";
import { spawnOwnedNode } from "./helpers/ownedNodeGroup.js";
import { warningType } from "./helpers/warningType.js";
import { SessionService } from "../src/session/sessionService.js";
import { readSessionSealBoundary } from "../src/session/sessionSealBoundary.js";
import { sha256Hex } from "../src/utils/hash.js";
import { pruneOpsCaches } from "../src/ops/maintenance/cachePrune.js";
import { rotateLogs } from "../src/ops/maintenance/logRotation.js";
import { prepareRequest } from "../src/llm/request/prepareRequest.js";
import { ANTHROPIC_MESSAGES_ENCODER_ID } from "../src/llm/request/anthropicMessagesEncoder.js";
import { forkSession, resumeSession } from "../src/session/sessionResume.js";
import { COMMITTED_CURSOR_START, projectCommittedTail } from "../src/acp/acpCommittedStream.js";
import { writeRetentionSegment } from "../src/ops/retention/retentionArchive.js";
import { registerEvidenceStoreCommands } from "../src/cli-evidence-store-commands.js";
import { verifyBlobStore } from "../src/storage/blobs/blobVerify.js";
import { KeyProviderError, type KeyProvider } from "../src/keys/provider.js";
import { closeGuardDb, emitGuardDecisionReceipt, emitGuardEvent, guardEventsDbPath, readGuardDecisionReceipts, readGuardEvents, verifyGuardEventChain, withWorkspaceScope } from "../src/enforce/evidenceEmitter.js";
import { backfillGuardEvents, compareGuardEventStores, currentStage, cutOverGuardEvents, guardEventStagePath, openGuardRow, pruneConsolidatedGuardEvents, pruneLegacyGuardEvents, pruneProtectedGuardEvents, readGuardRows, writeConsolidatedGuardEvent } from "../src/storage/consolidation/guardEventConsolidation.js";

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

it("reuses policy parsing only for identical bytes and keeps returned policies isolated", () => {
  const root = workspace(), path = opsPolicyPath(root);
  const configured = loadOpsPolicy(root);
  configured.opsPolicy.encryption.protectedLedger = true;
  configured.opsPolicy.retention.maxBlobBytes = 11001;
  writeFileSync(path, YAML.stringify(configured));
  const parse = vi.spyOn(YAML, "parse");
  try {
    const loaded = loadOpsPolicy(root);
    loaded.opsPolicy.encryption.protectedLedger = false;
    expect(protectedLedgerEnabled(root)).toBe(true);
    expect(parse).toHaveBeenCalledTimes(1);
    configured.opsPolicy.retention.maxBlobBytes = 11002;
    writeFileSync(path, YAML.stringify(configured));
    expect(loadOpsPolicy(root).opsPolicy.retention.maxBlobBytes).toBe(11002);
    expect(parse).toHaveBeenCalledTimes(2);
    writeFileSync(path, "opsPolicy: [");
    expect(() => protectedLedgerEnabled(root)).toThrow();
    rmSync(path);
    expect(protectedLedgerEnabled(root)).toBe(false);
  } finally { parse.mockRestore(); }
});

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
    expect(warnings.mock.calls.map(warningType)).not.toContain("AmcSessionSealWarning");
  } finally {
    warnings.mockRestore();
    service.disposeWithoutClosing();
    ledger.close();
  }
});

it.each(["prepare", "resume"])("preserves protected conversation history through %s", async operation => {
  const root = workspace();
  vi.stubEnv("AMC_HOME", join(root, "history-home"));
  policy(root, true);
  await encryptExistingLedger(root);
  const identity = { agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
  const service = new SessionService(root);
  service.open(identity);
  try {
    const systemPromptEventId = service.recordSystemPrompt("Respond to the user.").eventId;
    service.startTurn({ trigger: "user" });
    service.recordUserMessage(canary);
    if (operation === "prepare") {
      service.startStep();
      const inspect = vi.fn(request => expect(JSON.stringify(request)).toContain(canary));
      prepareRequest(service, { model: "claude-opus-4-8", providerId: "anthropic", encoderId: ANTHROPIC_MESSAGES_ENCODER_ID,
        encoderVersion: 1, params: { max_tokens: 1024 }, systemPromptEventId, tools: null, assertRequest: inspect });
      expect(inspect).toHaveBeenCalledOnce();
    } else {
      service.endTurn({ reason: "complete" });
      service.sealTurn();
      const sessionId = service.sessionId;
      service.releaseWithoutClosing();
      const resumed = resumeSession({ workspace: root, sessionId, ...identity,
        claimant: { pid: process.pid, hostId: hostname(), bootId: "test", startedAt: Date.now() } });
      try { expect(resumed.service.projectHistory()).toContainEqual({ role: "user", parts: [{ kind: "text", sha256: sha256Hex(canary) }] }); }
      finally { resumed.service.releaseWithoutClosing(); }
    }
  } finally { service.disposeWithoutClosing(); }
});

it("replays a provider-bound tool call into the next protected request", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const service = new SessionService(root);
  service.open({ agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  try {
    const systemPromptEventId = service.recordSystemPrompt("Respond to the user.").eventId;
    service.startTurn({ trigger: "user" });
    service.recordUserMessage(canary);
    service.startStep();
    const spec = { model: "claude-opus-4-8", providerId: "anthropic", encoderId: ANTHROPIC_MESSAGES_ENCODER_ID,
      encoderVersion: 1, params: { max_tokens: 1024 }, systemPromptEventId,
      tools: [{ name: "lookup", description: "Find an item", parameters: { type: "object" } }] };
    const first = prepareRequest(service, spec);
    service.recordToolCall({ toolCallId: "call-1", toolName: "lookup", dispatch: "native", parentToken: null, args: "{}",
      providerName: { version: 1, wireName: "lookup", headerEventId: first.headerEventId, encoderId: spec.encoderId, encoderVersion: 1 } });
    service.recordToolResult({ toolCallId: "call-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "found" });
    service.endStep({ stopReason: "tool_use", usage: { inputTokens: 10, outputTokens: 10, cacheRead: 0, cacheWrite: 0 } });
    service.startStep();
    const inspect = vi.fn(request => expect(JSON.stringify(request)).toContain("call-1"));
    prepareRequest(service, { ...spec, assertRequest: inspect });
    expect(inspect).toHaveBeenCalledOnce();
  } finally { service.disposeWithoutClosing(); }
});

it("authenticates and streams protected committed rows before projecting their content", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const service = new SessionService(root);
  service.open({ agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  try {
    service.startTurn({ trigger: "user" });
    service.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: canary });
    const events = service.readStoredEvents();
    const project = (rows: typeof events) => projectCommittedTail({
      workspace: root, sessionId: service.sessionId, events: rows, cursor: COMMITTED_CURSOR_START, emit: true
    });
    expect(project(events).updates.map(entry => entry.update)).toContainEqual({
      sessionUpdate: "agent_message_chunk", content: { type: "text", text: canary }
    });
    const tampered = events.at(-1)!;
    const malformed = { ...tampered, meta_json: "{" };
    expect(() => evidenceWithOpenedMetadata(root, malformed)).toThrow(MalformedStoredMetadata);
    const findings: string[] = [];
    verifyEvents([malformed], root, findings);
    expect(findings).toContain(`Event ${malformed.id} metadata authentication failed`);
    const truncated = { ...tampered, meta_json: JSON.stringify({ __amcProtectedMetaV1: "amcenc:v1:" }) };
    expect(() => evidenceForSessionVerification(root, truncated)).toThrow(LedgerFieldAuthError);
    tampered.meta_json = "{}";
    expect(() => project(events)).toThrow(/authentication/);
  } finally { service.disposeWithoutClosing(); }
});

it("compacts protected history and verifies the committed compaction", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const service = new SessionService(root);
  service.open({ agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") });
  try {
    service.startTurn({ trigger: "user" });
    const user = service.recordUserMessage(canary);
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    service.compactSurfaceEntry({ originEventId: user.eventId, replacement: "short", reason: "fixture" });
    expect(service.projectHistory()).toContainEqual({ role: "user", parts: [{ kind: "text", sha256: sha256Hex("short") }] });
    service.close({ reason: "completed" });
    expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
  } finally { service.disposeWithoutClosing(); }
});

it("forks a protected parent from the same authenticated stored history", async () => {
  const root = workspace();
  vi.stubEnv("AMC_HOME", join(root, "fork-home"));
  policy(root, true);
  await encryptExistingLedger(root);
  const identity = { agentId: "default", harnessVersion: "g19", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
  const service = new SessionService(root);
  service.open(identity);
  const parentSessionId = service.sessionId;
  try {
    service.startTurn({ trigger: "user" });
    service.recordUserMessage(canary);
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    service.close({ reason: "completed" });
    const { parent, service: child } = forkSession({ workspace: root, parentSessionId, ...identity,
      claimant: { pid: process.pid, hostId: hostname(), bootId: "test", startedAt: Date.now() } });
    try {
      expect(parent.sessionId).toBe(parentSessionId);
      expect(child.projectHistory()).toContainEqual({ role: "user", parts: [{ kind: "text", sha256: sha256Hex(canary) }] });
    } finally { child.disposeWithoutClosing(); }
  } finally { service.disposeWithoutClosing(); }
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

it("refuses protected cutover over pruned plaintext archives without rewriting the proofs", async () => {
  const root = workspace();
  policy(root, false);
  record(root, "pre-protection-archive", true, Date.now() - 365 * 86_400_000);
  const { prunedEventCount, segmentPath } = await runRetentionAsync({ workspace: root, dryRun: false });
  expect(prunedEventCount).toBe(1);
  const original = readFileSync(segmentPath!);
  policy(root, true);
  await expect(encryptExistingLedger(root)).rejects.toThrow(/plaintext retention archive.*archive migration needs an approved design/i);
  expect(readFileSync(segmentPath!)).toEqual(original);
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
  expect(() => guardEventsDbPath(root)).toThrow("protected guard cutover is required");
  expect(() => pruneProtectedGuardEvents(root, new Date().toISOString())).toThrow("protected guard cutover is required");
  expect(pruneConsolidatedGuardEvents(root, new Date().toISOString())).toBe(0);
  expect(pruneLegacyGuardEvents(root, new Date().toISOString())).toBe(0);
  expect(writeConsolidatedGuardEvent(root, original[0]!)).toBe(false);
  expect(() => openGuardRow(root, original[0]!, true)).toThrow("unprotected guard event content");
  expect(() => compareGuardEventStores({ workspace: root, legacyDbPath: join(root, "foreign.sqlite") })).toThrow("owning workspace");
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "CUTOVER");
  expect(emitGuardEvent({ ...guard, decision: "deny", severity: "high" })).toBe(false);
  expect(cutOverGuardEvents(params)).toMatchObject({ cutOver: false, comparison: { identical: false } });
  expect(backfillGuardEvents(params)).toEqual({ copied: 1 });
  expect(compareGuardEventStores(params).identical).toBe(true);
  expect(cutOverGuardEvents(params).cutOver).toBe(true);
  expect(() => cutOverGuardEvents(params)).toThrow("already recorded");
  expect(() => backfillGuardEvents(params)).toThrow("only available before cutover");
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

it("keeps guard paths within the explicit workspace when selecting a legacy override", () => {
  const root = workspace(), foreign = workspace();
  const standard = join(root, ".amc", "guard_events.sqlite"), custom = join(root, ".amc", "custom.sqlite");
  const resolveGuard = () => withWorkspaceScope(root, () => guardEventsDbPath(), { allowLegacyDbOverride: true });
  vi.stubEnv("AMC_GUARD_EVENTS_STAGE", "DUAL_WRITE");
  vi.stubEnv("AMC_GUARD_EVENTS_DB_PATH", custom);
  expect(resolveGuard()).toBe(custom);
  expect(guardEventsDbPath(root)).toBe(standard);
  mkdirSync(custom);
  expect(resolveGuard()).toBe(standard);
  expect(() => compareGuardEventStores({ workspace: root, legacyDbPath: custom })).toThrow("legacy guard store is not a regular file");
  vi.stubEnv("AMC_GUARD_EVENTS_DB_PATH", join(foreign, ".amc", "foreign.sqlite"));
  expect(resolveGuard()).toBe(standard);
  vi.stubEnv("AMC_GUARD_EVENTS_DB_PATH", "");
  expect(resolveGuard()).toBe(standard);
  expect(pruneConsolidatedGuardEvents(root, "invalid")).toBe(0);
  expect(pruneLegacyGuardEvents(root, "invalid")).toBe(0);
  expect(pruneLegacyGuardEvents(root, new Date().toISOString())).toBe(0);
});

it.each(["parity", "backfill", "cutover"])("refuses guard %s when the legacy store override names a different path", async command => {
  const root = workspace();
  vi.stubEnv("AMC_GUARD_EVENTS_DB_PATH", join(root, "custom-guard.sqlite"));
  const cli = new Command().exitOverride();
  registerEvidenceStoreCommands(cli);
  await expect(cli.parseAsync(["evidence-stores", command, "--workspace", root], { from: "user" }))
    .rejects.toThrow(/AMC_GUARD_EVENTS_DB_PATH differs from the owning workspace/);
  expect(existsSync(guardEventStagePath(root))).toBe(false);
});

it("signs protected cutover for a relative CLI workspace with a vault passphrase file", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const passphraseFile = join(root, "fixture-vault-passphrase");
  writeFileSync(passphraseFile, process.env.AMC_VAULT_PASSPHRASE!, { mode: 0o600 });
  const child = spawnOwnedNode([resolve("dist/cli.js"), "evidence-stores", "cutover", "--workspace", basename(root)], {
    cwd: dirname(root),
    env: { ...process.env, AMC_GUARD_EVENTS_DB_PATH: "", AMC_VAULT_PASSPHRASE: "", AMC_VAULT_PASSPHRASE_FILE: passphraseFile }
  });
  const result = await child.wait(30_000);
  expect(result.code, result.stderr).toBe(0);
  expect(currentStage(root)).toBe("CUTOVER");
}, 45_000);

it.each([true, false])("records and scores CLI guard evidence with protected=%s and a legacy override", async protectedProfile => {
  const root = workspace();
  const legacyDbPath = join(root, ".amc", "guard_events.sqlite");
  const customPath = join(root, ".amc", "custom-guard.sqlite");
  if (protectedProfile) {
    policy(root, true);
    await encryptExistingLedger(root);
    expect(cutOverGuardEvents({ workspace: root, legacyDbPath }).cutOver).toBe(true);
  }
  const env = { ...process.env, AMC_GUARD_EVENTS_DB_PATH: customPath, AMC_GUARD_EVENTS_STAGE: "DUAL_WRITE" };
  const run = async (...args: string[]) => {
    const child = spawnOwnedNode([resolve("dist/cli.js"), ...args], { cwd: root, env });
    const result = await child.wait(30_000);
    expect(result.code, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  };
  expect(await run("enforce", "blind-secrets", "fixture text", "--json")).toMatchObject({ secretsFound: 0 });
  if (protectedProfile) {
    expect(existsSync(customPath)).toBe(false);
    expect(readGuardEvents("system", 24, root)).toContainEqual(expect.objectContaining({ module_code: "E3" }));
    expect(emitGuardEvent({ workspace: root, agentId: "system", moduleCode: "M1", reason: canary, decision: "deny", severity: "high" })).toBe(true);
  } else {
    expect(existsSync(legacyDbPath)).toBe(false);
    const db = new Database(customPath, { readonly: true, fileMustExist: true });
    try { expect(readGuardRows(db)).toContainEqual(expect.objectContaining({ module_code: "E3" })); }
    finally { db.close(); }
  }
  expect((await run("score", "production-ready", "system", "--json")).gates).toContainEqual(
    expect.objectContaining({ name: "enforcement-module", passed: true })
  );
}, 75_000);

it("reads live guard rows under an external wrapping key without enabling offline unwrap", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  expect(cutOverGuardEvents({ workspace: root, legacyDbPath: join(root, ".amc", "guard_events.sqlite") }).cutOver).toBe(true);
  const provider: KeyProvider = { id: "aws-kms", describe: vi.fn(), sign: vi.fn(), wrapKey: vi.fn().mockResolvedValue(Buffer.from("wrapped fixture")) };
  await rotateDataKey(root, { provider, ref: { provider: "aws-kms", id: "arn:aws:kms:eu-west-1:111122223333:key/0b0b0b0b-1111-2222-3333-444455556666" } });
  expect(emitGuardEvent({ workspace: root, agentId: "a", moduleCode: "M1", reason: canary, decision: "deny", severity: "high" })).toBe(true);
  expect(verifyGuardEventChain(root)).toMatchObject({ ok: true, chained: 1 });
  expect(withLocalLedgerKeys(() => verifyGuardEventChain(root)).ok).toBe(false);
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

it.each(["protected", "inline-only", "rotate-key"])("handles a signed plaintext retention archive in %s migration", async mode => {
  const root = workspace();
  const row = record(root, "archived-plaintext", true);
  const { manifest, segmentPath } = writeRetentionSegment({
    workspace: root, segmentId: "seg_plaintext", startTs: row.ts, endTs: row.ts,
    eventLines: [JSON.stringify(row)], firstEventHash: row.event_hash, lastEventHash: row.event_hash,
    prevSegmentLastEventHash: null, prunePolicy: { archivePayloadsAfterDays: 7, prunePayloadsAfterDays: 14 }
  });
  const ledger = openLedger(root);
  try { ledger.markEventsArchived([row.id], manifest.segmentId, sha256Hex(JSON.stringify(manifest, null, 2))); }
  finally { ledger.close(); }
  expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
  if (mode === "inline-only") {
    policy(root, false, true);
    const { receiptPath } = await encryptExistingLedger(root);
    expect(existsSync(receiptPath)).toBe(true);
    const ledger = openLedger(root);
    try {
      const migrated = ledger.getAllEvents().find(event => event.id === row.id)!;
      expect(migrated.meta_json).toBe(row.meta_json);
      expect(isEncryptedField(migrated.payload_inline)).toBe(true);
    } finally { ledger.close(); }
    expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
    return;
  }
  policy(root, true);
  const dbPath = join(root, ".amc", "evidence.sqlite");
  const before = readFileSync(dbPath);
  const segment = readFileSync(segmentPath);
  const walPath = `${dbPath}-wal`;
  const wal = existsSync(walPath) ? readFileSync(walPath) : null;
  const refusal = /plaintext retention archive.*archive migration needs an approved design/i;
  if (mode === "rotate-key") {
    await rotateDataKey(root);
    const keyPath = join(root, ".amc", "keys", "ledger-dek.json");
    const keyBefore = readFileSync(keyPath);
    const command = new Command().exitOverride();
    registerEvidenceStoreCommands(command);
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try {
      await expect(command.parseAsync(["evidence-stores", "encrypt", "--rotate-key"], { from: "user" })).rejects.toThrow(refusal);
    } finally { cwd.mockRestore(); }
    expect(readDataKeyFile(root)?.keys.map(key => key.keyVersion)).toEqual([1]);
    expect(readFileSync(keyPath).equals(keyBefore)).toBe(true);
  } else {
    await expect(encryptExistingLedger(root)).rejects.toThrow(refusal);
    expect(existsSync(join(root, ".amc", "keys/ledger-dek.json"))).toBe(false);
  }
  expect(readFileSync(dbPath).equals(before)).toBe(true);
  expect(readFileSync(segmentPath).equals(segment)).toBe(true);
  expect(existsSync(walPath) ? readFileSync(walPath) : null).toEqual(wal);
  for (const path of ["protected-ledger", "ledger-encryption"]) {
    expect(existsSync(join(root, ".amc", path))).toBe(false);
  }
});

it("does not pin the protected profile when the provider refuses the first rotation", async () => {
  const root = workspace();
  policy(root, false);
  record(root, "before-refused-rotation", true);
  policy(root, true);
  const refusal = new KeyProviderError("KEY_PROVIDER_KEY_REFUSED", "file", "fixture wrapping key refusal");
  const provider: KeyProvider = { id: "file", describe: vi.fn(), sign: vi.fn(), wrapKey: vi.fn().mockRejectedValue(refusal) };
  await expect(encryptExistingLedger(root, { rotateKey: true, provider })).rejects.toBe(refusal);
  expect(provider.wrapKey).toHaveBeenCalledOnce();
  expect(existsSync(join(root, ".amc", "protected-ledger"))).toBe(false);
  expect(readDataKeyFile(root)).toBeNull();
  policy(root, false);
  expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
});

it("verifies a signed retention proof for a pruned encrypted inline payload", async () => {
  const root = workspace();
  policy(root, true);
  await encryptExistingLedger(root);
  const row = record(root, "pruned-inline", true);
  const { manifest } = writeRetentionSegment({
    workspace: root, segmentId: "seg_protected_fixture", startTs: row.ts, endTs: row.ts,
    eventLines: [JSON.stringify(row)], firstEventHash: row.event_hash, lastEventHash: row.event_hash,
    prevSegmentLastEventHash: null, prunePolicy: { archivePayloadsAfterDays: 7, prunePayloadsAfterDays: 14 }
  });
  const ledger = openLedger(root);
  try {
    ledger.markEventsArchived([row.id], manifest.segmentId, sha256Hex(JSON.stringify(manifest, null, 2)));
    ledger.pruneEventPayloadColumns([row.id], Date.now());
  } finally { ledger.close(); }
  expect(verifyLedgerIntegrity(root, { trust: workspaceSelfTrust(root) }).chain.errors).toEqual([]);
  expect(createBackup({ workspace: root, outFile: "retained.amcbackup" }).backupId).toBeTruthy();
});

it("allows replacing a backup that contains a signed retention segment but no embedded backups", () => {
  const root = workspace();
  const row = record(root, "retained", true);
  const { segmentPath } = writeRetentionSegment({
    workspace: root, segmentId: "seg_retained", startTs: row.ts, endTs: row.ts,
    eventLines: [JSON.stringify(row)], firstEventHash: row.event_hash, lastEventHash: row.event_hash,
    prevSegmentLastEventHash: null, prunePolicy: { archivePayloadsAfterDays: 7, prunePayloadsAfterDays: 14 }
  });
  const params = { workspace: root, outFile: "retention.amcbackup" };
  const archive = createBackup(params);
  expect(printBackup(archive.outFile).files.map(file => join(root, file.path))).toContain(segmentPath);
  expect(createBackup(params).backupId).not.toBe(archive.backupId);
});

it("verifies legacy blob locators after they are sealed by protected migration", async () => {
  const root = workspace();
  policy(root, false);
  const row = record(root, "legacy-blob", false);
  expect(row.canonical_payload_path).toMatch(/[a-f0-9]{64}\.txt$/);
  policy(root, true);
  await encryptExistingLedger(root);
  expect(verifyBlobStore(root, { trust: workspaceSelfTrust(root) })).toMatchObject({ ok: true, errors: [], checkedBlobRefs: 1 });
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
  expect(printBackup(archive.outFile).sourceWorkspaces?.map(source => source.path)).toEqual([first, second].map(path => realpathSync(path)));
  const holds = ([[first, "evidence-payloads"], [second, "blobs"], [second, "guard-events"]] as const).map(([root, kind]) => ({
    root,
    hold: issueScopedLegalHold({ workspace: root, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: [kind] }, reason: "archive hold", issuedBy: "legal" })
  }));
  for (const { root, hold } of holds) {
    expect(() => createBackup(params)).toThrow(hold.holdId);
    expect(readFileSync(archive.outFile).equals(original)).toBe(true);
    expect(releaseScopedLegalHold(root, hold.holdId)).toBe(true);
    expect(readFileSync(archive.outFile).equals(original)).toBe(true);
  }
  const replacementAudits = (root: string) => {
    const ledger = openLedger(root, { readonly: true });
    try {
      return ledger.getAllEvents().flatMap(row => {
        if (JSON.parse(row.meta_json).auditType !== "DELETION_ALLOWED") return [];
        const payload = readEventPayload(root, row);
        if (payload.status !== "ok") throw new Error("required audit payload could not be read");
        const audit = JSON.parse(payload.bytes.toString());
        return audit.executor === "backup.replace" ? [{ id: row.id, kind: audit.target.kind }] : [];
      });
    } finally { ledger.close(); }
  };
  const before = new Set([first, second].flatMap(root => replacementAudits(root).map(audit => audit.id)));
  expect(createBackup(params).backupId).not.toBe(archive.backupId);
  for (const root of [first, second]) {
    expect(replacementAudits(root).filter(audit => !before.has(audit.id)).map(audit => audit.kind).sort())
      .toEqual(["blobs", "evidence-payloads", "guard-events"]);
  }
  const foreign = createBackup({ workspace: workspace(), outFile: archive.outFile + ".foreign" });
  const foreignBytes = readFileSync(foreign.outFile);
  writeFileSync(archive.outFile, foreignBytes);
  expect(() => createBackup(params)).toThrow(/unknown source/);
  expect(readFileSync(archive.outFile)).toEqual(foreignBytes);
});

it("refuses replacement when the prior archive contains an embedded backup without authenticated source provenance", () => {
  const root = workspace(), source = workspace();
  const nested = join(root, "extra");
  mkdirSync(nested);
  const inner = createBackup({ workspace: source, outFile: "inner.amcbackup" });
  copyFileSync(inner.outFile, join(nested, "retained.data"));
  const config = loadOpsPolicy(root);
  config.opsPolicy.backups.includePaths.push("extra");
  writeFileSync(opsPolicyPath(root), YAML.stringify(config));
  signOpsPolicy(root);
  const params = { workspace: root, outFile: "outer.amcbackup" };
  const { outFile } = createBackup(params);
  const original = readFileSync(outFile);
  expect(printBackup(outFile).files.map(file => file.path)).toContain("extra/retained.data");
  expect(() => createBackup(params)).toThrow(/unknown source/);
  expect(readFileSync(outFile)).toEqual(original);
});

it("keeps real backup bytes out of cache and log retention regardless of the archive filename", () => {
  const root = workspace();
  const params = { workspace: root, outFile: "source.amcbackup" };
  const archive = createBackup(params);
  const cache = join(root, ".amc", "cache"), logs = join(root, ".amc", "logs"), studio = join(root, ".amc", "studio");
  for (const dir of [cache, logs, studio]) mkdirSync(dir, { recursive: true });
  const backups = [join(cache, "old.AMCBACKUP"), join(cache, "renamed"), join(logs, "renamed.log"), join(studio, "console-snapshot.json")];
  const cacheFile = join(cache, "obsolete"), logFile = join(logs, "old.log");
  for (const path of backups) copyFileSync(archive.outFile, path);
  for (const path of [cacheFile, logFile]) writeFileSync(path, "ordinary expired data");
  for (const path of [...backups, cacheFile, logFile]) utimesSync(path, new Date(0), new Date(0));
  expect(pruneOpsCaches({ workspace: root, pruneConsoleSnapshotsDays: 1, pruneTransformSnapshotsDays: 1 }))
    .toMatchObject({ removedGenericCacheFiles: [cacheFile], removedConsoleSnapshots: [] });
  expect(rotateLogs({ workspace: root, logDir: logs, maxDays: 1, maxFileMb: 1 }).removed).toEqual([logFile]);
  for (const path of backups) expect(readFileSync(path)).toEqual(readFileSync(archive.outFile));
  const ledger = openLedger(root, { readonly: true });
  try {
    expect(ledger.getAllEvents().filter(row => row.payload_inline?.includes('"executor":"maintenance.cache-unlink"'))).toHaveLength(1);
  } finally { ledger.close(); }
  expect(() => createBackup({ ...params, outFile: join(cache, "new-archive") })).toThrow(/cache retention paths/);

  registerTenant({ tenantId: "acme", workspaceId: "archive", region: "eu-west-1" }, root);
  issueScopedLegalHold({ workspace: root, scope: { tenantId: "acme", workspaceIds: [], sessionIds: [], dataKinds: ["caches"] },
    reason: "cache only", issuedBy: "legal" });
  expect(createBackup(params).backupId).not.toBe(archive.backupId);
});
