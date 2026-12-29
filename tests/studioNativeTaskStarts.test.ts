import * as setupPlans from "../src/a4/planTools.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openLedger } from "../src/ledger/ledger.js";
import { applyStarterProfile } from "../src/setup/starterProfiles.js";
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
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { chatsEntrance, someone } from "./helpers/chatsEntrance.js";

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

const paused = { statusCode: 409, code: "NATIVE_CHAT_PAUSED", message: "You paused this chat, so AMC sends nothing into it by itself until you send a message." };
const anotherStudio = () => createNativeTaskService({ workspace, credentialsHome: home, credentialsFile: join(home, "credentials.yaml"),
  environment: { HOME: home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE } });

test("a pause survives reopening and blocks every automatic entry before a program starts", async () => {
  const id = await idle(), turn = next(), fork = { expectedRevision: 1, clientRequestId: randomUUID() };
  expect(await service.release(me, id, 1, "pause")).toMatchObject({ pausedByPerson: true, state: "released" });
  await service.close();
  service = anotherStudio();
  expect(service.poll(me, id).task.pausedByPerson).toBe(true);
  await expect(service.turn(me, id, { ...turn, byItself: true })).rejects.toMatchObject(paused);
  await expect(service.resume(me, id, 1, true)).rejects.toMatchObject(paused);
  await expect(service.fork(me, id, { ...fork, byItself: true })).rejects.toMatchObject(paused);
  await expect(service.fork(me, id, { ...fork, words: true, takeOver: true })).rejects.toMatchObject(paused);
  expect(AMCNativeClient.start).toHaveBeenCalledTimes(1);
  expect(service.poll(me, id).task.pausedByPerson).toBe(true);
  const copy = await service.fork(me, id, fork);
  expect(copy.forkedFrom).toBe(id);
  expect((await service.fork(me, id, fork)).taskId).toBe(copy.taskId);
}, 60000);

test("a press clears the pause only on admission, and replaying that request keeps a later pause", async () => {
  const id = await idle(), turn = next();
  await service.release(me, id, 1, "pause");
  await expect(service.turn(me, id, { ...turn, expectedRevision: 2 })).rejects.toMatchObject({ statusCode: 409 });
  expect(service.poll(me, id).task.pausedByPerson).toBe(true);
  expect((await service.turn(me, id, turn)).pausedByPerson).toBeUndefined();
  await vi.waitFor(() => expect(service.poll(me, id).task.state).toBe("idle"));
  await service.release(me, id, 2, "pause");
  expect(await service.turn(me, id, turn)).toMatchObject({ revision: 2, pausedByPerson: true });
  expect(AMCNativeClient.start).toHaveBeenCalledTimes(2);
  expect((await service.resume(me, id, 2)).pausedByPerson).toBeUndefined();
}, 60000);

test("a second Studio sees and changes the pause without closing the first writer", async () => {
  const id = await idle(), second = anotherStudio();
  try {
    await second.release(me, id, 1, "pause");
    expect(service.poll(me, id).task).toMatchObject({ pausedByPerson: true, state: "idle" });
    expect(closed).toEqual([false]);
    await expect(service.turn(me, id, { ...next(), byItself: true })).rejects.toMatchObject(paused);
    expect((await service.resume(me, id, 1)).pausedByPerson).toBeUndefined();
    expect(second.poll(me, id).task.pausedByPerson).toBeUndefined();
  } finally { await second.close(); }
}, 60000);

test.each(["rest", "idle", "capacity", "runtime"])("an automatic %s lets the next automatic question wake the chat", async kind => {
  const id = await idle();
  if (kind === "rest") await service.release(me, id, 1, "rest");
  else if (kind === "capacity") for (let i = 0; i < 4; i++) await idle();
  else {
    const now = Date.now(), end = service.poll(me, id).task.runtimeStopsAt!;
    const clock = vi.spyOn(Date, "now").mockReturnValue(kind === "idle" ? now + 900001 : end + 1);
    await vi.advanceTimersByTimeAsync(10000);
    clock.mockRestore();
  }
  await vi.waitFor(() => expect(service.poll(me, id).task.state).toBe("released"));
  expect(service.poll(me, id).task.pausedByPerson).toBeUndefined();
  expect(await service.turn(me, id, { ...next(), byItself: true })).toMatchObject({ revision: 2 });
}, 60000);

