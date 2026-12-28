/// <reference types="node" />
import { randomUUID } from "node:crypto";
import { createServer, request as httpRequest, type IncomingMessage } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { isDirectPerson } from "../src/studio/directPerson.js";
import { a4Workspace, serviceFor } from "./a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
import { handleStudioApiDelegation, type StudioApiAuthContext } from "../src/studio/apiDelegation.js";
import { nativeCsrfTokenForSession } from "../src/studio/nativeAdmission.js";
import type { NativeTaskActor, NativeTaskService } from "../src/studio/nativeTaskTypes.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { acpRouteFor } from "../src/acp/acpStdioMain.js";
import { nativeRouteFor } from "../src/cli-agent-options.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { personTransport } from "../src/acp/acpPersonChat.js";
import { responsesImageStream } from "./fixtures/nativeResponsesImageStream.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";

afterEach(() => { vi.restoreAllMocks(); cleanupGovernanceFixtures(); });
test("a direct owner read needs no Origin, a write does, and forwarded, remote and approver access fails", () => {
  const host = "localhost:49731";
  const socket = { localPort: 49731, localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" };
  const check = (headers: object, method = "GET", roles = ["OWNER"], authSource = "LOCAL_USER", remote = socket.remoteAddress) =>
    isDirectPerson({ method, headers: { host, ...headers }, socket: { ...socket, remoteAddress: remote } } as IncomingMessage,
      { authSource, roles }, "OWNER");
  expect(check({})).toBe(true);
  expect(check({}, "POST")).toBe(false);
  expect(check({ origin: "http://" + host }, "POST")).toBe(true);
  for (const headers of [{ forwarded: "" }, { "x-forwarded-for": "" }, { host: "other" }, { origin: "https://other" }])
    expect(check(headers)).toBe(false);
  expect(check({}, "GET", ["APPROVER"])).toBe(false);
  expect(check({}, "GET", ["OWNER"], "WORKSPACE_ROUTER")).toBe(false);
  expect(check({}, "GET", ["OWNER"], "LOCAL_USER", "192.0.2.1")).toBe(false);
});

test("only the signed-in owner sees the plan and a private, pending, signed chat authorizes each request", async () => {
  clearAgentMarkersForTest();
  const { workspace, owner } = a4Workspace({ solo: true });
  const service = serviceFor(workspace), secret = randomUUID();
  const principalId = "session:LOCAL_USER:" + owner.userId;
  const plain = { principalId, agentId: "default", demo: false };
  const model = "test-model", models = [{ id: model, name: "Model" }];
  const actor = { ...plain, plan: { signedIn: async () => true, models: () => models,
    open: vi.fn(async () => ({ secret, usableForMs: 3500_000 })), forget: vi.fn() } };
  const input = { agentId: "default", clientRequestId: randomUUID(), provider: "chatgpt" as const, tools: "none" as const, model, prompt: "Hello" };
  const start = vi.spyOn(AMCNativeClient, "start").mockRejectedValue(new Error("Stop before dispatch"));
  try {
    expect((await service.configuration(plain)).providers.some(p => p.id === "chatgpt")).toBe(false);
    expect((await service.configuration(actor)).providers).toContainEqual(expect.objectContaining({ id: "chatgpt", plan: true, models, tools: false, credential: null }));
    for (const user of [plain, { ...plain, principalId: "bootstrap-admin" }, { ...plain, principalId: "session:LOCAL_USER:other" }])
      await expect(service.start(user, input)).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.start(actor, { ...input, detached: true })).rejects.toThrow();
    await expect(service.start(actor, { ...input, tools: "workspace", toolsDigest: "c".repeat(64) })).rejects.toThrow();
    expect(start).not.toHaveBeenCalled();
    const task = await service.start(actor, input);
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]?.[0].env?.AMC_CHATGPT_ACCESS_TOKEN === secret).toBe(true);
    expect(JSON.stringify(task).includes(secret)).toBe(false);
    const init = { workspace, agentId: "default", providerId: "chatgpt", model, tools: "none" as const, maxRetries: "0",
      credentialsMode: "operator-only" as const, initiator: principalId.slice(8), systemPrompt: "Hello", steeringTaskId: task.taskId };
    expect(acpRouteFor({ ...init, steeringTaskId: undefined })).toHaveProperty("error");
    expect(() => nativeRouteFor("chatgpt", {}, model)).toThrow();
    const tasks = new NativeTaskDescriptors(workspace);
    const d = tasks.read(task.taskId)!;
    tasks.write({ ...d, pendingTurn: true, sessionId: "chat" });
    const base = vi.fn(async () => responsesImageStream());
    const send = personTransport(init, "chat", base);
    const req = { method: "POST" as const, url: "https://api.openai.com/v1/responses", headers: {}, body: Buffer.alloc(0) };
    await send(req);
    tasks.write({ ...d, sessionId: "chat", pendingTurn: false });
    await expect(send(req)).rejects.toThrow();
    expect(base).toHaveBeenCalledTimes(1);
    expect(acpRouteFor({ ...init, initiator: "LOCAL_USER:other" })).toHaveProperty("error");
    vi.stubEnv("AMC_EVALUATED_AGENT", "1");
    expect(acpRouteFor(init)).toHaveProperty("error");
  } finally { await service.close(); }
}, 60_000);

