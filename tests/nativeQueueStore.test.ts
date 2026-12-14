import { generateKeyPairSync, randomUUID } from "node:crypto";
import jcs from "canonicalize";
import * as files from "../src/attest/fileCheck.js";
import { ed25519Signer, signDsse } from "../src/attest/dsse.js";
import { recorderScope } from "../src/attest/replyLedger.js";
import { issuanceContext } from "../src/ledger/issuanceVerification.js";
import { getPublicKeyPem } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";
import { observedWork, renderWork } from "../src/outcomes/observedWork.js";
import { openActionJournal } from "../src/actions/actionJournal.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { openLedger } from "../src/ledger/ledger.js";
import { lockVault } from "../src/vault/vault.js";
import { queueView, taskQueue } from "../src/studio/taskQueueStore.js";
import { nativeTaskId } from "../src/studio/nativeTaskDescriptors.js";

let workspace: string;
const owner = "session:LOCAL_USER:fixture";
const input = () => ({ agentId: "default", provider: "stub" as const, tools: "none" as const,
  clientRequestId: randomUUID(), prompt: "Private fictional example 3012", detached: true as const });
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "queue-test-only-local");
  workspace = mkdtempSync(join(tmpdir(), "amc-native-queue-"));
  vi.stubEnv("AMC_HOME", join(workspace, "fixture-home"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
});
afterEach(() => { lockVault(workspace); vi.unstubAllEnvs(); });

test.each(["passed", "did-not-pass"] as const)("earlier %s decisions have no read links and cannot hide other agents' records", status => {
  const queue = taskQueue(workspace), hash = sha256Hex("fixture-only"), sessionId = randomUUID();
  vi.stubEnv("AMC_EXPECTED_MONITOR_FINGERPRINT", sha256Hex(getPublicKeyPem(workspace, "monitor")));
  const validation = { configSha256: hash, checkIds: ["fixture"] };
  const request = { ...input(), agentId: "earlier", tools: "workspace" as const, toolsDigest: hash, validation };
  const claim = queue.advance(queue.accept(owner, request), "CLAIMED");
  const key = ed25519Signer(generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString());
  const review = files.fileReview(claim.taskId, claim.acceptedId, claim.claimId, validation);
  const verifier = files.fileSetup.parse({ ...recorderScope(workspace, issuanceContext(workspace).trust, review, hash),
    issuedAt: Date.now(), verifierKeyPem: key.publicKeyPem, schema: "amc.file-reservation/v1" });
  const running = queue.advance(claim, "RUNNING", { verifier, sessionId, epoch: 1 });
  const old = { schema: "amc.file-verdict/v1", role: "verifier", scope: "file-digests", count: 1,
    reservation: files.fileDigest(verifier), runDigest: hash, sessionSha256: sha256Hex(sessionId), recordedAt: Date.now(),
    textDigest: hash, detector: "amc-claim/1", claimed: true, status } as const;
  const proof = files.fileProof.parse(signDsse("application/vnd.amc.file-verdict.v1+json", Buffer.from(jcs(old)!), key));
  const state = status === "passed" ? "VERIFIED" : "NOT_VERIFIED";
  const finish = () => queue.advance(running, state, { proof, teardown: "sealed" });
  // Simulate the previous writer's validation during the one original append. Read through the real upgraded verifier.
  const writer = vi.spyOn(files, "verifyFileProof").mockReturnValue({ ...old, actionEventIds: [] } as files.FileVerdict);
  try { finish(); } finally { writer.mockRestore(); }
  expect(() => files.verifyFileProof(verifier, proof, sessionId, Date.now())).toThrow();
  const head = queue.read(claim.taskId)!;
  expect(queueView(head)).toMatchObject({ state: "NOT_VERIFIED", reason: "UNLINKED_VERDICT" });
  expect(queueView(head).verdict).toBeUndefined();
  const journal = openActionJournal(workspace), executionId = randomUUID();
  try {
    journal.request({ executionId, agentId: "default", toolName: "fs.read", actionClass: "READ_ONLY",
      sessionId: randomUUID(), callId: randomUUID(), parentExecutionId: null, idempotencyKey: null });
    journal.deny(executionId, "fixture_denial");
  } finally { journal.close(); }
  const ledger = openLedger(workspace);
  try {
    const events = ledger.getEventsBetween(0, Date.now());
    const mine = observedWork(ledger, "earlier", events);
    expect(mine).toMatchObject({ status: "unavailable", verdicts: [], unlinkedEventIds: [head.eventId] });
    expect(renderWork({ observedWork: mine }).join("\n")).toContain(head.eventId);
    expect(observedWork(ledger, "default", events)).toMatchObject({ status: "checked", verdicts: [],
      sample: { passed: 0 }, actionCounts: { denied: 1 }, actions: [{ state: "denied", trust: "OBSERVED" }] });
  } finally { ledger.close(); }
});

