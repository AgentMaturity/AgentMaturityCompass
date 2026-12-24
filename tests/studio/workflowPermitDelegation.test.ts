import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { readSchedules, saveSchedules } from "../../src/autonomy/scheduleStore.js";
import { assertWorkflowPermitCurrent, issueWorkflowPermit, verifyWorkflowPermit } from "../../src/autonomy/workflowPermit.js";
import { revokeLease } from "../../src/leases/leaseStore.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../../src/studio/apiDelegation.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import type { NativeTaskService } from "../../src/studio/nativeTaskTypes.js";
import { taskQueue } from "../../src/studio/taskQueueStore.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { callRoute } from "../helpers/routeCall.js";

const LOADED_MS = 120_000;
const path = "/api/v1/triggers/inventory";
const owner: StudioApiAuthContext = { isAdmin: false, username: "fixture-owner", agentId: null,
  roles: new Set(["OWNER"]), userId: "fixture-id", sessionAuthSource: "LOCAL_USER", nativeCsrfToken: "a".repeat(64) };
afterEach(() => vi.unstubAllEnvs());

function request(url: string, options: {
  body?: unknown; afterRead?: StudioApiAuthContext | null;
  method?: string; headers?: Record<string, string>; auth?: StudioApiAuthContext;
  service?: NativeTaskService; workspace?: string; limited?: boolean; readOnly?: boolean;
} = {}) {
  const quota = { allowed: !options.limited, remaining: 0, limit: 1, resetTs: Date.now(), retryAfterSeconds: 1 };
  return callRoute((pathname, method, req, res, workspace) => {
    req.headers = options.headers ?? {};
    let auth = options.auth ?? null;
    req.once("end", () => { if (options.afterRead !== undefined) auth = options.afterRead; });
    return handleStudioApiDelegation({ req, res, workspace, pathname, method, token: "", clientIp: "127.0.0.1",
      authenticate: () => auth, requireRoles: () => true,
      apiLimiter: () => quota, privilegedApiLimiter: () => quota,
      setRateLimitHeaders: (response, limit) => response.setHeader("X-Remaining", String(limit.remaining)),
      json: (response, status, value) => { response.writeHead(status); response.end(JSON.stringify(value)); Object.defineProperty(response, "writableEnded", { value: true }); },
      nativeExecutionAllowed: () => !options.readOnly, nativeTaskService: options.service,
      nativeAllowedOrigins: ["http://localhost"] });
  }, options.workspace ?? tmpdir(), options.method ?? "POST", url, options.body);
}

test("a trigger accepts no browser credentials, query, body or alternate method", async () => {
  expect((await request("/outside")).handled).toBe(false);
  expect(await request(path, { method: "GET" })).toMatchObject({ status: 405, headers: { "Cache-Control": "no-store" } });
  for (const response of [await request(path + "?goal=change"), await request(path, { headers: { "content-length": "2" } }),
    await request(path, { headers: { "transfer-encoding": "chunked" } })]) {
    expect(response).toMatchObject({ status: 400, json: { error: "Send the workflow path without a query or request body." } });
  }
  expect((await request(path, { readOnly: true })).status).toBe(403);
  expect((await request(path)).status).toBe(403);
  expect(await request(path, { limited: true })).toMatchObject({ status: 429, headers: { "X-Remaining": "0" } });
});

test("helper chats stay private even when sign-in, browser checks or quota block the request", async () => {
  const url = "/api/v1/program-chats";
  const get = (auth?: StudioApiAuthContext, limited = false) => request(url, { auth, limited, method: "GET", headers: { host: "localhost" } });
  expect(await get()).toMatchObject({ status: 401, json: { code: "SESSION_REQUIRED" }, headers: { "Cache-Control": "no-store" } });
  expect(await get(owner, true)).toMatchObject({ status: 429, json: { code: "BUSY" } });
  for (const auth of [{ ...owner, isAdmin: true }, { ...owner, userId: "local-demo" }, { ...owner, roles: new Set(["VIEWER"]) },
    { ...owner, agentId: "worker" }, { ...owner, thisComputer: true as const }, { ...owner, sessionAuthSource: "WORKSPACE_ROUTER" as const }]) {
    expect(await get(auth)).toMatchObject({ status: 403, json: { code: "PERSON_ONLY" } });
  }
  expect(await get(owner)).toMatchObject({ status: 503, json: { code: "HELPER_UNAVAILABLE" } });
  expect(await request(url + "/start", { auth: owner, headers: { host: "localhost" } }))
    .toMatchObject({ status: 403, json: { code: "NATIVE_INTENT_REQUIRED" } });
  expect((await request("/api/v1/native-tasks", { auth: { ...owner, agentId: "worker" } })).status).toBe(403);
  expect(await request("/api/v1/fleet/freeze/lift", { auth: { ...owner, username: null } }))
    .toMatchObject({ status: 403, json: { code: "PERSON_REQUIRED" } });
  expect((await request("/api/v1/drift/freeze/lift", { auth: { ...owner, isAdmin: true } })).status).toBe(403);
});

