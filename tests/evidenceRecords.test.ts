import { createRequire } from "node:module";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const built = createRequire(import.meta.url);
const { handleStudioApiDelegation } = built("../dist/studio/apiDelegation.js") as typeof import("../src/studio/apiDelegation.js");
const { initWorkspace } = built("../dist/workspace.js") as typeof import("../src/workspace.js");
const { openLedger } = built("../dist/ledger/ledger.js") as typeof import("../src/ledger/ledger.js");
const { lockVault } = built("../dist/vault/vault.js") as typeof import("../src/vault/vault.js");
import type { EvidenceEventType } from "../src/types.js";

let workspace: string, root: string, server: Server;
const limit = () => ({ allowed: true, limit: 600, remaining: 599, resetTs: Date.now(), retryAfterSeconds: 0 });
beforeEach(async () => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", crypto.randomUUID());
  vi.stubEnv("AMC_NO_SIGN", undefined);
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  workspace = mkdtempSync(join(tmpdir(), "record-test-"));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  server = createServer(async (req, res) => {
    const role = req.headers.authorization;
    const json = (response: typeof res, status: number, body: unknown) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    await handleStudioApiDelegation({
      workspace, method: "GET", pathname: req.url!.split("?")[0]!, clientIp: "127.0.0.1", token: "", req, res, json,
      authenticate: () => role ? { roles: new Set([role]), isAdmin: false, username: "tester", agentId: null } : null,
      requireRoles: ({ roles }) => {
        if (role && roles.includes(role)) return true;
        json(res, 403, {}); return false;
      },
      apiLimiter: limit, privilegedApiLimiter: limit, setRateLimitHeaders: () => {}
    });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test port");
  root = "http://127.0.0.1:" + address.port + "/api/v1/evidence/";
});
afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  lockVault(workspace);
  vi.unstubAllEnvs();
});
function get(path = "records", role = "VIEWER") {
  return fetch(root + path, { headers: role ? { Authorization: role } : {} });
}
async function data(path = "records", role?: string) {
  const response = await get(path, role);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return (await response.json()).data;
}
function add(meta: Record<string, unknown>, payload = "", eventType: EvidenceEventType = "audit") {
  const ledger = openLedger(workspace);
  try {
    const sessionId = crypto.randomUUID();
    ledger.startSession({ sessionId, runtime: "unknown", binaryPath: "amc", binarySha256: "amc" });
    const row = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType, meta, payload, inline: true });
    ledger.sealSession(sessionId);
    return row.id;
  } finally { ledger.close(); }
}

it("keeps sign-ins out of first agent activity and account names out of other roles and searches", async () => {
  add({ auditType: "HUMAN_LOGIN_SUCCESS", username: "Alice" });
  expect((await get("records", "")).status).toBe(401);
  const first = await data();
  expect(first.total).toBeGreaterThanOrEqual(1);
  expect(first.firstAgentRecordAt).toBeNull();
  add({ auditType: "USER_CHANGE", username: "Alice", actor: { username: "Bob" } });
  for (const role of ["VIEWER", "APPROVER", "OPERATOR", "AUDITOR"]) {
    expect(JSON.stringify(await data("records", role))).not.toMatch(/Alice|Bob/);
    expect((await data("records?q=Alice", role)).records).toEqual([]);
  }
  expect(JSON.stringify(await data("records", "OWNER"))).toMatch(/Alice/);
});

it("keeps project details within roles that can read every project", async () => {
  const id = add({ auditType: "A4_STATE", projectId: "secret-project", agentId: "secret-agent", stage: "secret-stage" });
  for (const role of ["VIEWER", "APPROVER", "OPERATOR"]) {
    expect(JSON.stringify(await data("records/" + id, role))).not.toContain("secret-");
  }
  expect((await data("records/" + id, "AUDITOR")).record.subject.id).toBe("secret-project");
});

it("groups one decision, uses literal search and continues a stable page across appends", async () => {
  const id = add({ auditType: "OTHER_CUSTOM", agentId: "a_b" }, "private-word");
  const ids = ["APPROVAL_DECISION_RECORDED", "CONSOLE_APPROVAL_DECIDED", "APPROVAL_DECIDED"].map(auditType =>
    add({ auditType, approvalRequestId: "request-1", decision: "DENY", agentId: "a_b" }));
  const page = await data("records?limit=1");
  expect(page.records[0]).toMatchObject({ id: ids[0], also: ids.slice(1), kind: "decision", strength: "said" });
  expect(page.firstAgentRecordAt).toBeTypeOf("number");
  add({ auditType: "USER_CHANGE" });
  const next = await data("records?limit=1&cursor=" + page.nextCursor);
  expect(next.records[0]).toMatchObject({ id, sentence: "AMC recorded an event.", type: "OTHER_CUSTOM" });
  for (const q of ["%25", "private-word"]) expect((await data("records?q=" + q)).records).toEqual([]);
  expect((await data("records?q=_&kind=decision")).records).toHaveLength(1);
  for (const query of ["q=a&cursor=" + page.nextCursor, "limit=201", "kind=bad", "cursor=bogus", "q=" + "a".repeat(201)]) {
    expect((await get("records?" + query)).status).toBe(400);
  }
});

