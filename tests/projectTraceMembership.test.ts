import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { addUser, createSession, initUsersConfig, revokeSessionByToken, revokeUser } from "../src/auth/authApi.js";
import type { UserRole } from "../src/auth/roles.js";
import { ensureLeaseRevocationStore, issueLeaseForCli } from "../src/leases/leaseCli.js";
import { createProjectTraceReader } from "../src/sdk/projectTraceReader.js";
import { startStudioApiServer } from "../src/studio/studioServer.js";
import { projectionLeaseRoute } from "../src/watch/traceProjection.js";

describe("tracked per-project trace sharing", () => {
  let root: string, workspace: string, api: Awaited<ReturnType<typeof startStudioApiServer>>;
  type Human = {id: string; token: string; cookie: string};
  const people = new Map<string, Human>();
  let proof: string;
  const base = "/api/v1/trace-projections/";
  const selected = {agentId: "agent-a", projectId: "first"};
  const params = "?agent=agent-a&project=first";
  const journal = () => join(workspace, ".amc", "project-trace-grants");
  const person = (name: string) => people.get(name)!;
  const headers = (name: string) => ({cookie: person(name).cookie});
  function get(path: string, user = "reader") { return fetch(api.url + path, {headers: headers(user)}); }
  function post(body: unknown, user = "owner", extras: Record<string, string> = {}) {
    return fetch(api.url + base + "grants", {method: "POST", headers: {...headers(user), "content-type":"application/json",
      origin: new URL(api.url).origin, "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": proof, ...extras}, body: JSON.stringify(body)});
  }
  function issue(subject: string, expiresMs = Date.now() + 300_000) {
    return {action: "issue", ...selected, subjectUserId: person(subject).id, expiresMs};
  }
  function revoke(subject: string) { return {action: "revoke", ...selected, subjectUserId: person(subject).id}; }
  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "amc-trace-members-"));
    workspace = join(root, "workspace");
    vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
    vi.stubEnv("AMC_VAULT_PASSPHRASE", "synthetic-membership-fixture");
    initWorkspace({workspacePath: workspace, trustBoundaryMode: "isolated"});
    initUsersConfig({workspace, username: "bootstrap", password: "test-bootstrap-password"});
    const assignments: Record<string, UserRole[]> = {owner:["OWNER"], reader:["VIEWER"], audit:["AUDITOR"], operator:["OPERATOR"],
      approver:["APPROVER"], mixed:["AGENT","VIEWER"], expired:["VIEWER"]};
    for (const [username, roles] of Object.entries(assignments)) {
      const user = addUser({workspace, username, roles, password: "synthetic-test-password"});
      const {token} = createSession({workspace, user});
      people.set(username, {id:user.userId, token, cookie:"amc_session=" + token});
    }
    ensureLeaseRevocationStore(workspace);
    api = await startStudioApiServer({workspace, port:0, host:"127.0.0.1", token:"synthetic-admin"});
    const options = await get("/api/v1/native-tasks/options", "owner");
    expect(options.status).toBe(200);
    proof = (await options.json()).data.nativeCsrfToken;
    expect(proof).toMatch(/^[a-f0-9]{64}$/);
    for (const [agentId, project] of [["agent-a","first"], ["agent-b","first"], ["agent-a","second"]] as const) {
      const lease = issueLeaseForCli({workspace, agentId, ttl:"10m", scopes:"hook:observe", routes:"/hooks/otlp/v1/traces,"+projectionLeaseRoute(project),
        models:"*", rpm:100, tpm:1}).token;
      const span = {traceId:"5".repeat(32), spanId:"6".repeat(16), name:"omitted-prompt-content"};
      const delivered = await fetch(api.url+"/v1/traces", {method:"POST", headers:{"content-type":"application/json", "x-amc-lease":lease},
        body: JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[span]}]}]})});
      expect(delivered.status).toBe(200);
    }
  }, 60_000);
  afterAll(async () => { if (api) await api.close(); if (root) rmSync(root, {recursive:true, force:true}); vi.unstubAllEnvs(); });

  it("requires a tracked owner and same-origin intent to sign membership", async () => {
    expect((await get(base+"spans"+params)).status).toBe(403);
    const payload = issue("reader");
    expect((await post(payload, "owner", {"x-amc-native-csrf": "wrong"})).status).toBe(403);
    expect((await post(payload, "owner", {origin: "https://unrelated.invalid"})).status).toBe(403);
    const opts = await (await get("/api/v1/native-tasks/options", "operator")).json();
    expect((await post(payload, "operator", {"x-amc-native-csrf":opts.data.nativeCsrfToken})).status).toBe(403);
    for (const subject of ["mixed", "approver", "owner"]) expect((await post(issue(subject))).status).toBe(400);
    expect((await post({...payload, subjectUserId:"unknown"})).status).toBe(400);
    expect((await post({...payload, expiresMs:Date.now()-1})).status).toBe(400);
    expect((await post({...payload, expiresMs:Date.now()+8*86_400_000})).status).toBe(400);
    const first = await post(payload);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({action:"issue", changed:true, revision:1});
    expect(await (await post(payload)).json()).toMatchObject({changed:false, revision:1});
  });
  it("enforces exact scope on SDK, source links and page downloads despite colliding trace and span IDs", async () => {
    for (const subject of ["audit", "operator"]) expect((await post(issue(subject))).status).toBe(200);
    for (const user of ["audit", "operator", "reader"]) {
      const reader = createProjectTraceReader({baseUrl:api.url, sessionCookie:person(user).cookie});
      const page = await reader.list(selected);
      expect(page.spans).toHaveLength(1);
      expect(await reader.exportPage(selected)).toEqual(page);
      const row = page.spans[0]!;
      expect((await reader.open(row)).eventHash).toBe(row.eventHash);
      const detail = await get("/trace-investigation"+params+"&lease="+row.leaseId+"&event="+row.eventId, user);
      expect(detail.status).toBe(200);
      const detailHtml = await detail.text();
      expect(detailHtml.includes("Draft command for this span")).toBe(user === "operator");
      expect(detailHtml).not.toContain("omitted-prompt-content");
      const download = await get(base+"export"+params,user);
      expect(download.headers.get("content-disposition")).toContain("attachment");
      expect(await download.json()).toEqual(page);
      for (const wrong of ["?agent=agent-b&project=first", "?agent=agent-a&project=second"]) {
        for (const path of [base+"spans", base+"export", "/trace-investigation"]) expect((await get(path+wrong,user)).status).toBe(403);
        expect((await get(base+"span"+wrong+"&lease="+row.leaseId+"&event="+row.eventId,user)).status).toBe(403);
      }
    }
    const html = await (await get("/trace-investigation"+params)).text();
    expect(html).toContain("Download this page as JSON");
    expect(html).not.toContain("omitted-prompt-content");
    expect((await get("/trace-investigation")).status).toBe(403);
  });
  it("requires an independent membership in another workspace with identical resource IDs", async () => {
    const otherWorkspace = join(root, "second-workspace");
    initWorkspace({workspacePath:otherWorkspace, trustBoundaryMode:"isolated"});
    initUsersConfig({workspace:otherWorkspace,username:"other-owner",password:"second-test-password"});
    const makeSession = (username: string, roles: UserRole[]) => createSession({workspace:otherWorkspace,
      user:addUser({workspace:otherWorkspace,username,roles,password:"second-test-password"})}).token;
    const otherOwner = makeSession("owner", ["OWNER"]);
    const otherViewer = makeSession("reader", ["VIEWER"]);
    ensureLeaseRevocationStore(otherWorkspace);
    const otherApi = await startStudioApiServer({workspace:otherWorkspace, port:0, host:"127.0.0.1", token:"second-synthetic-admin"});
    try {
      const lease = issueLeaseForCli({workspace:otherWorkspace, agentId:selected.agentId, ttl:"10m", scopes:"hook:observe",
        routes:"/hooks/otlp/v1/traces," + projectionLeaseRoute(selected.projectId), models:"*", rpm:100, tpm:1}).token;
      const span = {traceId:"5".repeat(32),spanId:"6".repeat(16)};
      const delivery = await fetch(otherApi.url+"/v1/traces", {method:"POST", headers:{"content-type":"application/json","x-amc-lease":lease},
        body:JSON.stringify({resourceSpans:[{scopeSpans:[{spans:[span]}]}]})});
      expect(delivery.status).toBe(200);
      const otherOwnerReader = createProjectTraceReader({baseUrl:otherApi.url,sessionCookie:"amc_session="+otherOwner});
      expect((await otherOwnerReader.list(selected)).spans[0]).toMatchObject(span);
      for (const token of [otherViewer,person("reader").token]) {
        const otherReader = createProjectTraceReader({baseUrl:otherApi.url, sessionCookie:"amc_session="+token});
        await expect(otherReader.exportPage(selected)).rejects.toThrow(/403/);
      }
    } finally { await otherApi.close(); }
  }, 30_000);
  it("denies new reads immediately after expiry, session revocation, grant revocation and local journal rollback", async () => {
    const expires = Date.now()+60_000;
    expect((await post(issue("expired",expires))).status).toBe(200);
    expect((await get(base+"spans"+params,"expired")).status).toBe(200);
    const clock = vi.spyOn(Date, "now").mockImplementation(() => expires+1);
    try { expect((await get(base+"spans"+params,"expired")).status).toBe(403); } finally { clock.mockRestore(); }
    revokeSessionByToken({workspace,token:person("operator").token});
    expect((await get(base+"spans"+params,"operator")).status).toBe(403);
    const reader = createProjectTraceReader({baseUrl:api.url, sessionCookie:person("reader").cookie});
    const source = (await reader.list(selected)).spans[0]!;
    expect(await (await post(revoke("reader"))).json()).toMatchObject({changed:true});
    expect(await (await post(revoke("reader"))).json()).toMatchObject({changed:false});
    for (const path of [base+"export"+params, "/trace-investigation"+params+"&lease="+source.leaseId+"&event="+source.eventId]) expect((await get(path)).status).toBe(403);
    const latest = join(journal(), readdirSync(journal()).filter(n => n.endsWith(".json")).sort().at(-1)!);
    const bytes = readFileSync(latest);
    rmSync(latest);
    try {
      for (const user of ["audit","reader"]) expect((await get(base+"spans"+params,user)).status).toBe(503);
    } finally { writeFileSync(latest, bytes); }
    expect((await get(base+"spans"+params,"reader")).status).toBe(403);
    expect((await get(base+"spans"+params,"audit")).status).toBe(200);
    revokeUser({workspace, username:"audit"});
    expect((await get(base+"export"+params,"audit")).status).toBe(403);
    expect((await post(issue("audit"))).status).toBe(400);
    expect((await post(revoke("audit"))).status).toBe(200);
  }, 30_000);
});