test("Studio caps the runtime, authorizes each message and stops only this owner's plan children", async () => {
  clearAgentMarkersForTest();
  const { SessionService } = await import("../src/session/sessionService.js");
  const { workspace, owner } = a4Workspace({ solo: true });
  const service = serviceFor(workspace);
  const sessions = new Map<string, InstanceType<typeof SessionService>>();
  const release = vi.fn(async () => {});
  function launch(id?: string) {
    const writer = id ? sessions.get(id)! : new SessionService(workspace);
    if (!id) {
      writer.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "chat", policyDigest: "chat" });
      sessions.set(writer.sessionId, writer);
    }
    return { sessionId: writer.sessionId, release, prompt(text: string) {
      writer.startTurn({ trigger: "user" }); writer.startStep(); writer.recordUserMessage(text);
      writer.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "OK", stopReason: "end_turn" });
      writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
      return { result: Promise.resolve(), cancel() {} };
    } };
  }
  const client = { newSession: async () => launch(), forkSession: async () => launch(), resumeSession: async (id: string) => launch(id),
    close: async () => {}, capabilities: {} };
  vi.spyOn(AMCNativeClient, "start").mockResolvedValue(client as unknown as AMCNativeClient);
  const plain = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false };
  const actor = { ...plain, plan: { signedIn: async () => true, forget() {},
    open: vi.fn(async () => ({ secret: randomUUID(), usableForMs: 180_000 })) } };
  try {
    const task = await service.start(actor, { agentId: "default", clientRequestId: randomUUID(), provider: "chatgpt", tools: "none", model: "m", prompt: "First" });
    const poll = () => service.poll(actor, task.taskId).task;
    expect(task.runtimeStopsAt).toBeGreaterThan(Date.now());
    expect(task.runtimeStopsAt).toBeLessThanOrEqual(Date.now() + 120_000);
    await vi.waitFor(() => expect(poll().state).toBe("idle"), { timeout: 10_000 });
    const next = { expectedRevision: 1, clientRequestId: randomUUID(), prompt: "Next" };
    await expect(service.turn(plain, task.taskId, next)).rejects.toMatchObject({ statusCode: 403 });
    await service.turn(actor, task.taskId, next);
    await vi.waitFor(() => expect(poll().state).toBe("idle"), { timeout: 10_000 });
    const copy = { clientRequestId: randomUUID(), expectedRevision: 2, words: true as const, provider: "stub" as const };
    await expect(service.fork(plain, task.taskId, copy)).rejects.toMatchObject({ code: "NATIVE_PERSON_ONLY" });
    const stub = await service.fork(actor, task.taskId, copy);
    expect(stub.state).toBe("idle");
    const back = { clientRequestId: randomUUID(), expectedRevision: 1, words: true as const, provider: "chatgpt" as const, model: "m" };
    await expect(service.fork(plain, stub.taskId, back)).rejects.toMatchObject({ code: "NATIVE_PERSON_ONLY" });
    await service.endPlanChats!("session:LOCAL_USER:elsewhere");
    expect(release).not.toHaveBeenCalled();
    await service.endPlanChats!(actor.principalId);
    expect(poll().state).toBe("released");
    expect((await service.resume(actor, task.taskId, 2)).state).toBe("idle");
    expect((await service.fork(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 2 })).state).toBe("idle");
    expect(actor.plan.open).toHaveBeenCalledTimes(3);
    await service.endPlanChats!(actor.principalId);
    expect(release).toHaveBeenCalledTimes(3);
    expect((await service.fork(actor, stub.taskId, back)).state).toBe("idle");
  } finally {
    await service.close();
    for (const writer of sessions.values()) writer.disposeWithoutClosing();
  }
}, 90_000);