test("a pause while a copy starts also pauses the copy and preserves its request number", async () => {
  const id = await idle(), second = anotherStudio(), request = { clientRequestId: randomUUID(), expectedRevision: 1, words: true as const };
  const start = vi.mocked(AMCNativeClient.start), original = start.getMockImplementation()!;
  start.mockImplementationOnce(async (...args) => {
    await second.release(me, id, 1, "pause");
    return original(...args);
  });
  try {
    await expect(service.fork(me, id, { ...request, byItself: true })).rejects.toMatchObject(paused);
    const copy = service.list(me).find(one => one.forkedFrom === id)!;
    expect(copy.pausedByPerson).toBe(true);
    expect((await service.fork(me, id, request)).taskId).toBe(copy.taskId);
    expect(start).toHaveBeenCalledTimes(2);
  } finally { await second.close(); }
}, 60000);

test.each(["turn", "resume"])("another window can pause an automatic %s while the program starts", async action => {
  const id = await idle(), second = anotherStudio();
  await service.release(me, id, 1, "rest");
  const start = vi.mocked(AMCNativeClient.start), original = start.getMockImplementation()!;
  start.mockImplementationOnce(async (...args) => {
    await second.release(me, id, 1, "pause");
    return original(...args);
  });
  try {
    const message = { ...next(), byItself: true as const };
    const pending = action === "turn" ? service.turn(me, id, message) : service.resume(me, id, 1, true);
    await expect(pending).rejects.toMatchObject(paused);
    expect(start).toHaveBeenCalledTimes(2);
    expect(service.poll(me, id).task).toMatchObject({ revision: 1, pausedByPerson: true });
    await expect(service.turn(me, id, message)).rejects.toMatchObject(paused);
    expect(start).toHaveBeenCalledTimes(2);
    expect(await service.turn(me, id, next())).toMatchObject({ revision: 2 });
  } finally { await second.close(); }
}, 60_000);

test("a pause during the release of an expired program stops its automatic replacement", async () => {
  const id = await idle(), second = anotherStudio();
  const expires = service.poll(me, id).task.runtimeStopsAt!;
  const clock = vi.spyOn(Date, "now").mockReturnValue(expires + 1);
  releases[0]!.mockImplementationOnce(async () => { await second.release(me, id, 1, "pause"); });
  try {
    await expect(service.turn(me, id, { ...next(), byItself: true })).rejects.toMatchObject(paused);
    expect(service.poll(me, id).task).toMatchObject({ revision: 1, pausedByPerson: true });
    expect(closed).toEqual([true]);
    expect(AMCNativeClient.start).toHaveBeenCalledOnce();
  } finally { clock.mockRestore(); await second.close(); }
}, 60_000);

test("a paused plan chat names the pause before checking the account for an automatic message", async () => {
  const signedIn = vi.fn(async () => true);
  const actor = { ...me, plan: { signedIn, forget() {}, open: vi.fn(async () => ({ secret: randomUUID(), usableForMs: 180_000 })) } };
  const { taskId } = await service.start(actor, { ...request(), provider: "chatgpt", model: "m" });
  await vi.waitFor(() => expect(service.poll(actor, taskId).task.state).toBe("idle"));
  await service.release(actor, taskId, 1, "pause");
  signedIn.mockClear().mockResolvedValue(false);
  const message = next();
  await expect(service.turn(actor, taskId, { ...message, byItself: true })).rejects.toMatchObject(paused);
  expect(signedIn).not.toHaveBeenCalled();
  await expect(service.turn(actor, taskId, message)).rejects.toMatchObject({ code: "NATIVE_CHATGPT_SIGN_IN" });
  expect(signedIn).toHaveBeenCalledOnce();
  expect(service.poll(actor, taskId).task.pausedByPerson).toBe(true);
}, 60_000);

