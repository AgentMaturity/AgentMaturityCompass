import { afterEach, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { createApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { addUser, createSession } from "../../src/auth/authApi.js";
import { approvalConsumptionPaths } from "../../src/approvals/approvalChainStore.js";
import { writeLesson } from "../helpers/reasoningMemoryFixture.js";
import { bindingOf, createRequest, makeFixture, type EsignFixture } from "../esign/esignHarness.js";

let fx: EsignFixture;
let server: Awaited<ReturnType<typeof startStudioApiServer>>;
const admin = randomUUID();
const path = "/api/v1/console/waiting";
async function setup() {
  fx = makeFixture();
  server = await startStudioApiServer({ workspace: fx.workspace, host: "127.0.0.1", port: 0, token: admin });
  return fx;
}
afterEach(async () => { await server?.close(); fx?.cleanup(); vi.unstubAllEnvs(); });

function session(role: "AUDITOR" | "OPERATOR" | "VIEWER") {
  const user = addUser({ workspace: fx.workspace, username: role.toLowerCase(), roles: [role], password: randomUUID() });
  return createSession({ workspace: fx.workspace, user }).token;
}
async function request(token: string, url = path, body?: object) {
  const origin = "http://127.0.0.1:" + (server as unknown as { port: number }).port;
  const headers = new Headers(token === admin ? { "x-amc-admin-token": token } : { cookie: "amc_session=" + token });
  if (body) {
    const me = await (await fetch(origin + "/auth/me", { headers })).json();
    headers.set("origin", origin);
    headers.set("x-amc-native-intent", "task-workspace-v1");
    headers.set("x-amc-native-csrf", me.nativeCsrfToken);
    headers.set("content-type", "application/json");
  }
  return fetch(origin + url, { headers, ...(body && { method: "POST", body: JSON.stringify(body) }) });
}
async function list(token: string, suffix = "") {
  const response = await request(token, path + suffix);
  expect(response.status).toBe(200);
  return (await response.json()).data;
}

test("the person offered a vote can record it. Only the next reviewer still needs to act", async () => {
  const { owner, approver, second } = await setup();
  const row = createRequest(fx, { initiator: owner.userId, requiredApprovals: 2, intentId: "apr_example" });
  expect(await list(owner.token)).toMatchObject({ person: { username: owner.username }, items: [{ kind: "call", you: "only_no", canDecide: ["approver", "second"] }] });
  expect(await list(admin)).toMatchObject({ person: null, items: [{ you: "only_no" }] });
  const auditor = session("AUDITOR");
  for (const role of ["AUDITOR", "OPERATOR", "VIEWER"] as const) {
    const other = (await list(role === "AUDITOR" ? auditor : session(role))).items[0];
    expect(other.you).toBe("no_role");
    expect(other.canDecide).toEqual(role === "AUDITOR" ? ["approver", "second"] : 2);
  }
  expect(await list(approver.token)).toMatchObject({ sources: { evidence: "not_allowed" }, items: [{ you: "decide" }] });
  const response = await request(approver.token, "/approvals/requests/" + row.approvalRequestId + "/decide",
    { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(row), reason: "private vote" });
  expect(response.status).toBe(200);
  expect((await list(approver.token)).items[0].you).toBe("decided");
  const next = await list(second.token);
  expect(next.items[0]).toMatchObject({ you: "decide", received: 1, canDecide: ["second"] });
  expect(JSON.stringify(next)).not.toMatch(/out\.txt|private vote/);
  const { initApprovalPolicy, loadApprovalPolicy } = await import("../../src/approvals/approvalPolicyEngine.js");
  const policy = loadApprovalPolicy(fx.workspace);
  policy.approvalPolicy.actionClasses.WRITE_HIGH!.rolesAllowed = ["OWNER", "AUDITOR"];
  initApprovalPolicy(fx.workspace, policy);
  expect((await list(second.token)).items[0]).toMatchObject({ you: "no_role", canDecide: 0 });
  expect((await list(auditor)).items[0]).toMatchObject({ you: "no_role", canDecide: [] });
  for (const token of [second.token, auditor]) {
    expect((await request(token, "/approvals/requests/" + row.approvalRequestId + "/decide",
      { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(row) })).status).toBe(403);
  }
});

test("one broken agent does not hide the others or expose private memory", async () => {
  const { workspace, owner } = await setup();
  createRequest(fx);
  createApprovalForIntent({ workspace, agentId: "other", intentId: "apr_other", toolName: "fs.write",
    actionClass: "WRITE_HIGH", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: {} });
  expect((await list(owner.token)).items).toHaveLength(2);
  writeLesson(workspace, "lesson", "Keep the note in /private/location");
  const paths = approvalConsumptionPaths({ workspace, agentId: "other", approvalRequestId: "bad" });
  writeFileSync(paths.requests + "/bad.json", "{");
  const result = await list(owner.token);
  expect(result.sources.approvals).toBe("partly");
  expect(result.problems).toContainEqual(expect.objectContaining({ agentId: "other" }));
  expect(result.items).toHaveLength(2);
  expect(JSON.stringify(result)).not.toContain("/private/location");
});

test("the same evidence selection appears once after the owner starts its review", async () => {
  const { workspace, owner } = await setup();
  const { createAuditEvidenceRequest, requestAuditEvidenceApproval } = await import("../../src/audit/evidenceRequests.js");
  const { request: evidence } = createAuditEvidenceRequest({ workspace, scopeType: "WORKSPACE", scopeId: "workspace",
    requesterUserId: "requester", requestedItems: [{ kind: "PROOF", id: "inc_0123456789abcdef" }] });
  expect((await list(owner.token)).items).toMatchObject([{ kind: "evidence", you: "decide" }]);
  requestAuditEvidenceApproval({ workspace, requestId: evidence.requestId, actorUserId: owner.userId, actorUsername: owner.username,
    actorRoles: ["OWNER"], reason: "start", actorAuthentication: "authenticated" });
  expect((await list(owner.token)).items).toMatchObject([{ kind: "evidence", you: "decided" }]);
  expect((await list(session("AUDITOR"))).items).toMatchObject([{ kind: "evidence", you: "decide" }]);
});

test("personal views filter before limiting and include closed decisions", async () => {
  const { owner, approver, second } = await setup();
  const first = createRequest(fx, { initiator: owner.userId });
  const next = createRequest(fx, { initiator: owner.userId, intentId: "hook-other" });
  expect(await list(owner.token, "?view=asked&limit=1")).toMatchObject({ truncated: true, items: [{ id: next.approvalRequestId }] });
  expect((await list(second.token, "?view=asked")).items).toEqual([]);
  expect((await request(approver.token, "/approvals/requests/" + first.approvalRequestId + "/decide",
    { decision: "DENY", expectedRequestDigestSha256: bindingOf(first) })).status).toBe(200);
  expect((await list(approver.token, "?view=decided")).items).toMatchObject([{ id: first.approvalRequestId, you: "decided", status: "DENIED" }]);
  expect((await list(second.token, "?view=decided")).items).toEqual([]);
  expect((await list(approver.token)).items).toHaveLength(1);
  for (const query of ["?view=all", "?view=asked&limit=0", "?view=asked&view=decided", "?username=owner"])
    expect((await request(owner.token, path + query)).status).toBe(400);
});

test("only the asker or an owner can cancel and a final vote races a withdrawal", async () => {
  const { approver, owner, second } = await setup();
  const r = createRequest(fx, { initiator: approver.userId, requiredApprovals: 2 });
  const base = "/approvals/requests/" + r.approvalRequestId;
  expect((await request(second.token, base + "/cancel", {})).status).toBe(403);
  const vote = { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(r) };
  const declined = await request(approver.token, base + "/decide", vote);
  expect(await declined.json()).toMatchObject({ code: "APPROVAL_INITIATOR" });
  expect((await request(owner.token, base + "/decide", vote)).status).toBe(200);
  const final = await Promise.all([request(second.token, base + "/decide", vote), request(approver.token, base + "/cancel", {})]);
  expect(final.map(response => response.status).sort()).toEqual([200, 409]);
  expect((await list(approver.token)).items).toEqual([]);
  const own = createRequest(fx, { initiator: approver.userId, intentId: "apr_own" });
  expect((await request(approver.token, "/approvals/requests/" + own.approvalRequestId + "/cancel", {})).status).toBe(200);
});

test("memory decisions require the same local owner, fresh password, browser proof and unchanged note", async () => {
  const { workspace, owner, approver } = await setup();
  const { OWNER_PASSWORD, APPROVER_PASSWORD } = await import("../esign/esignHarness.js");
  const { openLedger } = await import("../../src/ledger/ledger.js");
  const { issueAgentToken } = await import("../../src/studio/studioState.js");
  const { initActionPolicy } = await import("../../src/governor/actionPolicyEngine.js");
  initActionPolicy(workspace);
  const url = "/api/v1/memory/review";
  const item = writeLesson(workspace, "owner-test");
  const body = { agentId: item.agentId, memoryId: item.memoryId, itemSha256: item.itemSha256, decision: "accept", password: OWNER_PASSWORD };
  const endpoint = "http://127.0.0.1:" + (server as unknown as { port: number }).port + url;
  expect((await fetch(endpoint, { method: "POST", headers: { "x-amc-agent-token": issueAgentToken(workspace, "default").token } })).status).toBe(403);
  expect((await fetch(endpoint, { method: "POST", headers: { cookie: "amc_session=" + owner.token } })).status).toBe(403);
  expect((await request(admin, url, body)).status).toBe(403);
  expect((await request(approver.token, url, { ...body, password: APPROVER_PASSWORD })).status).toBe(403);
  expect((await request(owner.token, url, { ...body, password: randomUUID() })).status).toBe(403);
  expect((await request(owner.token, url, { ...body, itemSha256: "0".repeat(64) })).status).toBe(409);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const reviews = () => ledger.db.prepare("SELECT meta_json FROM evidence_events WHERE session_id GLOB 'memory-review-*'").all() as { meta_json: string }[];
    expect(reviews()).toHaveLength(0);
    const accepted = await request(owner.token, url, body);
    expect(accepted.status).toBe(200);
    expect(JSON.parse(reviews()[0]!.meta_json)).toMatchObject({ actor: { userId: owner.userId, how: "studio-password" }, decision: "accept" });
    expect((await request(owner.token, url, body)).status).toBe(409);
    const other = writeLesson(workspace, "other-note", "A different note");
    expect((await request(owner.token, url, { ...body, decision: "reject", memoryId: other.memoryId, itemSha256: other.itemSha256 })).status).toBe(200);
    expect(reviews()).toHaveLength(2);
    expect((await list(owner.token, "?view=decided")).items).toMatchObject([
      { kind: "memory", status: "reject" }, { kind: "memory", status: "accept" }
    ]);
  } finally { ledger.close(); }
});
