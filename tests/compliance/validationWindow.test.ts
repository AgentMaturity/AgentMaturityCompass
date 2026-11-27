import { existsSync, mkdtempSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { verifyAgentRun } from "../../src/agent/runReport.js";
import { collectValidationEvidence } from "../../src/compliance/validationEvidenceInputs.js";
import { validationOperationsVerifier } from "../../src/compliance/validationOperationsRows.js";
import { captureValidationLedgerSnapshot, openValidationLedgerSnapshot, readValidationSessionRows } from "../../src/compliance/validationSessionStore.js";
import { collectValidationSessions } from "../../src/compliance/validationSessions.js";
import { openLedger } from "../../src/ledger/ledger.js";
import * as ledgerVerification from "../../src/ledger/ledgerVerification.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { jsonlEventsPath } from "../../src/persistence/jsonl/jsonlEventLog.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";

const roots: string[] = [];
const agentId = "review-agent";
const digest = sha256Hex("window fixture");

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    lockVault(root);
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function init(): string {
  const workspace = mkdtempSync(join(tmpdir(), "amc-c9-window-"));
  roots.push(workspace);
  vi.stubEnv("AMC_HOME", join(workspace, "fixture-home"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", mkdtempSync(join(tmpdir(), "amc-control-checkpoints-"))); // outside the workspace: the checkpoint root may not live in it
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-window-test-fixture");
  initWorkspace({ workspacePath: workspace, agentId, trustBoundaryMode: "isolated", witnessing: false });
  return workspace;
}

function collect(workspace: string, since = 0) {
  return collectValidationSessions({ workspace, agentId, now: Date.now(), since });
}

function native(workspace: string, sessionId: string, close: boolean, backend: "sqlite" | "jsonl" = "sqlite") {
  const service = new SessionService(workspace, openSessionEventStore(workspace, backend));
  try {
    service.open({ sessionId, agentId, harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
    if (close) service.close({ reason: "completed" });
  } finally {
    service.disposeWithoutClosing();
  }
}

test("collects a JSONL package without creating a missing SQLite ledger", async () => {
  const workspace = init();
  const sessionId = "jsonl-without-operations";
  native(workspace, sessionId, true, "jsonl");
  const database = join(workspace, ".amc/evidence.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) rmSync(database + suffix, { force: true });
  const evidence = await collectValidationEvidence({ workspace, agentId, since: 0, now: Date.now() });
  expect(evidence.verified).toContainEqual(expect.objectContaining({
    reference: expect.objectContaining({ kind: "session-chain", id: sessionId })
  }));
  expect(evidence.mappingContext?.reader().ownKeyIds).toContain(sha256Hex(evidence.mappingContext!.monitorKeys[0]!));
  expect(existsSync(database)).toBe(false);
});

test("selects recent system rows from one long session with only the issuance verdict as its full-ledger pass", async () => {
  const workspace = init();
  const ledger = openLedger(workspace);
  const older = Date.now() - 86_400_000;
  let recentId: string;
  try {
    ledger.startSession({ sessionId: "system", runtime: "amc", binaryPath: "amc", binarySha256: digest });
    ledger.appendEvidenceBatch(Array.from({ length: 4001 }, () => ({
      sessionId: "system", runtime: "amc" as const, eventType: "audit" as const, ts: older,
      meta: { auditType: "POLICY_VIOLATION", source: "native" }
    })), { autoLink: false });
    recentId = ledger.appendEvidence({ sessionId: "system", runtime: "amc", eventType: "audit",
      meta: { auditType: "POLICY_VIOLATION", source: "native" } });
    ledger.sealSession("system");
  } finally {
    ledger.close();
  }
  const full = vi.spyOn(ledgerVerification, "verifyLedgerIntegrity");
  const result = await collect(workspace, older + 1);
  expect(result.verified.filter(item => item.reference.kind === "ledger-event").map(item => item.reference.id)).toEqual([recentId]);
  // M2-5: rows are labelled verified only after one fresh whole-ledger verdict (the issuance verdict); the window still
  // selects the rows without materialising the store.
  expect(full).toHaveBeenCalledTimes(1);
  await expect(collect(workspace, older)).rejects.toThrow(/system.*4000 rows.*--since/i);
}, 60_000);

test.each(["sqlite", "jsonl"] as const)("preserves the strict %s verifier's behavior with a second session open", async backend => {
  const workspace = init();
  native(workspace, "sealed-target", true, backend);
  const clean = await collect(workspace);
  expect(clean.verified.find(item => item.reference.kind === "session-chain")?.reference.id).toBe("sealed-target");
  native(workspace, "open-blocker", false, backend);
  const direct = await verifyAgentRun(workspace, "sealed-target");
  const outcome = await collect(workspace);
  expect(direct.ok).toBe(backend === "jsonl");
  expect(outcome.unverifiable.find(item => item.id === "open-blocker")?.reason).toMatch(/open-blocker.*close or seal/i);
  if (backend === "jsonl") {
    expect(outcome.verified.find(item => item.reference.kind === "session-chain")?.reference.id).toBe("sealed-target");
  } else {
    expect(direct.unfinalizedSessions).toContain("open-blocker");
    expect(outcome.unverifiable.find(item => item.id === "sealed-target")?.reason).toMatch(/open-blocker.*close or seal/i);
  }
});

test.each(["", "-journal"])("refuses SQLite capture beyond 64 MiB including sidecar %s", suffix => {
  const workspace = init();
  const path = join(workspace, `.amc/evidence.sqlite${suffix}`);
  if (suffix) writeFileSync(path, "");
  truncateSync(path, 64 * 1024 * 1024 + (suffix ? 0 : 1));
  const read = vi.fn();
  expect(() => openValidationLedgerSnapshot(workspace, read)).toThrow(/SQLite.*64 MiB/i);
  expect(read).not.toHaveBeenCalled();
});

test("retains only projected rows and boundary records for a straddling native session", () => {
  const workspace = init();
  native(workspace, "straddling-native", true, "jsonl");
  const before = readValidationSessionRows(workspace, "jsonl", { since: 0, now: Date.now() });
  const first = before.events.find(event => event.session_id === "straddling-native" && event.event_type === "session/open");
  const last = before.events.find(event => event.session_id === "straddling-native" && event.event_type === "session/close");
  expect(first).toBeDefined();
  expect(last).toBeDefined();
  // Deliberately synthetic rows to check capture only. The full verifier would refuse their signatures.
  const oldRows = Array.from({ length: 4000 }, (_, i) => ({ ...first!, id: `old-native-${i}`, ts: last!.ts - 1 }));
  const complete = [{ ...first!, ts: last!.ts - 1 }, ...oldRows, last!];
  writeFileSync(jsonlEventsPath(workspace), complete.map(event => JSON.stringify(event)).join("\n"));
  const selected = readValidationSessionRows(workspace, "jsonl", { since: last!.ts, now: last!.ts });
  expect(selected.events.map(event => event.id)).toEqual([last!.id]);
  expect(selected.boundaries.get("straddling-native")).toMatchObject({ first: { id: first!.id }, last: { id: last!.id } });
});

test("native verification pairs a request before the window and refuses a changed capture", async () => {
  const workspace = init();
  const sessionId = "straddling-approval";
  const current = Date.now();
  let now = current - 2000;
  const time = vi.spyOn(Date, "now").mockImplementation(() => now);
  const service = new SessionService(workspace, openSessionEventStore(workspace, "sqlite"));
  try {
    service.open({ sessionId, agentId, harnessVersion: "fixture", compositionDigest: digest, policyDigest: digest });
    service.startTurn({ trigger: "user" });
    service.startStep();
    service.recordApproval({ phase: "request", approvalId: "read", toolCallId: "tool-read", question: "Review read?" });
    now = current;
    service.recordApproval({ phase: "answer", approvalId: "read", answer: "allow", answeredBy: "fixture-human",
      approvalRequestId: "apprreq_window" });
    service.endStep({ stopReason: "end_turn", usage: null });
    service.endTurn({ reason: "complete" });
    service.sealTurn();
    service.close({ reason: "completed" });
  } finally {
    service.disposeWithoutClosing();
    time.mockRestore();
  }
  const verifyLedger = ledgerVerification.verifyLedgerIntegrity;
  const full = vi.spyOn(ledgerVerification, "verifyLedgerIntegrity");
  const result = await collect(workspace, current);
  expect(result.verified.find(item => item.reference.kind === "approval")?.reference.facts.recordedRequestId).toBe("apprreq_window");
  expect(full).toHaveBeenCalledTimes(2); // the issuance verdict, then verifyAgentRuns' own pass for the native session
  full.mockImplementationOnce((root, options) => {
    const proof = verifyLedger(root, options);
    const future = new Date(current + 60_000);
    utimesSync(join(workspace, ".amc/evidence.sqlite"), future, future);
    return proof;
  });
  const changed = await collect(workspace, current);
  expect(changed.verified).toHaveLength(0);
  expect(changed.unverifiable).toContainEqual({ kind: "session-chain", id: "workspace",
    reason: "The evidence inputs changed or the ledger snapshot could not be captured safely." });
});

test("reads captured rows independently of later live database writes", () => {
  const workspace = init();
  const writer = openLedger(workspace);
  try {
    writer.startSession({ sessionId: "capture", runtime: "amc", binaryPath: "amc", binarySha256: digest });
    const earlier = writer.appendEvidence({ sessionId: "capture", runtime: "amc", eventType: "audit" });
    const snapshot = captureValidationLedgerSnapshot(workspace)!;
    try {
      const later = writer.appendEvidence({ sessionId: "capture", runtime: "amc", eventType: "audit" });
      expect(snapshot.ledger.getAllEvents().filter(row => row.session_id === "capture").map(row => row.id)).toEqual([earlier]);
      expect(writer.getAllEvents().filter(row => row.session_id === "capture").map(row => row.id)).toEqual([earlier, later]);
    } finally {
      snapshot.close();
    }
  } finally {
    writer.close();
  }
});

test("selected operations rows require their payload and bound receipt", () => {
  const workspace = init();
  const ledger = openLedger(workspace);
  try {
    ledger.startSession({ sessionId: "receipt", runtime: "amc", binaryPath: "amc", binarySha256: digest });
    const payload = '{"auditType":"POLICY_VIOLATION"}';
    const added = ledger.appendEvidenceWithReceipt({ sessionId: "receipt", runtime: "amc", eventType: "audit", payload, inline: true,
      meta: { agentId, auditType: "POLICY_VIOLATION" },
      receipt: { kind: "tool_result", agentId, providerId: "test", model: null, bodySha256: sha256Hex(payload) } });
    const row = ledger.getEventById(added.id)!;
    const check = validationOperationsVerifier(workspace);
    expect(check([row])).toBe(true);
    expect(check([{ ...row, payload_inline: "modified payload" }])).toBe(false);
    const { receipt, ...meta } = JSON.parse(row.meta_json);
    expect(typeof receipt).toBe("string");
    expect(check([{ ...row, meta_json: JSON.stringify(meta) }])).toBe(false);
    expect(check([{ ...row, meta_json: JSON.stringify({ ...meta, receipt: "modified" }) }])).toBe(false);
    expect(check([{ ...row, meta_json: JSON.stringify({ ...meta, receipt, amcReceiptAuthority: {} }) }])).toBe(false);
    expect(check([{ ...row, archived: 1 }])).toBe(false);
  } finally {
    ledger.close();
  }
});