test("over HTTP only the owner who sits at this computer is handed the plan", async () => {
  clearAgentMarkersForTest();
  const { workspace, owner } = a4Workspace({ solo: true });
  const person: StudioApiAuthContext = { isAdmin: false, agentId: null, username: "owner", userId: owner.userId, roles: new Set(["OWNER"]),
    nativeCsrfToken: nativeCsrfTokenForSession({ nonce: randomUUID() }), sessionAuthSource: "LOCAL_USER" };
  let auth = person, writable = true;
  const seen = vi.fn();
  let offered: NativeTaskActor["plan"];
  const service = { openKeyStore: () => { throw new Error("closed"); }, configuration: async (actor: NativeTaskActor) => {
    offered = actor.plan;
    seen(!!actor.plan);
    return { agentId: actor.agentId, providers: [] };
  } };
  const server = createServer((req, res) => {
    void handleStudioApiDelegation({ pathname: new URL(req.url!, "http://local").pathname, method: "GET", req, res, workspace, token: "unused", clientIp: "127.0.0.1",
      authenticate: () => auth, requireRoles: () => true, json: (to, status, value) => { to.statusCode = status; to.end(JSON.stringify(value)); },
      apiLimiter: () => ({ allowed: true, limit: 9, remaining: 9, resetTs: 1, retryAfterSeconds: 0 }),
      privilegedApiLimiter: () => ({ allowed: true, limit: 9, remaining: 9, resetTs: 1, retryAfterSeconds: 0 }),
      setRateLimitHeaders: () => {}, nativeTaskService: service as unknown as NativeTaskService, nativeExecutionAllowed: () => writable,
      nativeAllowedOrigins: ["http://" + req.headers.host] });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  let status: number | undefined;
  const plan = async (who: Partial<StudioApiAuthContext> = {}, headers: Record<string, string> = {}) => {
    auth = { ...person, ...who }; seen.mockClear();
    await new Promise<void>((resolve, reject) => httpRequest({ port, host: "127.0.0.1", path: "/api/v1/native-tasks/options", headers },
      res => { status = res.statusCode; res.resume(); res.once("end", resolve); }).once("error", reject).end());
    return seen.mock.calls[0]?.[0];
  };
  try {
    expect(await plan()).toBe(true);
    expect(status).toBe(200);
    const local = offered!;
    expect(await local.signedIn()).toBe(false);
    expect(local.models?.()).toBeUndefined();
    await expect(local.open("fixture")).rejects.toMatchObject({ statusCode: 409, code: "NATIVE_CHATGPT_SIGN_IN" });
    local.forget();
    for (const who of [{ isAdmin: true }, { userId: "local-demo" }, { roles: new Set(["APPROVER"]) }, { nativeCsrfToken: null }, { sessionAuthSource: "WORKSPACE_ROUTER" }])
      expect([who, await plan(who as Partial<StudioApiAuthContext>)]).not.toEqual([who, true]);
    const away: Record<string, string>[] = [{ "x-forwarded-for": "192.0.2.1" }, { forwarded: "for=192.0.2.1" }, { host: "studio.example" }];
    for (const headers of away) expect([headers, await plan({}, headers)]).not.toEqual([headers, true]);
    vi.stubEnv("AMC_EVALUATED_AGENT", "1");
    expect(await plan()).toBe(false);
    vi.unstubAllEnvs();
    writable = false;
    expect(await plan()).toBe(false);
    await expect(local.open("fixture")).rejects.toMatchObject({ statusCode: 409, code: "NATIVE_CHATGPT_SIGN_IN" });
  } finally { vi.unstubAllEnvs(); server.close(); }
}, 60_000);

test("an answer stopped because the pass ended says so and how to go on", async () => {
  clearAgentMarkersForTest();
  const { SessionService } = await import("../src/session/sessionService.js");
  const { workspace, owner } = a4Workspace({ solo: true });
  const service = serviceFor(workspace), writer = new SessionService(workspace);
  writer.open({ agentId: "default", harnessVersion: "fixture", compositionDigest: "chat", policyDigest: "chat" });
  let cancel = () => {};
  const session = { sessionId: writer.sessionId, release: async () => {}, prompt(text: string) {
    writer.startTurn({ trigger: "user" }); writer.startStep(); writer.recordUserMessage(text);
    return { result: new Promise<void>((_, reject) => { cancel = () => reject(new Error("cancelled")); }), cancel: () => cancel() };
  } };
  vi.spyOn(AMCNativeClient, "start").mockResolvedValue({ newSession: async () => session, close: async () => {}, capabilities: {} } as unknown as AMCNativeClient);
  const actor = { principalId: "session:LOCAL_USER:" + owner.userId, agentId: "default", demo: false,
    plan: { signedIn: async () => true, forget() {}, open: async () => ({ secret: randomUUID(), usableForMs: 65_000 }) } };
  try {
    const task = await service.start(actor, { agentId: "default", clientRequestId: randomUUID(), provider: "chatgpt", tools: "none", model: "m", prompt: "First" });
    await vi.waitFor(() => expect(service.poll(actor, task.taskId).task.error).toMatch(/^The pass from OpenAI for this chat ended/), { timeout: 60_000, interval: 500 });
  } finally { await service.close(); writer.disposeWithoutClosing(); }
}, 120_000);