it("shows the original scope of a released stop without merging the two acts", async () => {
  add({ auditType: "KILL_SWITCH_ACTIVATED", killId: "hold", scope: { kind: "workspace" }, mode: "stop_all" });
  const id = add({ auditType: "KILL_SWITCH_RELEASED", killId: "hold", releasedBy: "Jo" });
  const detail = await data("records/" + id);
  expect(detail.record.who).toBe("Jo");
  expect(detail.facts).toContainEqual({ name: "Scope", value: "workspace" });
  expect(detail.facts).toContainEqual({ name: "Mode", value: "stop_all" });
});

function alter(sql: string, id: string) {
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec("DROP TRIGGER IF EXISTS protect_evidence_immutable; DROP TRIGGER IF EXISTS no_update_evidence");
    ledger.db.prepare("UPDATE evidence_events SET " + sql + " WHERE id=?").run(id);
  } finally { ledger.close(); }
}

it("opens individual rows and exposes stored words only to auditors and owners", async () => {
  const first = (await data()).records[0].id;
  expect((await data("records/" + first)).before).toBeNull();
  const id = add({ auditType: "MY_EVENT", prompt: "private-text" }, "private-text");
  const after = add({ auditType: "HUMAN_LOGIN_SUCCESS", username: "Alice" }, "Alice");
  for (const role of ["VIEWER", "APPROVER", "OPERATOR", "AUDITOR", "OWNER"]) {
    const item = await data("records/" + id, role);
    expect(item).toMatchObject({ before: { id: first }, after: { id: after }, text: "kept", stored: { id }, signed: true });
    if (role !== "OWNER") expect(JSON.stringify(item)).not.toContain("Alice");
    if (role === "AUDITOR" || role === "OWNER") expect(item.words).toBe("private-text");
    else expect(JSON.stringify(item)).not.toContain("private-text");
  }
  expect((await get("records/not-here")).status).toBe(404);
  expect((await get("records/a%2Fb")).status).toBe(400);
  alter("payload_pruned=1, payload_inline=NULL", id);
  expect((await data("records/" + id)).text).toBe("removed");
});

it("checks the signed row, stored text and adjacent links separately", async () => {
  const id = add({ auditType: "MY_EVENT" }, "initial");
  const next = add({ auditType: "MY_EVENT" });
  const path = "records/" + id + "/check";
  expect(await data(path)).toMatchObject({ ok: true, seal: "fits", text: "fits", before: "fits", after: "fits" });
  alter("payload_inline='edited'", id);
  expect(await data(path)).toMatchObject({ ok: false, text: "changed" });
  alter("payload_inline='initial', meta_json='{}'", id);
  expect(await data(path)).toMatchObject({ ok: false, seal: "broken", text: "fits" });
  alter("prev_event_hash='changed'", next);
  expect((await data(path)).after).toBe("broken");
});


it("keeps the last check, including the first broken id after a failed session read", async () => {
  const id = add({ auditType: "EXAMPLE" });
  expect((await data()).chain).toBeNull();
  const sessions = await data("sessions");
  expect(sessions.chain).toMatchObject({ records: 2, ok: true, texts: "not-read" });
  expect((await data()).chain).toEqual(sessions.chain);
  alter("meta_json='{}'", id);
  expect((await get("sessions")).status).toBe(409);
  expect((await data()).chain).toMatchObject({ ok: false, problem: { recordId: id } });
});


it("keeps an unpinned binder check separate from permission to issue", async () => {
  const { checkForBinder } = built("../dist/evidence/chainCheck.js") as typeof import("../src/evidence/chainCheck.js");
  const { verifyLedgerForIssuance } = built("../dist/ledger/issuanceVerification.js") as typeof import("../src/ledger/issuanceVerification.js");
  const result = checkForBinder(workspace, () => verifyLedgerForIssuance(workspace));
  expect(result).toMatchObject({ ok: false, notClean: "monitor-key-not-pinned" });
  expect((await data()).chain).toMatchObject({ ok: true, keyPinned: false, texts: "verified", records: 1 });
});