test("a reviewed example ends with one answer and cannot be paused", async () => {
  const trial = { ...request(), maxSteps: 1, maxTokens: 1024 };
  const { contextDigest } = trialContext(workspace, me.agentId, "stub");
  const binding = trialReview(me, trial, { contextDigest, projectId: "a4p_" + "a".repeat(32), headDigest: "3".repeat(64),
    headSeq: 2, answersDigest: "1".repeat(64), packDigest: null, connection: "sample" });
  const { taskId } = await service.start(me, trial, { binding, assertCurrent() {} });
  await expect(service.release(me, taskId, 1, "pause")).rejects.toMatchObject({ code: "NATIVE_TRIAL_COMPLETE" });
  const record = new NativeTaskDescriptors(workspace).read(taskId);
  expect(record?.trial).toEqual(binding);
  expect(record?.pausedByPerson).toBeUndefined();
}, 60_000);

test("a pause stays in the record when the program cannot restart", async () => {
  const id = await idle();
  await service.release(me, id, 1, "pause");
  vi.mocked(AMCNativeClient.start).mockRejectedValueOnce(new Error("Program unavailable"));
  expect(await service.resume(me, id, 1)).toMatchObject({ state: "failed", pausedByPerson: true });
  expect(new NativeTaskDescriptors(workspace).read(id)?.pausedByPerson).toBe(true);
  await expect(service.turn(me, id, { ...next(), byItself: true })).rejects.toMatchObject(paused);
  expect(AMCNativeClient.start).toHaveBeenCalledTimes(2);
}, 60_000);

test("ending a permission requires a pending permission and leaves a running chat alone", async () => {
  const id = await idle();
  await expect(service.release(me, id, 1, "end-permission")).rejects.toMatchObject({ statusCode: 409, code: "NATIVE_TASK_CHANGED" });
  const view = service.poll(me, id).task;
  expect(view.state).toBe("idle");
  expect(view.pausedByPerson).toBeUndefined();
  expect(closed).toEqual([false]);
}, 60_000);

const person = { ...me, pageChat: true } as const;
async function folderRequest() {
  initToolsConfig(workspace, { tools: { version: 1, denyByDefault: true, allowedTools: [
    { name: "fs.read", actionClass: "READ_ONLY" }, { name: "glob", actionClass: "READ_ONLY" }
  ] } });
  initBudgets(workspace, "default");
  initApprovalPolicy(workspace);
  writeRuntimeFirewallPolicy({ workspace, mode: "observe" });
  const { scope } = await service.configuration(person);
  expect(scope.ready).toBe(true);
  expect(scope.tools.map(({ name }) => name).sort()).toEqual(["fs.read", "glob"]);
  return { ...request(), tools: "workspace" as const, toolsDigest: scope.digest! };
}

test.each([
  { planned: ["fs.read"], choice: { toolNames: ["glob"] }, code: "NATIVE_SCOPE_CHANGED" },
  { planned: [], choice: {}, code: "NATIVE_TOOLS_NOT_READY" },
  { planned: ["fs.read"], choice: { mcp: ["user:calendar"] }, code: "NATIVE_PLAN_TOOLS" }
])("Studio refuses a start outside the current Setup with $code", async ({ planned, choice, code }) => {
  const start = await folderRequest();
  vi.spyOn(setupPlans, "planTools").mockReturnValue(planned);
  await expect(service.start(person, { ...start, ...choice })).rejects.toMatchObject({ statusCode: 409, code });
  expect(AMCNativeClient.start).not.toHaveBeenCalled();
});