test("one signed event permit admits only its reviewed workflow and revocation stops further use", async () => {
  const root = mkdtempSync(join(tmpdir(), "amc-permit-"));
  const workspace = join(root, "workspace");
  vi.stubEnv("AMC_HOME", join(root, "operator"));
  vi.stubEnv("AMC_CREDENTIALS_FILE", join(root, "credentials"));
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  initWorkspace({ workspacePath: workspace, trustBoundaryMode: "isolated" });
  const { owner: user } = initUsersConfig({ workspace, username: "fixture-owner", password: randomUUID() });
  const definition = { id: "inventory", goal: "Count the fictional desks.", runAs: "default", maxRounds: 1, everyMs: 60_000,
    dispatch: { kind: "event", ownerUserId: user.userId, provider: "stub", maxTokens: 128, maxRuns: 1, expiresTs: Date.now() + 300_000 } };
  const service = createNativeTaskService({ workspace, environment: { ...process.env, AMC_DETACHED_TASKS: "1", AMC_UNSAFE_UNCONFINED_SHELL: "0" } });
  try {
    saveSchedules(workspace, [definition]);
    const read = readSchedules(workspace);
    if (!read.ok) throw new Error(read.reason);
    const schedule = read.schedules[0]!;
    const refusal = "The signed workflow or its dedicated event permission is unavailable.";
    expect(() => issueWorkflowPermit(workspace, "other", read.digest)).toThrow(refusal);
    expect(() => issueWorkflowPermit(workspace, schedule.id, "stale")).toThrow(refusal);
    const grant = issueWorkflowPermit(workspace, schedule.id, read.digest);
    expect(grant.path).toBe(path);
    expect(grant.expiresTs).toBeLessThanOrEqual(definition.dispatch.expiresTs);
    const permit = verifyWorkflowPermit(workspace, schedule, read.digest, grant.token);
    expect(permit.leaseId).toBe(grant.leaseId);
    expect(() => verifyWorkflowPermit(workspace, schedule, "changed", grant.token)).toThrow(refusal);
    expect(() => verifyWorkflowPermit(workspace, { ...schedule, dispatch: { ...schedule.dispatch!, maxTokens: 129 } },
      read.digest, grant.token)).toThrow(refusal);
    const paused = { ...schedule, enabled: false };
    expect(() => assertWorkflowPermitCurrent(workspace, paused, permit)).toThrow(refusal);
    expect(() => assertWorkflowPermitCurrent(workspace, paused, permit, true)).not.toThrow();
    for (const patch of [{ expiresTs: 1 }, { issuedTs: Date.now() + 600_000 }, { keys: "0".repeat(64) },
      { expiresTs: definition.dispatch.expiresTs + 1 }, { issuedTs: 1 }]) {
      expect(() => assertWorkflowPermitCurrent(workspace, schedule, { ...permit, ...patch })).toThrow(refusal);
    }
    const post = (headers: Record<string, string>) => request(path, { workspace, service, headers });
    const signal = { "x-amc-lease": grant.token };
    expect((await post({})).status).toBe(401);
    expect((await post({ ...signal, cookie: "session" })).status).toBe(403);
    expect((await post({ "x-amc-lease": "invalid.invalid" })).status).toBe(403);
    const approved = await post(signal);
    expect(approved).toMatchObject({ status: 202, json: { ok: true } });
    const id = approved.json?.data.taskId as string;
    expect((await post(signal)).json?.data.taskId).toBe(id);
    const admission = taskQueue(workspace).read(id)!.admission;
    expect(admission).toMatchObject({ scheduleId: schedule.id, workflow: { permit }, input: { prompt: definition.goal } });
    expect(JSON.stringify(admission).includes(grant.token)).toBe(false);
    revokeLease(workspace, grant.leaseId, "fixture withdrawal");
    expect(() => assertWorkflowPermitCurrent(workspace, schedule, permit)).toThrow(refusal);
    expect((await post(signal)).status).toBe(403);
  } finally {
    await service.close();
    lockVault(workspace);
    rmSync(root, { recursive: true, force: true });
  }
}, LOADED_MS);

test("a reported observation may not outlive the identity or write access that submitted it", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-observation-"));
  try {
    const options = { workspace, auth: owner, body: { agentId: "default", eventType: "response" },
      headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json",
        "x-amc-native-intent": "task-workspace-v1", "x-amc-native-csrf": owner.nativeCsrfToken! } };
    const url = "/api/v1/watch/profiler/event";
    expect(await request(url, { ...options, afterRead: null })).toMatchObject({ status: 401, json: { error: "missing or invalid token" } });
    expect(await request(url, { ...options, afterRead: { ...owner, userId: "different" } })).toMatchObject({
      status: 403, json: { error: "authenticated authority changed while the request was prepared" } });
    expect(await request(url, { ...options, readOnly: true })).toMatchObject({
      status: 403, json: { error: "Sign in to a writable workspace before recording observations." } });
  } finally { rmSync(workspace, { recursive: true, force: true }); }
});