it("names damaged case files separately from readable exports", () => {
  const { auditBindersForApi } = built("../dist/audit/auditApi.js") as typeof import("../src/audit/auditApi.js");
  const dir = join(workspace, ".amc/audit/binders/exports/agent/default");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "broken.amcaudit");
  writeFileSync(file, crypto.getRandomValues(new Uint8Array(64)));
  expect(auditBindersForApi(workspace)).toMatchObject({ exports: [], unreadable: [{ file, scopeType: "AGENT", scopeId: "default" }] });
});


const { SessionService } = built("../dist/session/sessionService.js") as typeof import("../src/session/sessionService.js");
function chat() {
  const writer = new SessionService(workspace);
  writer.open({ agentId: "default", harnessVersion: "records", compositionDigest: "fixture", policyDigest: "fixture" });
  writer.startTurn({ trigger: "user" });
  writer.startStep();
  return writer;
}
function finish(writer: InstanceType<typeof SessionService>) {
  writer.endStep({ stopReason: "end_turn", usage: null });
  writer.endTurn({ reason: "complete" });
  writer.sealTurn();
  writer.disposeWithoutClosing();
}

it("returns all 30 actions and approval times for the requested agent only", async () => {
  const s = chat();
  const path = "sessions/" + s.sessionId + "/actions?agentId=";
  for (let i = 0; i < 30; ++i) {
    const toolCallId = "call-" + i;
    s.recordToolCall({ toolCallId, toolName: "fs.read", args: "{}", dispatch: "native", parentToken: null });
    if (!i) {
      s.recordApproval({ phase: "request", approvalId: "appr-1", toolCallId, toolName: "fs.read", actionClass: "READ_ONLY", question: "read?" });
      s.recordApproval({ phase: "answer", approvalId: "appr-1", answer: "allow", answeredBy: "owner", approvalRequestId: null, reason: "ok" });
    }
    s.recordToolResult({ toolCallId, outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "result" });
  }
  finish(s);
  const result = await data(path + "default");
  expect(result.actions).toHaveLength(30);
  const first = result.actions[0];
  expect(first).toMatchObject({ tool: "fs.read", actionClass: "READ_ONLY", outcome: "OK", simulated: false, index: 1 });
  expect(first.answeredAt).toBeGreaterThanOrEqual(first.askedAt);
  expect((await get(path + "other")).status).toBe(404);
  expect((await data("sessions")).sessions[0].actions).toHaveLength(20);
});

it("finds a quiet agent behind 5,000 newer records or discloses a partial read", async () => {
  const id = add({ agentId: "quiet" }, "", "metric");
  const ledger = openLedger(workspace);
  try {
    ledger.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<5000)
      INSERT INTO evidence_events(id,ts,session_id,runtime,event_type,payload_sha256,meta_json,prev_event_hash,event_hash,writer_sig)
      SELECT 'busy-'||x,2000000000000+x,'busy','unknown','metric','', '{"agentId":"busy"}','','','unsigned' FROM n`);
  } finally { ledger.close(); }
  const response = await get("../agents/quiet/timeline?maxEvidenceEvents=1");
  expect(response.status).toBe(200);
  const timeline = (await response.json()).data;
  expect(timeline.complete === false || timeline.evidenceSeries[0]?.eventId === id).toBe(true);
});

it("links assistant text to the exact stored block in the chat view", async () => {
  const s = chat(), sessionId = s.sessionId;
  const answer = s.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "answer", stopReason: "end_turn" });
  finish(s);
  const { readNativeTaskProjection } = built("../dist/studio/nativeTaskProjection.js") as typeof import("../src/studio/nativeTaskProjection.js");
  const view = readNativeTaskProjection(workspace, sessionId, "default");
  expect(view.events.find(event => event.kind === "assistant")).toMatchObject({ recordId: answer.eventId });
  expect((await data("records/" + answer.eventId)).stored.event_type).toBe("assistant/block");
});

it("coalesces appends into an org update without sending content", async () => {
  const { OrgSseHub } = built("../dist/org/orgSse.js") as typeof import("../src/org/orgSse.js");
  const { watchRecords } = built("../dist/studio/recordChecks.js") as typeof import("../src/studio/recordChecks.js");
  const hub = new OrgSseHub();
  const emit = vi.spyOn(hub, "emit");
  vi.spyOn(hub, "size").mockReturnValue(1);
  const stop = watchRecords(workspace, hub);
  try {
    add({ agentId: "a" }, "private-text");
    add({ agentId: "a" }, "private-text");
    await vi.waitFor(() => expect(emit).toHaveBeenCalled(), { timeout: 4000 });
    expect(emit.mock.calls[0]![0]).toMatchObject({ type: "EVIDENCE_RECORD_ADDED", nodeIds: [] });
    expect(JSON.stringify(emit.mock.calls)).not.toContain("private-text");
    expect(emit).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});