test("a copy under today's rules gets just the tools in the new Setup", async () => {
  const parent = await service.start(person, await folderRequest());
  await vi.waitFor(() => expect(service.poll(person, parent.taskId).task.state).toBe("idle"));
  vi.spyOn(setupPlans, "planTools").mockReturnValue(["fs.read"]);
  const copy = await service.fork(person, parent.taskId, { clientRequestId: randomUUID(), expectedRevision: 1, whole: true, newTools: true });
  expect(copy).toMatchObject({ forkedFrom: parent.taskId, tools: "workspace", toolNames: ["fs.read"] });
});

test.each(["close", "archive", "delete words", "replace with another AI", "ask before everything"])(
  "AMC ends the chat's yes once on Approvals and in the record for %s", async action => {
    clearAgentMarkersForTest();
    const { owner } = applyStarterProfile(workspace, "coding", { username: "asha", password: randomUUID() });
    const actor = { ...me, principalId: `session:LOCAL_USER:${owner.userId}`, pageChat: true } as const;
    const { scope } = await service.configuration(actor);
    const { taskId, sessionId, error } = await service.start(actor, { ...request(), tools: "workspace", toolsDigest: scope.digest!, smallChanges: true });
    expect(error).toBeNull();
    await vi.waitFor(() => expect(service.poll(actor, taskId).task.state).toBe("idle"));
    const page = await chatsEntrance(workspace, someone(owner.userId), service);
    const approvals = async () => {
      const response = await fetch(`${page.origin}/api/v1/approvals/standing`);
      expect(response.status).toBe(200);
      return (await response.json() as { data: { steps: { id: string; sessionId: string }[] } }).data.steps;
    };
    try {
      const before = await approvals();
      expect(before).toMatchObject([{ sessionId, covers: "small-changes", givenBy: "asha" }]);
      if (action !== "close" && action !== "ask before everything") {
        await service.release(actor, taskId, 1);
        expect(await approvals()).toEqual(before);
      }
      // The stand-in writes the closing row, also when the program ended elsewhere before the page acts.
      if (["close", "archive", "delete words"].includes(action)) sessions.get(sessionId!)!.close({ reason: "finished" });
      if (action === "close") {
        expect(await service.verify(actor, taskId, 1)).toMatchObject({ state: "closed" });
      } else if (action === "ask before everything") {
        for (const expectedRevision of [1, 2]) {
          await service.turn(actor, taskId, { ...next(), expectedRevision, way: "ask-all" });
          await vi.waitFor(() => expect(service.poll(actor, taskId).task.state).toBe("idle"));
          expect(await approvals()).toEqual([]);
        }
      } else if (action === "replace with another AI") {
        const copy = await service.fork(actor, taskId, { expectedRevision: 1, clientRequestId: randomUUID(), words: true,
          provider: "lmstudio", model: "fixture", replaces: true });
        expect(copy).toMatchObject({ state: "idle", error: null, provider: "lmstudio" });
      } else if (action === "delete words") {
        expect(await page.send("POST", `/${taskId}/delete-words`, { confirmed: true })).toMatchObject({ status: 200, data: { messages: 1 } });
      } else {
        const archive = () => fetch(`${page.origin}/api/v1/native-tasks/${taskId}/archive?agentId=default`,
          { method: "POST", headers: page.page, body: JSON.stringify({ expectedRevision: 1 }) });
        expect((await archive()).status).toBe(200);
        expect((await archive()).status).toBe(200);
      }
      expect(await approvals()).toEqual([]);
      const ledger = openLedger(workspace, { readonly: true });
      try {
        const ends = ledger.getAllEvents().filter(row => row.event_type === "audit" && row.meta_json.includes("STANDING_YES_ENDED"));
        expect(ends.map(row => JSON.parse(row.meta_json) as unknown)).toMatchObject([
          { auditType: "STANDING_YES_ENDED", chatSessionId: sessionId, standingId: before[0]!.id, username: "asha" }
        ]);
      } finally { ledger.close(); }
    } finally { await page.close(); }
  }, 60_000);