test("only a signed queue head can change the pending task, even after a stale index or a lost acknowledgement", () => {
  const first = taskQueue(workspace), second = taskQueue(workspace), body = input();
  const queued = first.accept(owner, body);
  const id = nativeTaskId(owner, body.clientRequestId);
  expect(queued.taskId).toBe(id);
  const retry = second.accept(owner, body);
  expect(retry.digest).toBe(queued.digest);
  expect(() => first.accept(owner, { ...body, prompt: "a changed purpose" })).toThrow(/different/i);
  expect(() => first.advance(queued, "VERIFIED", { teardown: "sealed" })).toThrow(/transition/i);
  const claimed = first.advance(queued, "CLAIMED");
  expect(() => first.advance(claimed, "VERIFIED", { teardown: "sealed" })).toThrow(/authenticate/i);
  expect(claimed.attempt).toBe(1);
  expect(() => second.advance(retry, "CLAIMED")).toThrow(/changed/i);
  const ledger = openLedger(workspace);
  try {
    const { db } = ledger;
    expect(() => ledger.startSession({ sessionId: "task-queue-" + id + "-2", runtime: "unknown",
      binaryPath: "amc-task-queue", binarySha256: "amc-task-queue" })).toThrow(/TASK_QUEUE_SESSION_RESERVED/);
    db.prepare("DELETE FROM task_queue WHERE task_id=?").run(id);
    expect(second.read(id, true)?.digest).toBe(claimed.digest);
    const repaired = db.prepare("SELECT * FROM task_queue WHERE task_id=?").get(id);
    expect(repaired).toMatchObject({ state: "CLAIMED", head_seq: 1, attempt_round: 1 });
    expect(JSON.stringify(repaired)).not.toContain(body.prompt);
    expect(() => first.advance(claimed, "FAILED")).toThrow(/teardown/i);
    const done = first.advance(claimed, "FAILED", { teardown: "not-started", reason: "START_REFUSED" });
    expect(() => first.advance(done, "CLAIMED")).toThrow(/transition/i);
    expect(ledger.getAllEvents().filter(e => e.session_id.startsWith("task-queue-"))).toHaveLength(3);
    expect(first.read(id)?.state).toBe("FAILED");
  } finally { ledger.close(); }
});
test("a surviving queued admission cannot overwrite a missing stop between two signed ledger rows", () => {
  const queue = taskQueue(workspace), head = queue.accept(owner, input());
  const stop = queue.advance(head, "CANCELLING", { reason: "OWNER_CANCELLED" });
  queue.accept(owner, input());
  const ledger = openLedger(workspace);
  try {
    const db = ledger.db;
    db.exec("DROP TRIGGER no_delete_evidence; DROP TRIGGER no_delete_sessions");
    const removed = db.prepare("DELETE FROM evidence_events WHERE id=? RETURNING session_id").get(stop.eventId) as { session_id: string };
    db.prepare("DELETE FROM sessions WHERE session_id=?").run(removed.session_id);
    expect(() => queue.read(head.taskId, true)).toThrow(/authenticate/i);
    expect(() => queue.advance(head, "CLAIMED")).toThrow(/authenticate/i);
  } finally { ledger.close(); }
});
test("a substituted audit hash cannot authorize dispatch or index repair", () => {
  const queue = taskQueue(workspace), head = queue.accept(owner, input());
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec("DROP TRIGGER protect_evidence_immutable");
    ledger.db.prepare("UPDATE evidence_events SET event_hash=? WHERE id=?").run("0".repeat(64), head.eventId);
    expect(() => queue.read(head.taskId, true)).toThrow(/authenticate/i);
    expect(() => queue.advance(head, "CLAIMED")).toThrow(/authenticate/i);
    expect(ledger.db.prepare("SELECT state FROM task_queue WHERE task_id=?").get(head.taskId)).toEqual({ state: "QUEUED" });
  } finally { ledger.close(); }
});
