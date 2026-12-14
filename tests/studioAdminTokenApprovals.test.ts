import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureLogin } from "./helpers/ownerFactor.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { addUser, createSession, initUsersConfig } from "../src/auth/authApi.js";
import { createApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { cancelApprovalRequest, listApprovalDecisions, listApprovalRequests } from "../src/approvals/approvalChainStore.js";
import { decideApprovalInStudio } from "../src/approvals/approvalStudioService.js";
import { auditRequestCreateForApi, auditRequestListForApi } from "../src/audit/auditApi.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { listTransformAttestations } from "../src/transformation/transformAttestations.js";
import { killSwitchStatus } from "../src/runtime/killSwitch.js";
import { nativeCsrfTokenForSession, NATIVE_CSRF_HEADER, NATIVE_INTENT_HEADER, NATIVE_INTENT_VALUE } from "../src/studio/nativeAdmission.js";

type Session = ReturnType<typeof createSession>;
const ADMIN = "admin-token-approval-fixture";

/**
 * The admin token is a shared secret in a file, not a person: Studio refuses every approving decision it sends, on every
 * approving route, before anything is written. It can still deny. A signed-in user still approves, and quorum still works.
 */
describe("the admin token cannot approve in Studio", () => {
  let workspace: string;
  let api: Awaited<ReturnType<typeof startStudioApiServer>> | undefined;
  let origin: string;
  let owner: Session;
  let auditorA: Session;
  let auditorB: Session;
  beforeAll(async () => {
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "admin-token-approval-fixture-only");
    workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-admin-token-approvals-")));
    initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
    owner = createSession({ workspace, user: initUsersConfig({ workspace, username: "fixture-owner", password: "fixture-owner-password" }).owner });
    auditorA = createSession({ workspace, user: addUser({ workspace, username: "auditor-a", password: "fixture-auditor-a-password", roles: ["AUDITOR"] }) });
    auditorB = createSession({ workspace, user: addUser({ workspace, username: "auditor-b", password: "fixture-auditor-b-password", roles: ["AUDITOR"] }) });
    api = await startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: ADMIN });
    origin = api.url;
  }, 30_000);
  afterAll(async () => {
    try { await api?.close(); }
    finally { if (workspace) rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs(); }
  });

  function pending() {
    const created = createApprovalForIntent({ workspace, agentId: "default", intentId: randomUUID(), toolName: "fs.write",
      actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "medium",
      intentPayload: { path: "reviewed.txt", content: "reviewed body" } });
    const selection = { workspace, agentId: "default", approvalRequestId: created.request.approvalRequestId };
    expect(getApprovalInboxItem(selection).status).toBe("PENDING");
    return selection;
  }
  function asAdmin(path: string, body?: unknown) {
    return fetch(origin + path, { method: "POST", headers: { "content-type": "application/json", "x-amc-admin-token": ADMIN,
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  }
  function asUser(path: string, session: Session, body: unknown) {
    return fetch(origin + path, { method: "POST", headers: { "content-type": "application/json", origin, cookie: `amc_session=${session.token}`,
      [NATIVE_INTENT_HEADER]: NATIVE_INTENT_VALUE, [NATIVE_CSRF_HEADER]: nativeCsrfTokenForSession(session.payload) }, body: JSON.stringify(body) });
  }

  it.each([
    ["approve with no decision (the route's default is approve and run)", (id: string) => `/approvals/${id}/approve`, undefined],
    ["approve and run", (id: string) => `/approvals/${id}/approve`, { decision: "APPROVE_EXECUTE", reason: "Reviewed." }],
    ["approve as a dry run only", (id: string) => `/approvals/${id}/approve`, { decision: "APPROVE_SIMULATE", reason: "Reviewed." }],
    ["decide: approve and run", (id: string) => `/approvals/requests/${id}/decide`, { decision: "APPROVE_EXECUTE", reason: "Reviewed." }],
    ["decide: approve as a dry run only", (id: string) => `/approvals/requests/${id}/decide`, { decision: "APPROVE_SIMULATE", reason: "Reviewed." }]
  ])("refuses an admin-token request to %s with 403 and records nothing", async (_label, path, body) => {
    const selection = pending();
    const response = await asAdmin(path(selection.approvalRequestId), body);
    expect(response.status).toBe(403);
    const answer = await response.json() as { error: string; code?: string };
    expect(answer.code).toBe("ADMIN_TOKEN_REFUSED");
    expect(answer.error).toContain("The admin token cannot approve");
    expect(answer.error).toContain("Sign in as a user with the needed role");
    expect(answer.error).toContain("amc user init --username <you>");
    expect(listApprovalDecisions(selection)).toEqual([]);
    expect(getApprovalInboxItem(selection).status).toBe("PENDING");
  });

  it("refuses an admin-token approval that carries an electronic signature with the same code, and records nothing", async () => {
    const selection = pending();
    const response = await asAdmin(`/approvals/requests/${selection.approvalRequestId}/decide`, { decision: "APPROVE_EXECUTE", reason: "Reviewed.",
      expectedRequestDigestSha256: "0".repeat(64), esign: { meaning: "Approved", statementSha256: "0".repeat(64), password: "not-a-password" } });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED" });
    expect(listApprovalDecisions(selection)).toEqual([]);
  });

  it("refuses an admin actor in the shared decision function before any audit row is written", async () => {
    const selection = pending();
    const writeAudit = vi.fn<Parameters<typeof decideApprovalInStudio>[0]["writeAudit"]>(() => ({ eventId: "e", receiptId: "r" }));
    for (const decision of ["APPROVE_EXECUTE", "APPROVE_SIMULATE"] as const) {
      await expect(decideApprovalInStudio({ ...selection, actor: { isAdmin: true, username: "bootstrap-admin", userId: "bootstrap-admin",
        roles: ["OWNER", "APPROVER"] }, input: { decision, reason: "Reviewed." }, requireExplicitDecision: true, writeAudit }))
        .rejects.toMatchObject({ statusCode: 403 });
    }
    expect(writeAudit).not.toHaveBeenCalled();
    expect(listApprovalDecisions(selection)).toEqual([]);
  });

  it("lets a signed-in OWNER approve the same kind of request, and the decision counts", async () => {
    const selection = pending();
    const response = await asUser(`/approvals/${selection.approvalRequestId}/approve`, owner, { decision: "APPROVE_EXECUTE", reason: "Reviewed." });
    expect(response.status).toBe(200);
    expect(listApprovalDecisions(selection)).toHaveLength(1);
    expect(getApprovalInboxItem(selection).status).toBe("QUORUM_MET");
  });

  it("answers 409 when a signed-in OWNER replays an approval of a cancelled request, and records nothing", async () => {
    const selection = pending();
    cancelApprovalRequest(selection);
    const replay = await asUser(`/approvals/requests/${selection.approvalRequestId}/decide`, owner, { decision: "APPROVE_EXECUTE", reason: "too late" });
    expect(replay.status, await replay.clone().text()).toBe(409);
    expect(listApprovalDecisions(selection)).toEqual([]);
  });

  it.each([
    ["the deny route", (id: string) => `/approvals/${id}/deny`, { reason: "Not now." }],
    ["decide: deny", (id: string) => `/approvals/requests/${id}/decide`, { decision: "DENY", reason: "Not now." }]
  ])("still lets the admin token deny through %s", async (_label, path, body) => {
    const selection = pending();
    const response = await asAdmin(path(selection.approvalRequestId), body);
    expect(response.status).toBe(200);
    expect(getApprovalInboxItem(selection).status).toBe("DENIED");
  });

  it.each([
    ["an agent's transform task", "/agents/default/transform/attest", { type: "AGENT", agentId: "default" }],
    ["an org node's transform task", "/org/nodes/node-a/transform/attest", { type: "NODE", nodeId: "node-a" }]
  ] as const)("refuses an admin-token attestation of %s; a signed-in owner still attests", async (_label, path, scope) => {
    const body = { taskId: "tsk_admin_token", statement: "Reviewed the change." };
    const refused = await asAdmin(path, body);
    expect(refused.status).toBe(403);
    const answer = await refused.json() as { error: string; code?: string };
    expect(answer.code).toBe("ADMIN_TOKEN_REFUSED");
    expect(answer.error).toContain("The admin token cannot sign a review, an attestation or a release");
    expect(answer.error).toContain("amc user init --username <you>");
    expect(listTransformAttestations(workspace, scope)).toEqual([]);
    const attested = await asUser(path, owner, body);
    expect(attested.status, await attested.clone().text()).toBe(200);
    expect(listTransformAttestations(workspace, scope).map((row) => row.createdByUser)).toEqual(["fixture-owner"]);
  });

  it("refuses an admin-token incident oversight decision; a signed-in owner is still recorded as the reviewer", async () => {
    const created = await asAdmin("/api/v1/incidents", { agentId: "default", title: "oversight fixture" });
    expect(created.status).toBe(201);
    const incidentId = (await created.json() as { data: { incidentId: string } }).data.incidentId;
    const path = `/api/v1/incidents/${incidentId}/oversight`;
    const refused = await asAdmin(path, { decision: "ACKNOWLEDGED", rationale: "Seen." });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED", error: expect.stringContaining("The admin token cannot sign a review, an attestation or a release") });
    const recorded = await asUser(path, owner, { decision: "ACKNOWLEDGED", rationale: "Seen." });
    expect(recorded.status, await recorded.clone().text()).toBe(201);
    expect((await recorded.json() as { data: { reviewerId: string } }).data.reviewerId).toBe("fixture-owner");
  });

  it("judges the admin token by how the caller signed in, not by its name: a signed-in owner named like it still records oversight", async () => {
    const namesake = createSession({ workspace, user: addUser({ workspace, username: "bootstrap-admin", password: "fixture-namesake-password", roles: ["OWNER"] }) });
    const created = await asAdmin("/api/v1/incidents", { agentId: "default", title: "namesake fixture" });
    expect(created.status).toBe(201);
    const incidentId = (await created.json() as { data: { incidentId: string } }).data.incidentId;
    const recorded = await asUser(`/api/v1/incidents/${incidentId}/oversight`, namesake, { decision: "ACKNOWLEDGED", rationale: "Seen." });
    expect(recorded.status, await recorded.clone().text()).toBe(201);
    expect((await recorded.json() as { data: { reviewerId: string } }).data.reviewerId).toBe("bootstrap-admin");
  });

  it("lets the admin token stop with the kill switch but not release it; a signed-in owner releases it", async () => {
    const activated = await asAdmin("/api/v1/runtime/kill-switch", { scope: { kind: "agent", id: "kill-switch-fixture" },
      mode: "stop_new_effects", reason: "drill", incidentId: "inc-kill-fixture" });
    expect(activated.status, await activated.clone().text()).toBe(201);
    const killId = (await activated.json() as { data: { killId: string } }).data.killId;
    const active = () => killSwitchStatus(workspace).kills.some((kill) => kill.killId === killId);
    expect(active()).toBe(true);
    const body = { killId, incidentId: "inc-kill-fixture" };
    const refused = await asAdmin("/api/v1/runtime/kill-switch/release", body);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED", error: expect.stringContaining("The admin token cannot sign a review, an attestation or a release") });
    expect(active()).toBe(true);
    const released = await asUser("/api/v1/runtime/kill-switch/release", owner, body);
    expect(released.status, await released.clone().text()).toBe(201);
    expect((await released.json() as { data: { releasedBy: string } }).data.releasedBy).toBe("fixture-owner");
    expect(active()).toBe(false);
  });

  it("follows the kill switch runbook: sign in, then activate and release with the session cookie alone", async () => {
    // Exactly the headers the runbook's curl lines send: a JSON body and, after sign-in, the session cookie.
    const login = await fetch(origin + "/auth/login", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "fixture-owner", password: "fixture-owner-password", ...fixtureLogin(workspace, "fixture-owner") }) });
    expect(login.status, await login.clone().text()).toBe(200);
    const cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toMatch(/^amc_session=./);
    const withCookie = (path: string, body: unknown) => fetch(origin + path, { method: "POST",
      headers: { "content-type": "application/json", cookie }, body: JSON.stringify(body) });
    const activated = await withCookie("/api/v1/runtime/kill-switch", { scope: { kind: "agent", id: "runbook-fixture" },
      mode: "stop_new_effects", reason: "runbook drill", incidentId: "inc-runbook-fixture" });
    expect(activated.status, await activated.clone().text()).toBe(201);
    const killId = (await activated.json() as { data: { killId: string } }).data.killId;
    const released = await withCookie("/api/v1/runtime/kill-switch/release", { killId, incidentId: "inc-runbook-fixture" });
    expect(released.status, await released.clone().text()).toBe(201);
    expect((await released.json() as { data: { releasedBy: string } }).data.releasedBy).toBe("fixture-owner");
    expect(killSwitchStatus(workspace).kills.some((kill) => kill.killId === killId)).toBe(false);
  });

  it("refuses an admin-token approval of an evidence request before it files anything; two signed-in people still reach quorum", async () => {
    const created = auditRequestCreateForApi({ workspace, scopeType: "WORKSPACE", scopeId: "workspace",
      requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"], requesterUserId: auditorA.payload.username });
    const requestId = created.request.requestId;
    const before = listApprovalRequests({ workspace }).length;

    const refused = await asAdmin(`/audit/requests/${requestId}/approve`, { reason: "admin approve" });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED", error: expect.stringContaining("The admin token cannot approve") });
    expect(listApprovalRequests({ workspace })).toHaveLength(before);
    expect(auditRequestListForApi(workspace).find((row) => row.requestId === requestId)).toMatchObject({ status: "OPEN", pendingApprovalRequestId: null });

    const first = await asUser(`/audit/requests/${requestId}/approve`, owner, { reason: "owner reviewed" });
    expect(first.status).toBe(200);
    const { approvalRequestId } = await first.json() as { approvalRequestId: string };
    const selection = { workspace, agentId: "default", approvalRequestId };
    expect(getApprovalInboxItem(selection).quorum).toMatchObject({ required: 2, received: 1, status: "PENDING" });
    const second = await asUser(`/approvals/${approvalRequestId}/approve`, auditorB, { decision: "APPROVE_EXECUTE", reason: "auditor reviewed" });
    expect(second.status).toBe(200);
    expect(getApprovalInboxItem(selection).quorum).toMatchObject({ received: 2, status: "QUORUM_MET" });
  });
});
