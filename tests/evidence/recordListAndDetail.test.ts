import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { checkRecord } from "../../src/evidence/recordCheck.js";
import { describeRecord, recordWindow } from "../../src/evidence/recordDetail.js";
import { BadCursor, listRecords, RecordReader, recordQuery } from "../../src/evidence/recordList.js";
import { openLedger, type Ledger } from "../../src/ledger/ledger.js";
import { SessionService } from "../../src/session/sessionService.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinWorkspaceMonitor } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
let workspace: string, ledger: Ledger, owner: RecordReader, sessionId: string;
beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), "record-reader-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", "sqlite");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  pinWorkspaceMonitor(workspace);
  ledger = openLedger(workspace);
  owner = new RecordReader(ledger, new Set(["OWNER"]));
  sessionId = randomUUID();
  ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "amc" });
}, LOADED_MS);
afterEach(() => {
  ledger.close();
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

function add(auditType: string, meta: Record<string, unknown> = {}, payload = "") {
  return ledger.appendEvidence({ sessionId, runtime: "unknown", eventType: "audit", meta: { auditType, ...meta }, payload, inline: true });
}
function detail(id: string, reader = owner) {
  return describeRecord(reader, recordWindow(reader, id)!);
}

test("pagination keeps interleaved approval records together and binds the cursor to the search and reader", () => {
  const vote = { approvalRequestId: "req-7", decision: "DENY", agentId: "worker", username: "voter" };
  const first = add("APPROVAL_DECISION_RECORDED", vote);
  const middle = add("APPROVAL_REQUESTED", { ...vote, approvalRequestId: "req-8" });
  const last = add("APPROVAL_DECIDED", vote);
  const filters = recordQuery.parse({ agentId: "worker", kind: "decision", since: "0", limit: "1" });
  const page = listRecords(owner, filters);
  expect(page.records).toMatchObject([{ id: first, also: [last], sentence: "voter said no.", subject: { page: "approvals", id: "req-7" } }]);
  const cursor = page.nextCursor!;
  expect(cursor).toBeTruthy();
  add("APPROVAL_DECIDED", vote);
  expect(listRecords(owner, { ...filters, cursor })).toMatchObject({ nextCursor: null, records: [{ id: middle }] });
  expect(listRecords(owner, { ...filters, q: last.toUpperCase() }).records[0]?.id).toBe(first);
  expect(() => listRecords(owner, { ...filters, cursor, q: "new" })).toThrow(BadCursor);
  expect(() => listRecords(new RecordReader(ledger, new Set(["AUDITOR"])), { ...filters, cursor })).toThrow(BadCursor);
  expect(() => listRecords(owner, { ...filters, cursor: cursor.replace(/^\d+\.\d+/, "1.2") })).toThrow(BadCursor);
  expect(recordQuery.safeParse({ since: "4", until: "3" }).success).toBe(false);
  expect(detail(first).facts).toContainEqual({ name: "Decision", value: "DENY" });
}, LOADED_MS);

test("only owners can search account names, while auditors can inspect project facts", () => {
  const account = add("USER_CHANGE", { username: "account-x", actor: { osUser: "operator-x" }, action: "create" }, "account-x");
  const project = add("A4_STATE", { projectId: "project-x", agentId: "agent-x", a4Kind: "GATE_DECIDED", revisionNo: 3 }, "project-x");
  const auditor = new RecordReader(ledger, new Set(["AUDITOR"]));
  const viewer = new RecordReader(ledger, new Set(["VIEWER"]));
  expect(detail(account)).toMatchObject({ record: { sentence: "operator-x changed the account for account-x.", subject: { page: "users" } }, words: "account-x" });
  for (const reader of [viewer, auditor]) {
    expect(JSON.stringify(detail(account, reader))).not.toMatch(/account-x|operator-x/);
    expect(listRecords(reader, { q: "account-x", limit: 10 }).records).toEqual([]);
  }
  expect(JSON.stringify(detail(project, viewer))).not.toMatch(/project-x|agent-x/);
  expect(detail(project, auditor)).toMatchObject({ words: "project-x", metadata: { projectId: "project-x" },
    record: { kind: "decision", subject: { page: "a4Project", id: "project-x" } } });
  expect(detail(project, auditor).facts).toContainEqual({ name: "Revision", value: "3" });
  expect(recordWindow(owner, "absent")).toBeNull();
}, LOADED_MS);

test("the signer, words and both adjacent links can be checked independently", () => {
  const before = add("HUMAN_LOGIN_SUCCESS", { username: "local-reader" });
  const id = add("ASSURANCE_RUN_COMPLETED", { score: 0, status: "FAIL", runId: "run-4" }, "initial");
  const after = add("PRACTICE_V1", { phase: "review" });
  const window = recordWindow(owner, id)!;
  expect(detail(id)).toMatchObject({ before: { id: before }, after: { id: after }, words: "initial",
    signed: true, signingKey: expect.stringMatching(/^[a-f0-9]{64}$/), stored: { id, event_hash: window.row.event_hash } });
  expect(detail(id).facts).toContainEqual({ name: "Score", value: "0" });
  expect(checkRecord(owner, window)).toMatchObject({ ok: true, keyPinned: true, seal: "fits", text: "fits", before: "fits", after: "fits" });
  const edited = { ...window, row: { ...window.row, payload_inline: "edited" } };
  expect(checkRecord(owner, edited)).toMatchObject({ ok: false, text: "changed" });
  expect(describeRecord(owner, edited).text).toBe("changed");
  const pruned = { ...window, row: { ...window.row, payload_inline: null, payload_pruned: 1 } };
  expect(checkRecord(owner, pruned)).toMatchObject({ ok: false, text: "not-read" });
  expect(describeRecord(owner, pruned).text).toBe("removed");
  const unsigned = { ...window, row: { ...window.row, writer_sig: "unsigned" } };
  expect(checkRecord(owner, unsigned)).toMatchObject({ ok: false, seal: "none" });
  expect(describeRecord(owner, unsigned)).toMatchObject({ signed: false, signingKey: null });
  expect(checkRecord(owner, { ...window, row: { ...window.row, meta_json: "{}" } })).toMatchObject({ ok: false, seal: "broken" });
  expect(checkRecord(owner, { ...window, before: window.after, after: window.before })).toMatchObject({
    ok: false, seal: "fits", before: "broken", after: "broken" });
  expect(checkRecord(owner, recordWindow(owner, after)!).after).toBe("last");
}, LOADED_MS);

test("a release shows the matching stop scope, and an agent freeze names the person in its payload", () => {
  const stop = add("KILL_SWITCH_ACTIVATED", { killId: "stop-1", scope: { kind: "workspace" }, mode: "stop_all", issuedBy: "issuer" });
  add("KILL_SWITCH_ACTIVATED", { killId: "stop-2", scope: { kind: "agent", id: "worker" } });
  const release = add("KILL_SWITCH_RELEASED", { killId: "stop-1", releasedBy: "reviewer" });
  const freeze = add("FLEET_AGENT_FROZEN", { agentId: "default" }, JSON.stringify({ frozenBy: "tester", reason: "check", incidentId: "case-3" }));
  expect(detail(stop).record.sentence).toBe("A stop took effect for the whole workspace.");
  expect(detail(release)).toMatchObject({ record: { who: "reviewer", subject: { page: "stop-all", id: "stop-1" } },
    facts: expect.arrayContaining([{ name: "Scope", value: "workspace" }, { name: "Mode", value: "stop_all" }]) });
  expect(detail(freeze).record.sentence).toBe("tester stopped an agent.");
  expect(detail(freeze).facts).toContainEqual({ name: "Report", value: "case-3" });
  expect(listRecords(owner, { limit: 1, agentId: "default", until: Date.now(), q: "TESTER" }).records.map(r => r.id)).toEqual([freeze]);
}, LOADED_MS);

test("tool results pair by call and answer blocks share a single entry with their seal", () => {
  const chat = new SessionService(workspace);
  chat.open({ agentId: "default", harnessVersion: "records", compositionDigest: "fixture", policyDigest: "fixture" });
  try {
    chat.startTurn({ trigger: "user" });
    chat.startStep();
    const context = chat.recordUserMessage("added context");
    const call = chat.recordToolCall({ toolCallId: "read-1", toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
    const result = chat.recordToolResult({ toolCallId: "read-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "value" });
    const answer = chat.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "answer", stopReason: "end_turn" });
    chat.endStep({ stopReason: "end_turn", usage: null });
    chat.endTurn({ reason: "complete" });
    chat.sealTurn();
    expect(detail(context.eventId).record.sentence).toBe("A message went to the AI.");
    expect(detail(call.eventId).facts).toContainEqual({ name: "Result", value: "OK" });
    expect(detail(result.eventId).facts).toContainEqual({ name: "Tool", value: "fs.read" });
    const records = listRecords(owner, { agentId: "default", limit: 50 }).records;
    expect(records.find(r => r.id === call.eventId)).toMatchObject({ also: [result.eventId], kind: "action" });
    expect(records.find(r => r.id === answer.eventId)?.also).toHaveLength(2);
    expect(records.some(r => r.id === result.eventId)).toBe(false);
  } finally { chat.disposeWithoutClosing(); }
}, LOADED_MS);

test("a receipt from another event cannot authenticate the same answer twice", () => {
  const answer = () => ledger.appendEvidenceWithReceipt({ sessionId, runtime: "unknown", eventType: "llm_response",
    payload: "same answer", inline: true, meta: { agentId: "default", trustTier: "OBSERVED" },
    receipt: { kind: "llm_response", agentId: "default", providerId: "stub", model: "test", bodySha256: sha256Hex("same answer") } });
  const first = answer(), second = answer();
  const original = recordWindow(owner, second.id)!;
  expect(checkRecord(owner, original).ok).toBe(true);
  const meta = JSON.parse(original.row.meta_json) as Record<string, unknown>;
  const replaced = { ...original.row, meta_json: JSON.stringify({ ...meta, receipt: first.receipt, receipt_id: first.receiptId, receipt_sha256: first.receiptSha256 }) };
  expect(checkRecord(owner, { ...original, row: replaced })).toMatchObject({ ok: false, seal: "broken", text: "fits" });
}, LOADED_MS);
