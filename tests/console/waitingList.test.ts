import { afterEach, expect, test, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { startStudioApiServer } from "../../src/studio/studioServer.js";
import { createApprovalForIntent } from "../../src/approvals/approvalEngine.js";
import { addUser, createSession } from "../../src/auth/authApi.js";
import { approvalConsumptionPaths } from "../../src/approvals/approvalChainStore.js";
import { createFreezeIncident } from "../../src/drift/freezeEngine.js";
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

test("one list checks each request against its own signed settings and refreshes on the next read", async () => {
  const { workspace, owner, approver } = await setup();
  const { defaultActionPolicy, initActionPolicy } = await import("../../src/governor/actionPolicyStore.js");
  const policy = defaultActionPolicy();
  initActionPolicy(workspace, { ...policy, parallelDrafts: "separate" });
  const first = createRequest(fx, { initiator: owner.userId, intentId: "apr_first" });
  initActionPolicy(workspace, { ...policy, parallelDrafts: "deny" });
  const second = createRequest(fx, { initiator: owner.userId, intentId: "apr_second" });
  const available = (id: string) => expect.objectContaining({ id, you: "decide" });
  const stale = (id: string) => expect.objectContaining({ id, you: "blocked", why: ["ACTION_POLICY_UNTRUSTED"] });
  expect((await list(approver.token)).items).toEqual(expect.arrayContaining([
    stale(first.approvalRequestId), available(second.approvalRequestId)
  ]));
  initActionPolicy(workspace, { ...policy, parallelDrafts: "separate" });
  expect((await list(approver.token)).items).toEqual(expect.arrayContaining([
    available(first.approvalRequestId), stale(second.approvalRequestId)
  ]));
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
  const stale = await request(approver.token, base + "/decide", { ...vote, expectedRequestDigestSha256: "0".repeat(64) });
  expect(await stale.json()).toMatchObject({ code: "APPROVAL_CHANGED", error: "It changed while you were reading. Open it again." });
  const declined = await request(approver.token, base + "/decide", vote);
  expect(await declined.json()).toMatchObject({ code: "APPROVAL_INITIATOR" });
  expect((await request(owner.token, base + "/decide", vote)).status).toBe(200);
  const final = await Promise.all([request(second.token, base + "/decide", vote), request(approver.token, base + "/cancel", {})]);
  expect(final.map(response => response.status).sort()).toEqual([200, 409]);
  expect((await list(approver.token)).items).toEqual([]);
  const own = createRequest(fx, { initiator: approver.userId, intentId: "apr_own" });
  expect((await request(approver.token, "/approvals/requests/" + own.approvalRequestId + "/cancel", {})).status).toBe(200);
});

test("a note with characters that a page does not show can be refused here but not accepted", async () => {
  const { workspace, owner } = await setup();
  const { OWNER_PASSWORD } = await import("../esign/esignHarness.js");
  const { initActionPolicy } = await import("../../src/governor/actionPolicyEngine.js");
  initActionPolicy(workspace);
  const notes = ["Keep it short\u{e0061}\u{e0062}", "Keep it \u202eshort", "Keep it\u200b short"].map((text, at) => writeLesson(workspace, "hidden-" + at, text));
  const plain = writeLesson(workspace, "plain", "First line\n\tsecond line");
  const { items } = await list(owner.token);
  for (const note of notes) {
    const item = items.find((row: { id: string }) => row.id === note.memoryId);
    expect(item).toMatchObject({ you: "terminal", summary: "AMC hid this note. Open it to review it." });
    const body = { agentId: note.agentId, memoryId: note.memoryId, itemSha256: note.itemSha256, password: OWNER_PASSWORD };
    const answer = await request(owner.token, "/api/v1/memory/review", { ...body, decision: "accept" });
    expect(answer.status).toBe(409);
    expect(await answer.json()).toMatchObject({ code: "MEMORY_HIDDEN_TEXT" });
    expect((await request(owner.token, "/api/v1/memory/review", { ...body, decision: "reject" })).status).toBe(200);
  }
  expect(items.find((row: { id: string }) => row.id === plain.memoryId)).toMatchObject({ you: "decide", summary: "First line second line" });
  expect((await request(owner.token, "/api/v1/memory/review", { agentId: plain.agentId, memoryId: plain.memoryId, itemSha256: plain.itemSha256,
    password: OWNER_PASSWORD, decision: "accept" })).status).toBe(200);
});

test("a note is reviewed in Studio only with signing on, over a safe connection and before it runs out", async () => {
  const { workspace, owner } = await setup();
  const { OWNER_PASSWORD } = await import("../esign/esignHarness.js");
  const { initActionPolicy } = await import("../../src/governor/actionPolicyEngine.js");
  const { createSigningThrottle } = await import("../../src/studio/loginThrottle.js");
  const { reviewMemoryInStudio } = await import("../../src/learning/reasoningMemoryReview.js");
  const { writeReasoningMemoryFromEpisode } = await import("../../src/learning/reasoningMemory.js");
  initActionPolicy(workspace);
  const signingThrottle = createSigningThrottle();
  const note = writeLesson(workspace, "guards", "A short note");
  const review = ({ memoryId, itemSha256 } = note, clientIp = "127.0.0.1", header: Record<string, string> = {}) => reviewMemoryInStudio({
    req: { headers: { cookie: "amc_session=" + owner.token, ...header }, socket: { localAddress: "127.0.0.1" } }, workspace, clientIp, trustForwarded: false, signingThrottle,
    auth: { isAdmin: false, agentId: null, userId: owner.userId, sessionAuthSource: "LOCAL_USER" }
  } as unknown as Parameters<typeof reviewMemoryInStudio>[0], owner.userId, { agentId: "default", memoryId, reviewedSha256: itemSha256, decision: "accept" }, OWNER_PASSWORD);
  expect(review(note, "10.0.0.9")).toMatchObject({ code: "TLS_REQUIRED" });
  for (const name of ["authorization", "x-amc-admin-token", "x-amc-agent-token", "x-amc-lease", "x-api-key"])
    expect(review(note, "127.0.0.1", { [name]: "x" }), name).toMatchObject({ code: "OWNER_REQUIRED" });
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(review()).toMatchObject({ code: "OWNER_REQUIRED" });
  expect((await list(owner.token)).items).toMatchObject([{ id: note.memoryId, you: "terminal" }]);
  vi.stubEnv("AMC_NO_SIGN", "");
  expect(review()).toMatchObject({ auditEventId: expect.any(String) });
  const late = writeLesson(workspace, "late", "A late note");
  const [old] = writeReasoningMemoryFromEpisode({ workspace, agentId: "default", episodeSelector: late.sourceEpisodeId, summaryOverride: "An old note", ttlDays: 1 }).items;
  const later = Date.now() + 2 * 86_400_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => later);
  const user = { userId: owner.userId, username: owner.username, roles: ["OWNER"] } as unknown as Parameters<typeof createSession>[0]["user"];
  const { token } = createSession({ workspace, user });
  expect(() => review(old, "127.0.0.1", { cookie: "amc_session=" + token })).toThrow("It changed while you were reading");
  clock.mockRestore();
});

