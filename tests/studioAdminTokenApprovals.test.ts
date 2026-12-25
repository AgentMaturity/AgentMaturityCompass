import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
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
    for (const name of AGENT_ENV_MARKERS) vi.stubEnv(name, "");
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
    ["approve with no decision", (id: string) => `/approvals/${id}/approve`, undefined],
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

  it("sends one change for each successful stop, lift and report, without reasons", async () => {
    const stream = await fetch(origin + "/events/org", { headers: { cookie: `amc_session=${owner.token}` }, signal: AbortSignal.timeout(45_000) });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader(), decoder = new TextDecoder();
    try {
      const stop = "/api/v1/runtime/kill-switch", freeze = "/api/v1/fleet/freeze";
      const reason = "private fixture words";
      const first = await asUser(freeze, owner, { agentId: "default", reason });
      expect(first.status).toBe(201);
      const { incidentId } = (await first.json() as { data: { incidentId: string } }).data;
      const lift = { incidentId, agentId: "default", reason };
      expect((await asAdmin(freeze + "/lift", lift)).status).toBe(403);
      expect((await asUser(freeze + "/lift", auditorA, lift)).status).toBe(403);
      expect((await asUser(freeze + "/lift", owner, lift)).status).toBe(200);
      const all = await asUser(stop, owner, { mode: "stop_all", reason });
      expect(all.status).toBe(201);
      const { killId } = (await all.json() as { data: { killId: string } }).data;
      expect((await asUser(stop + "/release", owner, { killId, incidentId: "report", reason })).status).toBe(201);
      expect((await asUser("/api/v1/incidents", owner, { title: reason })).status).toBe(201);
      let data = "";
      while (!data.includes("event: INCIDENT_CREATED")) {
        const chunk = await reader.read();
        if (chunk.done) break;
        data += decoder.decode(chunk.value);
      }
      expect(data).not.toContain(reason);
      expect([...data.matchAll(/^event: (FREEZE_\w+|KILL_SWITCH_\w+|INCIDENT_CREATED)$/gm)].map(match => match[1]))
        .toEqual(["FREEZE_APPLIED", "FREEZE_LIFTED", "KILL_SWITCH_ACTIVATED", "KILL_SWITCH_RELEASED", "INCIDENT_CREATED"]);
    } finally { await reader.cancel(); }
  }, 60_000);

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
    expect(cookie).toMatch(/^amc_session(?:_[0-9a-f]{10})?=./);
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

  it("shows the exact external report on the review page only and accepts owner-last approval in Studio", async () => {
    const path = "/audit/binder/export";
    const outFile = ".amc/audit/binders/exports/agent/default/owner-review.amcaudit";
    const input = { externalShare: true, scopeType: "AGENT", scopeId: "default", outFile };
    const requested = await asUser(path, owner, input);
    expect(requested.status).toBe(202);
    const { approvalRequestId } = await requested.json() as { approvalRequestId: string };
    const approval = "/approvals/requests/" + approvalRequestId;
    const get = async (session: Session, suffix = "") => {
      const result = await fetch(origin + approval + suffix, { headers: { cookie: "amc_session=" + session.token } });
      expect(result.status).toBe(200);
      return result.json() as Promise<{ call?: { lines: string[]; approveHere: boolean }; requestDigestSha256: string; status: string }>;
    };
    expect(JSON.stringify(await get(auditorA, "/view"))).not.toContain("owner-review.amcaudit");
    const sign = async (person: Session) => {
      const detail = await get(person);
      expect(detail.call?.approveHere).toBe(true);
      expect(detail.call?.lines.join(" ")).toContain(outFile);
      expect(detail.call?.lines.join(" ")).toContain("agent default");
      expect(JSON.stringify(detail.call)).not.toContain(workspace);
      return asUser(approval + "/decide", person, { decision: "APPROVE_EXECUTE", reason: "Reviewed the full report",
        expectedRequestDigestSha256: detail.requestDigestSha256 });
    };
    expect((await sign(auditorA)).status).toBe(200);
    expect((await sign(auditorB)).status).toBe(200);
    expect((await get(auditorA)).status).toBe("PENDING");
    const second = createSession({ workspace, user: addUser({ workspace, username: "second-owner", password: "second-review-password", roles: ["OWNER"] }) });
    expect((await sign(second)).status).toBe(200);
    const result = await asUser(path, owner, { approvalRequestId });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ outFile });
  }, 60_000);

  it("serves the reviewed bytes only to an eligible session after two other people agree", async () => {
    const get = (path: string, session: Session) => fetch(origin + path, { headers: { cookie: "amc_session=" + session.token } });
    const second = createSession({ workspace, user: addUser({ workspace, username: "case-owner", password: "another-review-password", roles: ["OWNER"] }) });
    const input = { scopeType: "AGENT", scopeId: "default", reader: { name: "Inspector", kind: "auditor" }, omit: [], externalShare: true };
    const path = "/audit/binder/export";
    expect((await asAdmin("/audit/binder/preview", input)).status).toBe(403);
    const preview = await asUser("/audit/binder/preview", owner, input);
    expect(preview.status, await preview.clone().text()).toBe(200);
    expect(preview.headers.get("cache-control")).toContain("no-store");
    const { reviewId, digest, files } = await preview.json();
    const reply = await asUser(path, owner, { reviewId, digest, externalShare: true });
    expect(reply.status, await reply.clone().text()).toBe(202);
    const { approvalRequestId } = await reply.json();
    const review = "/audit/binder/reviews/" + approvalRequestId;
    expect((await get(review, owner)).status).toBe(403);
    for (const reviewer of [auditorA, second]) {
      const draft = await get(review, reviewer);
      expect(draft.status).toBe(200);
      const copy = await draft.json();
      expect(copy.files).toEqual(files);
      const vote = await asUser("/approvals/requests/" + approvalRequestId + "/decide", reviewer,
        { decision: "APPROVE_EXECUTE", reason: "Checked all papers", expectedRequestDigestSha256: copy.requestDigestSha256 });
      expect(vote.status, await vote.clone().text()).toBe(200);
    }
    const result = await asUser(path, owner, { approvalRequestId });
    expect(result.status, await result.clone().text()).toBe(200);
    const { binder, outFile, checkCode } = await result.json();
    expect(checkCode).toMatch(/^AMC2-/);
    const download = "/audit/binders/" + binder.binderId + "/file";
    const archive = await get(download, auditorB);
    expect(archive.status).toBe(200);
    expect(archive.headers.get("content-type")).toBe("application/gzip");
    expect(Buffer.from(await archive.arrayBuffer())).toEqual(readFileSync(join(workspace, outFile)));
    expect((await get(download + "?file=elsewhere", owner)).status).toBe(400);
  }, 90_000);

  it("refuses a cross-scope file before inviting reviewers to sign", async () => {
    const result = await asUser("/audit/binder/export", owner, { externalShare: true, scopeType: "AGENT", scopeId: "default",
      outFile: ".amc/audit/binders/exports/workspace/workspace/other-scope.amcaudit" });
    expect(result.status).toBe(400);
  });

  it("requires a named owner to start or redeem an external report approval", async () => {
    for (const body of [{ externalShare: true }, { approvalRequestId: "unknown-share" }]) {
      const response = await asAdmin("/audit/binder/export", body);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED" });
    }
  });

  it("requires an identified auditor for new evidence requests", async () => {
    const before = auditRequestListForApi(workspace);
    const response = await asAdmin("/audit/requests/create", { requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"] });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "ADMIN_TOKEN_REFUSED" });
    expect(auditRequestListForApi(workspace)).toEqual(before);
  });

  it("refuses ambiguous scope and partial evidence selectors before signing an audit request", async () => {
    const before = auditRequestListForApi(workspace);
    const requestedItems = ["control:ACCESS_CONTROL.SSO_SCIM"];
    const wrong = [
      { scopeType: "STATION", scopeId: "health" }, { scopeType: false }, { scopeType: null },
      { scope: "AGENT", id: "claims" }, { scopeId: "claims" }, { scopeType: "NODE" },
      { scopeType: "AGENT", scopeId: "workspace" }, { scopeType: "AGENT", scopeId: " " },
      { scopeType: "agent", scopeId: "OTHER.Agent" }, { scopeType: "AGENT", scopeId: "-alias" },
      { scopeType: "WORKSPACE", scopeId: "claims" }, { scopeType: "NODE", scopeId: ["a"] },
      { requestedItems: ["artifact:evidence"] }, { requestedItems: ["artifact:evidence@123"] },
      { requestedItems: ["artifact:evidence@" + "a".repeat(65)] },
      { requestedItems: ["artifact:evidence@" + "a".repeat(64) + "@extra"] },
      { requestedItems: [{ kind: "ARTIFACT_HASH", id: "evidence", sha256: "z".repeat(64) }] },
      { requestedItems: ["control:UNKNOWN.ABSENT"] }, { requestedItems: [...requestedItems, "control:UNKNOWN.ABSENT"] },
      { requestedItems: ["proof:lookup"] }, { requestedItems: ["control:"] }, { requestedItems: [null] },
      { items: ["control:another"] }, { requestedItems: [requestedItems[0], ""] }
    ];
    for (const input of wrong) {
      const response = await asUser("/audit/requests/create", auditorA, { requestedItems, ...input });
      expect(response.status, JSON.stringify(input)).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.any(String) });
    }
    expect(auditRequestListForApi(workspace)).toEqual(before);
    const valid = await asUser("/audit/requests/create", auditorA, {
      scopeType: "agent", scopeId: "default", items: requestedItems
    });
    expect(valid.status).toBe(201);
    expect(await valid.json()).toMatchObject({ request: { scope: { type: "AGENT", id: "default" },
      requestedItems: [{ kind: "CONTROL", controlId: "ACCESS_CONTROL.SSO_SCIM" }] } });
  });

  it("tracks a single signed request through two distinct reviews and private Studio fulfillment", async () => {
    const response = await asUser("/audit/requests/create", auditorA, { requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"] });
    expect(response.status).toBe(201);
    const { request: { requestId } } = await response.json() as { request: { requestId: string } };
    const card = async (actor: Session) => {
      const result = await fetch(origin + "/audit/requests", { headers: { cookie: `amc_session=${actor.token}` } });
      expect(result.status).toBe(200);
      const rows = await result.json() as { requests: Array<{ requestId: string; pendingApprovalRequestId: string | null; review: {
        state: string; requestSha256: string; approvalDigestSha256?: string; canReview: boolean } }> };
      return rows.requests.find(row => row.requestId === requestId)!;
    };
    const initial = await card(owner);
    expect(initial.review).toMatchObject({ state: "NEEDS_OWNER", requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/), canReview: true });
    const path = "/audit/requests/" + requestId;
    const stale = await asUser(path + "/approve", owner, { expectedEvidenceDigestSha256: "0".repeat(64) });
    expect(stale.status).toBe(409);
    expect((await card(owner)).pendingApprovalRequestId).toBeNull();
    expect((await asUser(path + "/approve", owner, { expectedEvidenceDigestSha256: initial.review.requestSha256 })).status).toBe(200);
    const next = await card(auditorB);
    expect(next.review).toMatchObject({ state: "PENDING", required: 2, received: 1, canReview: true });
    expect(next.review.approvalDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect((await card(owner)).review.canReview).toBe(false);
    expect((await card(auditorA)).review.canReview).toBe(false);
    const approval = await asUser("/approvals/requests/" + next.pendingApprovalRequestId + "/decide", auditorB,
      { decision: "APPROVE_EXECUTE", expectedRequestDigestSha256: next.review.approvalDigestSha256, reason: "checked the items" });
    expect(approval.status).toBe(200);
    expect((await card(owner)).review).toMatchObject({ state: "READY", received: 2 });
    expect((await asUser(path + "/fulfill", owner, { outFile: "wrong.place" })).status).toBe(400);
    const finished = await asUser(path + "/fulfill", owner, {});
    expect(finished.status).toBe(200);
    expect(await finished.json()).toMatchObject({ request: { status: "FULFILLED" }, export: { binder: { v: 2, disclosure: { requestId } } } });
    expect((await card(owner)).review).toMatchObject({ state: "CLOSED", canReview: false });
  }, 60000);

  it("holds an altered request before the first approval is opened", async () => {
    const { request, path } = auditRequestCreateForApi({ workspace, scopeType: "WORKSPACE", scopeId: "workspace",
      requestedItems: ["control:ACCESS_CONTROL.SSO_SCIM"], requesterUserId: auditorA.payload.username });
    const before = listApprovalRequests({ workspace }).length;
    const saved = readFileSync(path);
    try {
      writeFileSync(path, JSON.stringify({ ...request, scope: { type: "AGENT", id: "other" } }));
      expect((await asUser("/audit/requests/" + request.requestId + "/approve", owner, {})).status).toBe(409);
      expect(listApprovalRequests({ workspace })).toHaveLength(before);
    } finally { writeFileSync(path, saved); }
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
