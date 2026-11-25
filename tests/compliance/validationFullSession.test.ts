import { mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import YAML from "yaml";
import { verifyAgentRun, verifyAgentRuns } from "../../src/agent/runReport.js";
import { captureValidationEvidenceKeys } from "../../src/compliance/validationEvidenceKeys.js";
import { readValidationSessionRows } from "../../src/compliance/validationSessionStore.js";
import { collectValidationSessions } from "../../src/compliance/validationSessions.js";
import { getSigningPublicKeyPem } from "../../src/keys/signingKeys.js";
import { closeLedgerDataKeys, rotateDataKey } from "../../src/ledger/encryption/dataKeys.js";
import { isEncryptedField } from "../../src/ledger/encryption/ledgerCipher.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { appendOpsAuditEvent } from "../../src/ops/audit.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { jsonlEventsPath, readEventRows } from "../../src/persistence/jsonl/jsonlEventLog.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { verifyMonitorTrustRoot, verifyStoredSessionEventMetadata, verifyStoredSessionEvents } from "../../src/persistence/sessionStoreVerification.js";
import { REWIND_INTENDED_AUDIT } from "../../src/session/sessionRewind.js";
import { SessionService } from "../../src/session/sessionService.js";
import { withContainedBlobReads } from "../../src/storage/blobs/blobStore.js";
import { workspaceSelfTrust } from "../../src/trust/trustContext.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { context, distrustEntry } from "../trust/trustFixtures.js";

const workspaces: string[] = [];
afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    closeLedgerDataKeys(workspace);
    lockVault(workspace);
    rmSync(workspace, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function fixtureWorkspace(): string {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-c9-full-session-")));
  workspaces.push(workspace);
  for (const key of ["AMC_SESSION_STORE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_NO_SIGN"]) vi.stubEnv(key, undefined);
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "validation-session-fixture");
  initWorkspace({ workspacePath: workspace, agentId: "fixture-agent", trustBoundaryMode: "isolated", witnessing: false });
  return workspace;
}

function recordSession(workspace: string, sessionId: string, agentId = "fixture-agent", auditMetadata: readonly Record<string, unknown>[] = []): void {
  const digest = sha256Hex("fixture");
  const service = new SessionService(workspace, openSessionEventStore(workspace, "jsonl"));
  try {
    service.open({ sessionId, agentId, harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
    service.startTurn({ trigger: "user" });
    service.startStep();
    service.recordProjectedEvidence({ eventType: "audit", payload: "A".repeat(60_000),
      meta: { agentId, auditType: "TOOL_CALL_DENIED", denialStage: "guard" } });
    for (const meta of auditMetadata) service.recordProjectedEvidence({ eventType: "audit", payload: "", meta });
    service.endStep({ stopReason: "end_turn", usage: null });
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    service.close({ reason: "completed" });
  } finally {
    service.disposeWithoutClosing();
  }
}

async function recordEncryptedInlineSession(workspace: string, sessionId: string): Promise<string> {
  const policy = loadOpsPolicy(workspace);
  writeFileSync(opsPolicyPath(workspace), YAML.stringify({
    ...policy, opsPolicy: { ...policy.opsPolicy, encryption: { ...policy.opsPolicy.encryption, ledgerEncryptionEnabled: true } }
  }));
  signOpsPolicy(workspace);
  await rotateDataKey(workspace);
  const ledger = openLedger(workspace);
  const store = openSessionEventStore(workspace, "sqlite");
  const append = store.appendSessionEvent.bind(store);
  // Keep the native envelope and seal, but exercise the SQLite verifier's encrypted-inline row format.
  vi.spyOn(store, "appendSessionEvent").mockImplementation(input =>
    input.eventType === "audit" ? ledger.appendEvidenceDetailed({ ...input, inline: true }) : append(input));
  const service = new SessionService(workspace, store);
  try {
    const digest = sha256Hex("fixture");
    service.open({ sessionId, agentId: "fixture-agent", harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
    const { eventId } = service.recordProjectedEvidence({
      eventType: "audit", payload: "encrypted fixture", meta: { auditType: "TOOL_CALL_DENIED", denialStage: "guard" }
    });
    service.close({ reason: "completed" });
    const row = ledger.getAllEvents().find(event => event.id === eventId);
    expect(isEncryptedField(row?.payload_inline)).toBe(true);
    return eventId;
  } finally {
    service.disposeWithoutClosing();
    ledger.close();
  }
}

test("a signed rewind that cites a missing checkpoint blocks batch validation evidence", async () => {
  const workspace = fixtureWorkspace();
  const sessionId = "broken-rewind";
  recordSession(workspace, sessionId);
  const collect = () => collectValidationSessions({ workspace, agentId: "fixture-agent", since: 0, now: Date.now() });
  expect((await collect()).verified).toContainEqual(expect.objectContaining({
    reference: expect.objectContaining({ kind: "session-chain", id: sessionId })
  }));
  appendOpsAuditEvent({
    workspace, auditType: REWIND_INTENDED_AUDIT, subjectId: sessionId,
    payload: { v: 1, sessionId, toTurn: 1, files: [{ checkpointEventId: "missing-checkpoint", commitmentEventId: null, action: "restore" }] }
  });
  expect(await verifyAgentRuns(workspace, [sessionId])).toEqual([expect.objectContaining({
    sessionId, ok: false, ledgerOk: true, sessionChainErrors: [expect.stringContaining("cites checkpoint row missing-checkpoint")]
  })]);
  const rejected = await collect();
  expect(rejected.verified.filter(({ reference }) => reference.facts.sessionId === sessionId)).toEqual([]);
  expect(rejected.unverifiable).toContainEqual(expect.objectContaining({ kind: "session-chain", id: sessionId }));
});

const erasureReference = { requestId: "fixture-request", erasedTs: 1, latest: true,
  carrierEventId: "fixture-attachment", commitmentEventId: "fixture-commitment" };

test.each([
  { name: "signed erasure", findings: { status: "verified-with-erasure", erasedReferences: [erasureReference] },
    reason: "A model input was erased under a signed request. AMC could not rebuild the recorded model request." },
  { name: "restored input", findings: { status: "restored-after-erasure", erasedReferences: [erasureReference],
    restoredAfterErasure: [{ reference: erasureReference.carrierEventId, requestId: erasureReference.requestId, erasedAt: "1970-01-01T00:00:00.001Z" }] },
    reason: "A model input erased under a signed request is present again." },
  { name: "unanchored erasure record", findings: { unanchoredErasureRecords: [{ ...erasureReference, presence: "present" }] },
    reason: "A signed erasure record names a model input. Its monitor key needs an independent pin." }
] as const)("names a $name without admitting the affected evidence to validation packages", async ({ findings, reason }) => {
  const workspace = fixtureWorkspace(), sessionId = "erased-input";
  recordSession(workspace, sessionId);
  const authority = captureValidationEvidenceKeys(workspace);
  const [proof] = await verifyAgentRuns(workspace, [sessionId], authority.ledgerTrust);
  expect(proof?.ok).toBe(true);
  const anchored = !("unanchoredErasureRecords" in findings);
  const batch = vi.spyOn(await import("../../src/agent/runReport.js"), "verifyAgentRuns").mockResolvedValueOnce([{
    ...proof!, ok: false, trustRoot: { ...proof!.trustRoot, anchored }, ...findings
  }]);
  try {
    const rejected = await collectValidationSessions({ workspace, agentId: "fixture-agent", since: 0, now: Date.now(), validationAuthority: authority });
    expect(rejected.verified.filter(({ reference }) => reference.facts.sessionId === sessionId)).toEqual([]);
    expect(rejected.unverifiable).toContainEqual({ kind: "session-chain", id: sessionId, reason });
  } finally { batch.mockRestore(); }
});

test("a locked vault leaves an otherwise valid signed inline payload unevaluated and blocks validation evidence", async () => {
  const workspace = fixtureWorkspace();
  const sessionId = "locked-inline-payload";
  const eventId = await recordEncryptedInlineSession(workspace, sessionId);
  const authority = captureValidationEvidenceKeys(workspace);
  const collect = () => collectValidationSessions({
    workspace, agentId: "fixture-agent", since: 0, now: Date.now(), validationAuthority: authority
  });
  expect((await collect()).verified).toContainEqual(expect.objectContaining({
    reference: expect.objectContaining({ kind: "session-chain", id: sessionId })
  }));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "");
  closeLedgerDataKeys(workspace);
  lockVault(workspace);
  expect(await verifyAgentRuns(workspace, [sessionId], authority.ledgerTrust)).toEqual([expect.objectContaining({
    sessionId, ledgerOk: true,
    payloadsNotEvaluated: [`Event ${eventId} payload not evaluated: the ledger key is unavailable here`]
  })]);
  const rejected = await collect();
  expect(rejected.verified.filter(({ reference }) => reference.facts.sessionId === sessionId)).toEqual([]);
  expect(rejected.unverifiable).toContainEqual(expect.objectContaining({ kind: "session-chain", id: sessionId }));
});

test("a corrupted stored payload removes every reference from its session", async () => {
  const workspace = fixtureWorkspace();
  const agentId = "fixture-agent";
  const sessionId = "retained-payload";
  recordSession(workspace, sessionId, agentId);
  const collect = () => collectValidationSessions({ workspace, agentId, since: 0, now: Date.now() });
  const before = await collect();
  expect(before.verified.map(({ reference }) => reference.kind)).toEqual(expect.arrayContaining(["session-chain", "run-signing", "tamper-test", "guard-denial", "ledger-event"]));
  const keyId = sha256Hex(getSigningPublicKeyPem(workspace, "ledger-row"));
  const validationAuthority = captureValidationEvidenceKeys(workspace, context({ distrust: [distrustEntry(keyId)] }));
  expect((await collectValidationSessions({ workspace, agentId, since: 0, now: Date.now(), validationAuthority })).verified).toEqual([]);
  const direct = await verifyAgentRun(workspace, sessionId);
  expect(direct.ok).toBe(true);
  expect(await verifyAgentRuns(workspace, [sessionId])).toEqual([direct]);
  const stored = readEventRows(workspace).find(row => row.session_id === sessionId && row.event_type === "audit");
  expect(stored?.payload_inline).toBeNull();
  const path = stored?.payload_path ?? stored?.canonical_payload_path;
  expect(path).toBeTruthy();
  writeFileSync(join(workspace, path!), "corrupted fixture payload");
  const corrupted = await verifyAgentRun(workspace, sessionId);
  expect(corrupted.ok).toBe(false);
  expect(await verifyAgentRuns(workspace, [sessionId])).toEqual([corrupted]);
  expect((await collect()).verified.filter(({ reference }) => reference.facts.sessionId === sessionId)).toEqual([]);
});

test("the full shared verifier rejects signed invalid replay and a missing retained blob", () => {
  const workspace = fixtureWorkspace();
  recordSession(workspace, "invalid-replay", "fixture-agent", [
    { auditType: "CONTEXT_OVERFLOW_RECOVERY", decision: "retry" },
    { auditType: "NATIVE_ROUTE_FAILOVER", decision: "switch" }
  ]);
  const rows = readEventRows(workspace);
  const signedAudit = rows.find(row => row.payload_path !== null)!;
  const mismatched = JSON.parse(signedAudit.meta_json);
  mismatched.amcSession.sessionId = "another-fixture-session";
  const wrongRow = { ...signedAudit, payload_path: null, canonical_payload_path: null, meta_json: JSON.stringify(mismatched) };
  expect(verifyStoredSessionEvents(workspace, rows.map(row => row === signedAudit ? wrongRow : row)).errors).toEqual(expect.arrayContaining([
    expect.stringContaining(`Event ${signedAudit.id} payload hash mismatch`),
    expect.stringContaining(`Event ${signedAudit.id} session envelope sessionId mismatch`)
  ]));
  const changedInline = { ...signedAudit, payload_inline: "changed inline payload" };
  expect(verifyStoredSessionEvents(workspace, rows.map(row => row === signedAudit ? changedInline : row)).errors)
    .toContain(`Event ${signedAudit.id} payload hash mismatch`);
  const originalInline = { ...signedAudit, payload_inline: "A".repeat(60_000) };
  expect(verifyStoredSessionEvents(workspace, rows.map(row => row === signedAudit ? originalInline : row)).errors)
    .not.toContain(`Event ${signedAudit.id} payload hash mismatch`);
  expect(withContainedBlobReads(1, () => verifyStoredSessionEvents(workspace, rows)).errors)
    .toContain(`Event ${signedAudit.id} payload authentication failed`);
  unlinkSync(join(workspace, signedAudit.payload_path!));
  const proof = verifyStoredSessionEvents(workspace, rows);
  expect(proof.ok).toBe(false);
  expect(proof.errors).toEqual(expect.arrayContaining([
    expect.stringMatching(/Missing blob file for event/),
    expect.stringMatching(/Session overflow retry invalid: .*retries without naming a failure/),
    expect.stringMatching(/Session route switch invalid: .*declared no fallback routes/)
  ]));
  const errors: string[] = [];
  expect(verifyMonitorTrustRoot(join(workspace, "missing-workspace"), "0".repeat(64), errors).anchored).toBe(false);
  expect(errors).toEqual([expect.stringMatching(/no monitor public key present/)]);
});

test("streams the selected time window and refuses a complete oversized window without a prefix", async () => {
  const workspace = fixtureWorkspace();
  recordSession(workspace, "current");
  const recentRows = readEventRows(workspace);
  expect(recentRows.length).toBeGreaterThan(0);
  const cutoff = recentRows.at(-1)!.ts;
  // Unauthenticated historical fixtures exercise only the selector. Whole-store integrity is checked separately.
  const old = JSON.stringify({ ...recentRows[0], session_id: "outside-window", ts: cutoff - 1 });
  writeFileSync(jsonlEventsPath(workspace), `${`${old}\n`.repeat(4001)}${recentRows.map(row => JSON.stringify(row)).join("\n")}`);
  expect(readValidationSessionRows(workspace, "jsonl", { since: cutoff, now: cutoff }).events.map(row => row.id))
    .toEqual(recentRows.filter(row => row.ts === cutoff).map(row => row.id));
  await expect(collectValidationSessions({ workspace, agentId: "fixture-agent", since: cutoff - 1, now: cutoff }))
    .rejects.toThrow(/4000 rows.*narrower --since/);
  writeFileSync(jsonlEventsPath(workspace), Buffer.alloc(16 * 1024 * 1024 + 1, " "));
  expect(() => readValidationSessionRows(workspace, "jsonl", { since: cutoff, now: cutoff }))
    .toThrow(/16 MiB line limit/);
});

test("bounded metadata verifier returns the committed key and refuses a mismatching pin or rejected trust", () => {
  const workspace = fixtureWorkspace();
  recordSession(workspace, "local-key");
  const rows = readEventRows(workspace);
  const pem = getSigningPublicKeyPem(workspace, "ledger-row");
  const fingerprint = sha256Hex(pem);
  const local = { localAuthorityOnly: true } as const;
  expect(verifyStoredSessionEventMetadata(workspace, rows, local)).toMatchObject({ ok: true, localRowKeys: [pem] });
  expect(verifyStoredSessionEventMetadata(workspace, rows, { ...local, expectedMonitorFingerprint: "0".repeat(64) }))
    .toMatchObject({ ok: false, errors: [expect.stringMatching(/does not match the independent pin/)] });
  const rejected = { ...workspaceSelfTrust(workspace), mode: "pinned" as const, explicitPins: [] };
  expect(verifyStoredSessionEventMetadata(workspace, rows, { ...local, expectedMonitorFingerprint: fingerprint, trust: rejected }))
    .toMatchObject({ ok: false, errors: [expect.stringMatching(/was not admitted/)] });
  vi.stubEnv("AMC_HOME", join(workspace, "fresh-amc-home"));
  expect(verifyStoredSessionEventMetadata(workspace, rows, local))
    .toMatchObject({ ok: false, errors: [expect.stringMatching(/Pin the current workspace ledger key/)] });
  expect(verifyStoredSessionEventMetadata(workspace, rows, { ...local, expectedMonitorFingerprint: fingerprint }))
    .toMatchObject({ ok: true, localRowKeys: [pem] });
});

test("unbounded and bounded JSONL event reads share a path and allow a missing log", () => {
  const workspace = fixtureWorkspace();
  expect(readEventRows(workspace)).toEqual([]);
  expect(readEventRows(workspace, 1024)).toEqual([]);
  const store = openSessionEventStore(workspace, "jsonl");
  store.close();
  writeFileSync(jsonlEventsPath(workspace), "{malformed}");
  expect(() => readEventRows(workspace)).toThrow();
  expect(() => readEventRows(workspace, 1024)).toThrow();
});
