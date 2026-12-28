/**
 * A signed subject erasure explains a missing model input only when AMC could check it completely. Every session here
 * holds one attachment that was really erased under an approved request.
 */
import { randomUUID } from "node:crypto";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { verifyAgentRun } from "../../src/agent/runReport.js";
import { decideApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { addUser, createSession, initUsersConfig } from "../../src/auth/authApi.js";
import { getPublicKeyPem } from "../../src/crypto/keys.js";
import { LocalCredentialsService } from "../../src/credentials/localCredentialsService.js";
import { openLedger } from "../../src/ledger/ledger.js";
import { AdapterRegistry } from "../../src/llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../../src/llm/adapter/llmRuntime.js";
import { anthropicAdapter } from "../../src/llm/providers/anthropicAdapter.js";
import { appendOpsAuditEvent } from "../../src/ops/audit.js";
import { jsonlEventsPath } from "../../src/persistence/jsonl/jsonlEventLog.js";
import { openSessionEventStore } from "../../src/persistence/openSessionEventStore.js";
import { parseRequestHeaderMeta, type RequestHeaderMeta } from "../../src/session/requestHeaderMeta.js";
import { sessionPayloadCap } from "../../src/session/sessionPayloadCap.js";
import { SessionService } from "../../src/session/sessionService.js";
import { SPILL_COMMITMENT_EVENT_TYPE } from "../../src/session/spill/spillInput.js";
import type { EvidenceEvent } from "../../src/types.js";
import { eraseSubjectRequest, openSubjectRequest, requestSubjectErasureApproval, reviewSubjectRequest } from "../../src/vault/dsarWorkflow.js";
import { appendDsarWorkflowStep, readDsarWorkflowSteps } from "../../src/vault/dsarWorkflowRecords.js";
import * as operatorContext from "../../src/vault/operatorContext.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { pinnedTrust } from "../helpers/trustContext.js";

const LOADED_MS = 120_000;
const INCOMPLETE = "AMC could not finish checking the signed erasure records for this session.";
const roots: string[] = [];
const stores: LocalCredentialsService[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) await store.close();
  for (const root of roots.splice(0)) {
    lockVault(join(root, "workspace"));
    rmSync(root, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

function workspace(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-erasure-limits-")));
  roots.push(root);
  mkdirSync(join(root, "home"), { mode: 0o700 });
  vi.stubEnv("AMC_HOME", join(root, "home"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  const ws = join(root, "workspace");
  initWorkspace({ workspacePath: ws, agentId: "default", trustBoundaryMode: "isolated" });
  return ws;
}

function opened(ws: string) {
  const writer = new SessionService(ws);
  writer.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  return { writer, system: writer.recordSystemPrompt("Answer plainly.") };
}

const sse = Buffer.from([
  { type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "Two." } }, { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }, { type: "message_stop" }
].map(frame => `data: ${JSON.stringify(frame)}\n\n`).join(""));

type Change = (sent: readonly RequestHeaderMeta[]) => { header?: Partial<RequestHeaderMeta>; bytes?: string };

/**
 * One request before the attachment and one with it (unless `unsent`). `extra` adds signed request rows that differ
 * from a sent one, as an older or faulty writer could have left them.
 */
async function recordedSession(ws: string, { extra = [], unsent = false }: { extra?: readonly Change[]; unsent?: boolean } = {}) {
  const { writer, system } = opened(ws);
  const credentials = new LocalCredentialsService({ env: {}, homeDir: join(ws, "no-credentials"), projectDir: null, workspace: null, includeDotenv: false, watch: false });
  stores.push(credentials);
  const registry = new AdapterRegistry();
  registry.register({ providerId: "fixture", adapter: anthropicAdapter, baseUrl: "https://model.invalid", credentialRef: null, models: ["fixture-model"] });
  const runtime = new LlmRuntime({ session: writer, credentials, registry,
    transport: () => Promise.resolve({ status: 200, headers: { "content-type": "text/event-stream" }, body: (async function* () { yield sse; })() }) });
  const rows = () => {
    const reader = openSessionEventStore(ws, undefined, { readOnly: true });
    try { return [...reader.readSessionEvents(writer.sessionId)]; } finally { reader.close(); }
  };
  const turn = async (work: () => Promise<void> | void) => {
    writer.startTurn({ trigger: "user" });
    writer.startStep();
    await work();
    writer.endStep({ stopReason: "complete", usage: null });
    writer.endTurn({ reason: "complete" });
    writer.sealTurn();
  };
  const send = async () => {
    for await (const _ of runtime.prepare({ providerId: "fixture", model: "fixture-model", params: { stream: true, max_tokens: 64 },
      systemPromptEventId: system.eventId, tools: null }).stream()) { /* the answer is recorded by the runtime */ }
  };
  await turn(async () => { writer.recordUserMessage("Count the pears."); await send(); });
  await turn(async () => {
    writer.recordUserMessage("Now read my list.");
    writer.recordUserAttachment({ filename: "list.txt", content: "pear\n".repeat(sessionPayloadCap(ws)), mimeType: "text/plain", kind: "text" });
    if (!unsent) await send();
  });
  const headers = rows().filter(row => row.event_type === "request/header").map(row => parseRequestHeaderMeta(row.meta_json)!);
  for (const change of extra) await turn(() => {
    const { header, bytes = "{}" } = change(headers);
    const { model, providerId, params, encoderId, encoderVersion, systemPromptEventId, projectionCutoffEventId, projectionDigest,
      sourceEventIds, historyRule } = { ...headers.at(-1)!, ...header };
    writer.recordRequestHeader({ model, providerId, params, encoderId, encoderVersion, systemPromptEventId, projectionCutoffEventId,
      projectionDigest, sourceEventIds, toolSchema: null, requestBytes: bytes, ...(historyRule === undefined ? {} : { historyRule }) });
  });
  writer.close({ reason: "completed" });
  const events = rows();
  const row = (type: string) => events.find(event => event.event_type === type)!;
  return { sessionId: writer.sessionId, headers, spilled: [row(SPILL_COMMITMENT_EVENT_TYPE), row("user/attachment")] };
}

function searched(ws: string, rows: readonly EvidenceEvent[]): string {
  const { requestId } = openSubjectRequest(ws, "erasure", ["synthetic-subject"]);
  appendDsarWorkflowStep(ws, requestId, readDsarWorkflowSteps(ws, requestId), { action: "search", complete: true, omissions: [],
    coverageFailures: [], contentOmissions: [], hits: rows.map(row => ({ sessionId: row.session_id, eventId: row.id,
      eventHash: row.event_hash, field: "spill", identifierIndex: 0, matchKind: "exact", wholeField: true })) });
  return requestId;
}

/** The real review, approval by two people and removal of the attachment. Only the terminal check is replaced. */
function erase(ws: string, rows: readonly EvidenceEvent[]): string {
  vi.spyOn(operatorContext, "interactiveOperator").mockReturnValue({ ok: true });
  const requestId = searched(ws, rows);
  reviewSubjectRequest(ws, requestId, []);
  const { owner } = initUsersConfig({ workspace: ws, username: "requester", password: randomUUID() });
  const tokenFile = join(ws, "requester.session");
  writeFileSync(tokenFile, createSession({ workspace: ws, user: owner }).token, { mode: 0o600 });
  const { approval } = requestSubjectErasureApproval(ws, requestId, "default", tokenFile);
  if (!approval) throw new Error("Fixture approval was not created.");
  for (const username of ["reviewer-one", "reviewer-two"]) {
    const user = addUser({ workspace: ws, username, roles: ["APPROVER"], password: randomUUID() });
    decideApprovalForIntent({ workspace: ws, agentId: "default", approvalId: approval.approvalId, decision: "APPROVED", mode: "EXECUTE",
      reason: "Reviewed", username, userId: user.userId, userRoles: user.roles, reviewerAuthentication: "authenticated",
      expectedRequestDigestSha256: approval.requestBindingDigest });
  }
  expect(eraseSubjectRequest(ws, requestId).erasure?.entries).toMatchObject(rows.map(row => ({ eventId: row.id, status: "removed" })));
  return requestId;
}

const report = async (ws: string, sessionId: string) => {
  const trust = pinnedTrust([{ publicKeyPem: getPublicKeyPem(ws, "monitor"), purposes: ["ledger-row"] }]);
  const result = await verifyAgentRun(ws, sessionId, trust, { reportSubjectErasures: true });
  return { ...result, statuses: result.requests.map(request => request.status) };
};

test("an erasure explains only the request it fits, never one that is wrong for another reason", async () => {
  const ws = workspace();
  const { sessionId, headers, spilled } = await recordedSession(ws, { extra: [
    sent => ({ header: sent[0]!, bytes: "other bytes" }),
    () => ({ header: { encoderId: "unknown-encoder" } }),
    () => ({ header: { projectionDigest: "f".repeat(64) } })
  ] });
  expect(headers).toHaveLength(2);
  const requestId = erase(ws, spilled);
  const result = await report(ws, sessionId);
  expect(result.sessionChainErrors).toEqual([]);
  expect(result.statuses).toEqual(["reconstructed", "payload-erased", "digest-mismatch", "payload-missing", "payload-missing"]);
  expect(result).toMatchObject({ ok: false, ledgerOk: true, integrityOk: false, erasedReferences: [{ requestId, carrierEventId: spilled[1]!.id }] });
  expect(result.status).toBeUndefined();
}, LOADED_MS);

test.each([
  ["names a row this session does not hold", "missing-row"],
  ["names a row whose ID could be read as two", "one,two"]
])("an erasure is not confirmed when a request %s", async (_, id) => {
  const ws = workspace();
  const { sessionId, spilled } = await recordedSession(ws, { extra: [
    sent => ({ header: { sourceEventIds: [...sent.at(-1)!.sourceEventIds, id] } })] });
  erase(ws, spilled);
  const result = await report(ws, sessionId);
  expect(result).toMatchObject({ ok: false, ledgerOk: true, integrityOk: false, erasureInspectionError: INCOMPLETE,
    statuses: ["reconstructed", "payload-missing", "payload-missing"] });
  expect(result.erasedReferences).toBeUndefined();
}, LOADED_MS);

test("an erasure is not confirmed from an unsafe history file, nor from more requests than AMC checks", async () => {
  const ws = workspace();
  const { sessionId, spilled } = await recordedSession(ws);
  const requestId = erase(ws, spilled);
  const confirmed = { integrityOk: true, status: "verified-with-erasure", statuses: ["reconstructed", "payload-erased"],
    erasedReferences: [{ requestId }] };
  const incomplete = { integrityOk: false, erasureInspectionError: INCOMPLETE, statuses: ["reconstructed", "payload-missing"] };
  // Closing the last handle folds the write-ahead log into the file, so the second name below is the whole history.
  openLedger(ws).close();
  expect(await report(ws, sessionId)).toMatchObject(confirmed);
  const second = join(ws, "second-name.sqlite");
  linkSync(join(ws, ".amc", "evidence.sqlite"), second);
  expect(await report(ws, sessionId)).toMatchObject(incomplete);
  unlinkSync(second);
  expect(await report(ws, sessionId)).toMatchObject(confirmed);
  const nominate = (rows: readonly EvidenceEvent[]) => appendOpsAuditEvent({ workspace: ws, auditType: "SESSION_SPILL_ERASURE_FINISHED",
    subjectId: searched(ws, rows), payload: {} });
  for (let count = 1; count < 16; count++) nominate(spilled);
  expect(await report(ws, sessionId)).toMatchObject(confirmed);
  nominate(spilled);
  expect(await report(ws, sessionId)).toMatchObject(incomplete);
}, LOADED_MS);

test("erasing an attachment that no request used leaves the session verified", async () => {
  const ws = workspace();
  const { sessionId, spilled } = await recordedSession(ws, { unsent: true });
  erase(ws, spilled);
  const result = await report(ws, sessionId);
  expect(result).toMatchObject({ ok: true, integrityOk: true, statuses: ["reconstructed"] });
  expect(result.erasedReferences).toBeUndefined();
  expect(result.erasureInspectionError).toBeUndefined();
}, LOADED_MS);

test("a row that claims protected details nobody can open is named, and the session fails", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const ws = workspace();
  const { writer } = opened(ws);
  writer.close({ reason: "completed" });
  expect(await report(ws, writer.sessionId)).toMatchObject({ ledgerOk: true, sessionChainErrors: [] });
  const log = jsonlEventsPath(ws);
  const lines = readFileSync(log, "utf8").trimEnd().split("\n").map(line => JSON.parse(line) as EvidenceEvent);
  const last = lines.at(-1)!;
  expect(last.session_id).toBe(writer.sessionId);
  last.meta_json = JSON.stringify({ ...JSON.parse(last.meta_json) as object, __amcProtectedMetaV1: "changed" });
  writeFileSync(log, `${lines.map(line => JSON.stringify(line)).join("\n")}\n`);
  const result = await report(ws, writer.sessionId);
  expect(result).toMatchObject({ ok: false, ledgerOk: false, integrityOk: false });
  expect(result.sessionChainErrors).toContain(`Session ${writer.sessionId} has protected metadata that could not be authenticated`);
}, LOADED_MS);
