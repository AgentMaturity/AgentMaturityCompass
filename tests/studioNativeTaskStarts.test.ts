import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { lockVault } from "../src/vault/vault.js";
import { SessionService } from "../src/session/sessionService.js";
import { SessionHistoryRefused } from "../src/session/sessionHistoryReader.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import * as projection from "../src/studio/nativeTaskProjection.js";
import * as residency from "../src/residency/admissionWords.js";
import { trialContext, trialReview } from "../src/studio/nativeTrial.js";
import type { NativeTaskService } from "../src/studio/nativeTaskTypes.js";

const me = { principalId: "session:LOCAL_USER:one", agentId: "default", demo: false };
const other = { ...me, principalId: "session:LOCAL_USER:two" };
const request = () => ({ clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Hello" } as const);
const next = () => ({ clientRequestId: randomUUID(), expectedRevision: 1, prompt: "Again" });
let workspace: string, home: string, service: NativeTaskService;
const sessions = new Map<string, SessionService>();
const releases: ReturnType<typeof vi.fn<() => Promise<void>>>[] = [];
const closed: boolean[] = [];

// Real signed histories and admissions, with a controllable child handoff and release.
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "start-home-"));
  workspace = mkdtempSync(join(tmpdir(), "start-chat-"));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", randomUUID());
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  service = createNativeTaskService({ workspace, credentialsHome: home, credentialsFile: join(home, "credentials.yaml"),
    environment: { HOME: home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });
  vi.spyOn(AMCNativeClient, "start").mockImplementation(async () => {
    const index = closed.push(false) - 1;
    const release = vi.fn(async () => {});
    releases.push(release);
    function open(id?: string) {
      const writer = id ? sessions.get(id)! : new SessionService(workspace);
      if (!id) {
        writer.open({ agentId: "default", harnessVersion: "test", compositionDigest: "chat", policyDigest: "chat" });
        sessions.set(writer.sessionId, writer);
      }
      return { sessionId: writer.sessionId, release, prompt(text: string) {
        writer.startTurn({ trigger: "user" }); writer.startStep(); writer.recordUserMessage(text);
        writer.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "OK", stopReason: "end_turn" });
        writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
        return { result: Promise.resolve(), cancel() {} };
      } };
    }
    return { capabilities: {}, newSession: async () => open(), resumeSession: async (id: string) => open(id),
      forkSession: async () => open(), close: async () => { closed[index] = true; } } as unknown as AMCNativeClient;
  });
});
afterEach(async () => {
  await service.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const writer of sessions.values()) writer.disposeWithoutClosing();
  sessions.clear(); releases.length = 0; closed.length = 0;
  lockVault(workspace);
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});
async function idle(actor = me): Promise<string> {
  const { taskId } = await service.start(actor, request());
  await vi.waitFor(() => expect(service.poll(actor, taskId).task.state).toBe("idle"));
  return taskId;
}

test("Stop waits while another chat gives way and a replacement cannot take the stopped start", async () => {
  const id = await idle();
  await service.release(me, id, 1);
  for (let n = 0; n < 4; n++) await idle();
  let unblock!: () => void;
  releases[1]!.mockImplementationOnce(() => new Promise<void>(done => { unblock = done; }));
  const sent = service.turn(me, id, next());
  await vi.waitFor(() => expect(unblock).toBeDefined());
  const stopping = service.release(me, id, 1);
  await expect(service.resume(me, id, 1)).rejects.toMatchObject({ statusCode: 409 });
  expect(service.poll(me, id).task.state).toBe("releasing");
  unblock();
  await expect(sent).rejects.toMatchObject({ code: "NATIVE_START_CANCELLED" });
  expect(await stopping).toMatchObject({ state: "released", error: null, revision: 1 });
  expect(closed).toEqual([true, true, false, false, false]);
}, 60_000);

test("a stop during a moving read sends nothing, and a new message is safe from the idle sweep", async () => {
  const id = await idle();
  await service.release(me, id, 1);
  const moving = () => { throw new SessionHistoryRefused("CHANGED", "moving"); };
  const read = vi.spyOn(projection, "readNativeTaskProjection").mockImplementationOnce(moving);
  const sent = service.turn(me, id, next());
  await Promise.resolve();
  expect(read).toHaveBeenCalled();
  service.cancel(me, id, 1);
  await expect(sent).rejects.toMatchObject({ code: "NATIVE_START_CANCELLED" });
  expect(closed).toEqual([true]);
  expect(await service.resume(me, id, 1)).toMatchObject({ state: "idle" });
  const clock = vi.spyOn(Date, "now"), now = Date.now();
  clock.mockReturnValue(now + 15 * 60_000);
  read.mockImplementationOnce(moving);
  const second = service.turn(me, id, next());
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await second).toMatchObject({ revision: 2 });
  expect(closed).toEqual([true, false]);
}, 60_000);

