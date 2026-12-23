/// <reference types="node" />
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, expect, test, vi } from "vitest";
import { isDirectPerson } from "../src/studio/directPerson.js";
import { a4Workspace, serviceFor } from "./a4/a4Harness.js";
import { cleanupGovernanceFixtures } from "./governor/governanceFixture.js";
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
    await service.endPlanChats!("session:LOCAL_USER:elsewhere");
    expect(release).not.toHaveBeenCalled();
    await service.endPlanChats!(actor.principalId);
    expect(poll().state).toBe("released");
    expect((await service.resume(actor, task.taskId, 2)).state).toBe("idle");
    expect((await service.fork(actor, task.taskId, { clientRequestId: randomUUID(), expectedRevision: 2 })).state).toBe("idle");
    expect(actor.plan.open).toHaveBeenCalledTimes(3);
    await service.endPlanChats!(actor.principalId);
    expect(release).toHaveBeenCalledTimes(3);
  } finally {
    await service.close();
    for (const writer of sessions.values()) writer.disposeWithoutClosing();
  }
}, 90_000);