test("a stopped agent's call reads as refused in the list and in the answer to a yes", async () => {
  const { workspace, approver } = await setup();
  const row = createRequest(fx, { intentId: "hook-stopped" });
  createFreezeIncident({ workspace, agentId: "default", ruleId: "test-stop", previousRunId: null, currentRunId: null, deltas: {}, actionClasses: ["WRITE_HIGH"], reason: "test" } as unknown as Parameters<typeof createFreezeIncident>[0]);
  expect((await list(approver.token)).items).toMatchObject([{ id: row.approvalRequestId, you: "decide", stopped: true, afterYes: "refused" }]);
  const answer = await request(approver.token, "/approvals/requests/" + row.approvalRequestId + "/decide",
    { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(row) });
  expect(await answer.json()).toMatchObject({ afterYes: "refused" });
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

test("the list counts the starter exactly when Studio accepts their yes", async () => {
  const { workspace, owner } = await setup();
  const initiator = "LOCAL_USER:" + owner.userId;
  const row = createApprovalForIntent({ workspace, agentId: "default", intentId: "apr_edit", toolName: "fs.write",
    actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", initiator, intentPayload: {} }).request;
  const vote = (r: typeof row) => request(owner.token, "/approvals/requests/" + r.approvalRequestId + "/decide",
    { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: bindingOf(r), reason: "Reviewed" });
  expect((await list(owner.token)).items).toMatchObject([{ askedBy: { you: true }, you: "decide", required: 1,
    canDecide: ["approver", "owner", "second"] }]);
  expect((await vote(row)).status).toBe(200);
  const distinct = createRequest(fx, { initiator, actionClass: "WRITE_LOW", intentId: "apr_other" });
  expect((await list(owner.token)).items).toMatchObject([{ you: "only_no", canDecide: ["approver", "second"] }]);
  expect((await vote(distinct)).ok).toBe(false);
});