test("refused starts, copies and wakes leave every owner's idle chats in place", async () => {
  const sleeping = await idle();
  await service.release(me, sleeping, 1);
  const theirs = await idle(other), mine = [await idle(), await idle(), await idle()];
  const unchanged = () => {
    expect(service.poll(other, theirs).task.state).toBe("idle");
    for (const id of mine) expect(service.poll(me, id).task.state).toBe("idle");
    expect(closed).toEqual([true, false, false, false, false]);
  };
  const deny = async (attempt: Promise<unknown>, code: string) => {
    await expect(attempt).rejects.toMatchObject({ code: "NATIVE_" + code });
    unchanged();
  };
  await deny(service.turn(other, sleeping, next()), "TASK_NOT_FOUND");
  await deny(service.turn(me, sleeping, { ...next(), expectedRevision: 2 }), "STALE_REVISION");
  await deny(service.start(me, { ...request(), provider: "lmstudio" }), "MODEL_REQUIRED");
  await deny(service.fork(me, sleeping, { clientRequestId: randomUUID(), expectedRevision: 1, words: true, provider: "openai", model: "fixture" }), "CREDENTIAL_MISSING");
  await deny(service.start(me, { ...request(), tools: "workspace", toolsDigest: "1".repeat(64) }), "SCOPE_CHANGED");
  const trial = { ...request(), maxSteps: 1, maxTokens: 1024 };
  const { contextDigest } = trialContext(workspace, me.agentId, "stub");
  const binding = trialReview(me, trial, { contextDigest, projectId: "a4p_" + "a".repeat(32), headDigest: "3".repeat(64),
    headSeq: 2, answersDigest: "1".repeat(64), packDigest: null, connection: "sample" });
  await deny(service.start(me, { ...trial, prompt: "Changed" }, { binding, assertCurrent() {} }), "REVIEW_CHANGED");
  vi.spyOn(residency, "storageAdmissionRefusal").mockReturnValueOnce({ reason: "denied", detail: "denied", message: "Storage refused." });
  await deny(service.start(me, request()), "RESIDENCY_REFUSED");
  vi.spyOn(NativeTaskDescriptors.prototype, "list").mockReturnValueOnce(Array(2_000).fill(new NativeTaskDescriptors(workspace).read(sleeping)!));
  await deny(service.start(me, request()), "TASK_HISTORY_LIMIT");
  const read = vi.spyOn(projection, "readNativeTaskProjection");
  read.mockImplementation(() => { throw new Error("invalid record"); });
  await deny(service.turn(me, sleeping, next()), "EVIDENCE_UNAVAILABLE");
  read.mockReset();
  const record = new NativeTaskDescriptors(workspace).read(sleeping)!;
  const snapshot = projection.readNativeTaskProjection(workspace, record.sessionId!, me.agentId);
  read.mockReturnValueOnce({ ...snapshot, interruptedAt: Date.now() });
  await expect(service.turn(me, sleeping, next())).rejects.toMatchObject({ code: "NATIVE_RESUME_REFUSED",
    message: "AMC lost the program behind this chat and waits a minute before it starts it again. Send your message again then. Your message was not sent." });
  unchanged();
}, 60_000);

test("cancelling a copy while its program starts leaves the old chat in the list", async () => {
  const id = await idle();
  let unblock!: () => void;
  const wait = new Promise<void>(done => { unblock = done; });
  const close = vi.fn(async () => {});
  vi.mocked(AMCNativeClient.start).mockImplementationOnce(async () => {
    await wait;
    return { close } as unknown as AMCNativeClient;
  });
  const copy = service.fork(me, id, { expectedRevision: 1, clientRequestId: randomUUID(), words: true, replaces: true });
  await vi.waitFor(() => expect(AMCNativeClient.start).toHaveBeenCalledTimes(2));
  const child = service.list(me).find(task => task.forkedFrom === id)!;
  service.cancel(me, child.taskId, 1);
  unblock();
  expect(await copy).toMatchObject({ state: "released", error: null });
  expect(close).toHaveBeenCalledOnce();
  expect(service.list(me).map(task => task.taskId)).toContain(id);
}, 60_000);
