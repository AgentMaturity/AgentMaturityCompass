/** A chat that goes on in a new one: what is refused before anything is copied, and what stays when the new one does not start. */
import { randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { QUESTION_READY_AUDIT } from "../../src/agent/handOver.js";
import { sha256Hex } from "../../src/utils/hash.js";
import { activateKillSwitch } from "../../src/runtime/killSwitch.js";
import { AMCNativeRefusedError } from "../../src/sdk/nativeAgentErrors.js";
import { SessionService } from "../../src/session/sessionService.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import type { Entry } from "../../src/studio/nativeTaskEntry.js";
import { nativeTaskFork, type ForkHooks } from "../../src/studio/nativeTaskFork.js";
import { LiveWords } from "../../src/studio/nativeTaskLive.js";
import { NativeTaskServiceError, type NativeTaskView } from "../../src/studio/nativeTaskTypes.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";
import { imageInput } from "../fixtures/nativeAcpImageRuntime.js";
import { LONGEST_TIMES } from "../../src/studio/chatTimes.js";
import { chatNumber, PERSON } from "../helpers/aboutYouChat.js";

const LOADED_MS = 120_000;
type ForkInput = Parameters<ReturnType<typeof nativeTaskFork>["fork"]>[2];
const actor = { principalId: "session:LOCAL_USER:" + PERSON, agentId: "default", demo: false };
let workspace: string, store: NativeTaskDescriptors, session: SessionService, old: Entry, entries: Map<string, Entry>;
let start: ReturnType<typeof vi.fn<ForkHooks["prepare"]>>, end: ReturnType<typeof vi.fn<ForkHooks["endFor"]>>, stopped: Entry[];

const entryOf = (descriptor: NativeTaskDescriptor): Entry => ({ descriptor, state: "idle", error: null, projectionAt: 0, touchedAt: 0, runtimeStartedAt: 0,
  startupCancelled: false, startupAbort: new AbortController(), verification: "not-verified", live: new LiveWords(), times: LONGEST_TIMES });

/** The signed records and the recorded session are real. Only the program behind a chat is replaced, by `start` and `end`. */
function copyService(from: Entry, all = false) {
  const hooks: ForkHooks = { workspace, maxSteps: 8, descriptors: store, toolsNow: () => { if (from.descriptor.tools !== "workspace") throw new Error("no folder"); return { toolsDigest: "d".repeat(64), toolNames: ["fs_read", "bash", "folder_read"] }; }, hadAll: () => all, chatAi: ai => ai, control: () => from, assertOwner: () => {}, assertUniqueSubmission: () => {},
    assertOffered: async () => ({ choices: [] }) as unknown as Awaited<ReturnType<ForkHooks["assertOffered"]>>, assertToolPin: () => {}, capacity: () => {}, prepare: start, endFor: end, carryName: () => { throw new Error("no name"); },
    remember: d => { const entry = entries.get(d.taskId) ?? entryOf(d); entries.set(d.taskId, entry); return entry; },
    stop: async entry => { stopped.push(entry); },
    view: ({ descriptor: { taskId, provider, model, maxTokens }, state, error }) => ({ taskId, provider, model, maxTokens, state, error }) as NativeTaskView };
  return nativeTaskFork(hooks);
}
function fork(input: Partial<ForkInput> = {}, from = old, all = false): Promise<NativeTaskView> {
  // `words: undefined` asks for an exact copy, and the request then has no such field at all.
  const request = Object.fromEntries(Object.entries({ clientRequestId: randomUUID(), expectedRevision: 1, words: true, ...input }).filter(([, value]) => value !== undefined));
  return copyService(from, all).fork(actor, from.descriptor.taskId, request as ForkInput);
}
const chats = () => store.list(true).length;
async function refused(input: Partial<ForkInput>, code: string, message: string | RegExp, from = old): Promise<void> {
  const before = chats();
  await expect(fork(input, from)).rejects.toMatchObject({ code: `NATIVE_${code}`, message: typeof message === "string" ? message : expect.stringMatching(message) });
  expect(chats()).toBe(before);
}
function answer(words: string, asks: boolean | string = false): void {
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("How do I water tomatoes?");
  session.startStep();
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", stopReason: "end_turn", content: words });
  if (asks) {
    const questions = [typeof asks === "string" ? { folder: asks, question: "Read the notes" } : { command: "pwd", question: "Check the folder" }];
    session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify({ questions }),
      meta: { auditType: QUESTION_READY_AUDIT, v: 1, callId: "here", questionsSha256: sha256Hex(JSON.stringify(questions)), count: 1, need: typeof asks === "string" ? "folder" : "command" } });
  }
  session.endStep({ stopReason: "end_turn", usage: null });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
}

beforeEach(() => {
  ({ workspace } = governanceFixture());
  session = new SessionService(workspace);
  session.open({ agentId: "default", harnessVersion: "chat", compositionDigest: "a".repeat(64), policyDigest: "b".repeat(64) });
  answer("In the morning.");
  store = new NativeTaskDescriptors(workspace);
  old = entryOf(store.read(chatNumber(workspace, session.sessionId))!);
  entries = new Map();
  stopped = [];
  start = vi.fn<ForkHooks["prepare"]>(async (_actor, entry) => { entry.descriptor = { ...entry.descriptor, sessionId: "new-session" }; entry.state = "idle"; });
  end = vi.fn<ForkHooks["endFor"]>(async (entry, continuedBy) => { entry.descriptor = { ...entry.descriptor, continuedBy }; });
}, LOADED_MS);
afterEach(() => { cleanupGovernanceFixtures(); });

test("a stop switch keeps the words of a chat away from the stopped AI, and only from that one", async () => {
  await activateKillSwitch({ workspace, issuedBy: "fixture-owner", scope: { kind: "provider", id: "openai" }, mode: "stop_all", reason: "Fixture stop", incidentId: null });
  const denied = "The rules for this chat do not allow that AI to read it.";
  await refused({ provider: "openai", model: "fixture" }, "DESTINATION_DENIED", denied);
  // No words were copied, yet the first question of a failed chat is asked again: its AI has to be allowed too.
  old.descriptor = { ...old.descriptor, lastFailure: { kind: "ai", code: "NO_CONTACT", revision: 1 } };
  await refused({ provider: "openai", model: "fixture", upTo: 0 }, "DESTINATION_DENIED", denied);
  expect(await fork({ provider: "ollama", model: "fixture" })).toMatchObject({ provider: "ollama", model: "fixture", state: "idle", error: null });
  expect(start).toHaveBeenCalledOnce();
}, LOADED_MS);

test("nothing is copied from a chat that never started, still answers or was changed on disk", async () => {
  await refused({}, "NO_SESSION", /never started/, entryOf({ ...old.descriptor, sessionId: null }));
  await refused({ upTo: 2 }, "FORK_UP_TO", "This chat has 1 message. Choose a number from 0 to 1.");
  const running = { ...old, state: "running" as const };
  await refused({}, "TURN_BUSY", /not finished yet/, running);
  await refused({ replaces: true, upTo: 0 }, "TURN_BUSY", /not finished yet/, running);
  await refused({ upTo: 2 }, "TURN_BUSY", /not finished yet/, running);

  // The page does not know of this answer, but its writer still holds the session.
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("And in winter?");
  await refused({}, "TURN_BUSY", /not finished yet/);

  const db = new Database(join(workspace, ".amc", "evidence.sqlite"));
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]) db.exec(`DROP TRIGGER "${name}"`);
    db.prepare("UPDATE evidence_events SET writer_sig = '00' WHERE session_id = ? AND event_type = 'user/message'").run(session.sessionId);
  } finally { db.close(); }
  for (const input of [{}, { words: undefined }]) await refused(input, "FORK_TAMPERED", /does not check out, so AMC copied nothing/);
  expect(start).not.toHaveBeenCalled();
}, LOADED_MS);

test("a chat that holds more than words says so instead of leaving a part out", async () => {
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("Read the list.");
  session.startStep();
  session.recordToolCall({ toolCallId: "call-1", toolName: "fs.read", dispatch: "native", parentToken: null, args: JSON.stringify({ path: "list.txt" }) });
  await refused({}, "FORK_UNSUPPORTED_FORMAT", /^This part of the chat used tools/);
  expect(await fork({ upTo: 1 })).toMatchObject({ state: "idle", error: null });
}, LOADED_MS);

test("a new chat whose program does not start leaves the old one as it was and says why", async () => {
  const replace = { replaces: true as const, clientRequestId: randomUUID() };
  start.mockRejectedValueOnce(new Error("spawn failed at /private/place"));
  const failed = await fork(replace);
  expect(failed).toMatchObject({ state: "failed", error: "AMC could not go on from the old chat. AMC could not start the program behind it. Try again, or start a new chat." });
  expect(stopped.map(entry => entry.descriptor.taskId)).toEqual([failed.taskId]);
  // The same request again finds the failed chat. It starts no second program.
  expect((await fork(replace)).taskId).toBe(failed.taskId);
  expect(start).toHaveBeenCalledOnce();
  await expect(fork({ ...replace, upTo: 1 })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });

  start.mockRejectedValueOnce(new AMCNativeRefusedError(-32003, "refused", { reason: "UNSUPPORTED_FORMAT" }));
  await expect(fork({ replaces: true })).rejects.toMatchObject({ code: "NATIVE_FORK_UNSUPPORTED_FORMAT",
    message: "The old chat holds a text that AMC now hides as a secret, so its words cannot be copied. Start a new chat." });
  start.mockRejectedValueOnce(new AMCNativeRefusedError(-32003, "refused", { reason: "SEALED" }));
  await expect(fork({ words: undefined })).rejects.toMatchObject({ code: "NATIVE_FORK_SEALED", message: expect.stringContaining("closed in the meantime") });
  start.mockImplementationOnce(async (_actor, entry) => { entry.startupCancelled = true; entry.state = "released"; });
  expect(await fork({ replaces: true })).toMatchObject({ state: "released", error: null });
  expect(end).not.toHaveBeenCalled();
  expect(old.descriptor.continuedBy).toBeUndefined();
}, LOADED_MS);

test("the old chat gives way to exactly one new chat, and stays when it changed in the meantime", async () => {
  start.mockImplementationOnce(async (_actor, entry) => {
    entry.descriptor = { ...entry.descriptor, sessionId: "late" };
    entry.state = "idle";
    old.descriptor = { ...old.descriptor, revision: 2 };
  });
  expect((await fork({ replaces: true })).error).toBe("The old chat changed in the meantime, so it stays in the list.");
  expect(end).not.toHaveBeenCalled();

  old.descriptor = { ...old.descriptor, revision: 1 };
  end.mockRejectedValueOnce(new NativeTaskServiceError("TASK_CONTINUED", 409, "This chat goes on in a new chat."));
  expect((await fork({ replaces: true })).error).toBe("This chat goes on in a new chat.");

  const request = { replaces: true as const, clientRequestId: randomUUID() }, next = await fork(request);
  expect(next).toMatchObject({ state: "idle", error: null });
  expect(old.descriptor.continuedBy).toBe(next.taskId);
  expect(await fork(request)).toEqual(next);
  await refused({ replaces: true }, "TASK_CONTINUED", /goes on in a new chat/);
}, LOADED_MS);

test("a copy takes a requested tool only while that question is the last turn", async () => {
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "c".repeat(64), toolNames: ["fs_read"] };
  answer("Check the folder?", true);
  answer("Done without commands.");
  const copy = { words: undefined, whole: true, newTools: true, asked: true } as const;
  await refused(copy, "NOTHING_ASKED", /did not ask/);
  expect(start).not.toHaveBeenCalled();
  answer("Check the folder now?", true);
  const next = await fork(copy);
  expect(store.read(next.taskId)?.toolNames).toContain("bash");
}, LOADED_MS);

test("a terminal chat must be idle, complete and use an available AI before a copy starts", async () => {
  const { fromTerminal } = copyService(old), admit = vi.fn(), count = chats();
  const attempt = (state: "busy" | "stopped" | "closed") => fromTerminal(actor, session.sessionId, randomUUID(), { chat: () => ({ state, ai: null }), admit });
  await expect(attempt("busy")).rejects.toMatchObject({ code: "NATIVE_CHAT_IN_TERMINAL" });
  await expect(attempt("stopped")).rejects.toMatchObject({ code: "NATIVE_CHAT_CUT_OFF" });
  await expect(attempt("closed")).rejects.toMatchObject({ code: "NATIVE_AI_NOT_HERE" });
  expect(admit).not.toHaveBeenCalled();
  expect(chats()).toBe(count);
}, LOADED_MS);

test("retrying a terminal copy reuses the new chat and rejects a different source", async () => {
  const { fromTerminal } = copyService(old), requestId = randomUUID();
  const chat = vi.fn(() => ({ state: "open" as const, ai: { provider: "stub", model: null } })), admit = vi.fn();
  const take = (source: string) => fromTerminal(actor, source, requestId, { chat, admit });
  const copy = await take(session.sessionId);
  expect(copy.provider).toBe("stub");
  expect((await take(session.sessionId)).taskId).toBe(copy.taskId);
  await expect(take("different")).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT" });
  expect(chat).toHaveBeenCalledOnce();
  expect(admit).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
}, LOADED_MS);

test("a successful answer never authorizes another AI to take over by itself", async () => {
  await refused({ takeOver: true, upTo: 0 }, "FORK_TAKE_OVER", /may not take over without a question/);
  expect(start).not.toHaveBeenCalled();
}, LOADED_MS);

test("a copy only carries automatic marks for the questions it keeps", async () => {
  old.descriptor = { ...old.descriptor, wentByItself: [1] };
  const copy = await fork({ upTo: 1 });
  expect(store.read(copy.taskId)?.wentByItself).toEqual([1]);
  const empty = await fork({ upTo: 0 });
  expect(store.read(empty.taskId)).not.toBeNull();
  expect(store.read(empty.taskId)?.wentByItself).toBeUndefined();
}, LOADED_MS);

test("a signed chat can only continue under its own number and within the record size limit", () => {
  const { taskId } = old.descriptor, other = "e".repeat(64);
  const original = join(store.directory, taskId + ".json");
  copyFileSync(original, join(store.directory, other + ".json"));
  expect(() => store.read(other)).toThrow(/did not verify/);
  expect(store.read(taskId)).toEqual(old.descriptor);
  appendFileSync(original, " ".repeat(32 * 1024));
  expect(() => store.read(taskId)).toThrow(/did not verify/);
}, LOADED_MS);

test("a link to the signed chat store cannot stand in for the folder itself", () => {
  const moved = join(workspace, "moved-chats");
  renameSync(store.directory, moved);
  symlinkSync(moved, store.directory, "junction");
  expect(() => store.read(old.descriptor.taskId)).toThrow(/directory is not usable/);
  expect(() => store.list()).toThrow(/directory is not usable/);
}, LOADED_MS);

test("a copy made after planning returns to asking before each step and keeps the folder tools", async () => {
  const plan: NativeTaskDescriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "a".repeat(64),
    toolNames: ["fs_read"], way: "plan", wayBefore: "ask-all" };
  store.lock(() => store.write(plan));
  const copy = await fork({}, entryOf(store.read(plan.taskId)!));
  const saved = store.read(copy.taskId);
  expect(saved).toMatchObject({ way: "ask-all", tools: "workspace", toolsDigest: plan.toolsDigest, toolNames: ["fs_read"] });
  expect(saved).not.toHaveProperty("wayBefore");
  expect(store.read(plan.taskId)).toEqual(plan);
}, LOADED_MS);

test.each([false, true])("a whole copy with new tools %s waits for a live writer and keeps a question after its exit", async newTools => {
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "c".repeat(64), toolNames: ["fs_read", "bash"] };
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("How much water?");
  const input: Partial<ForkInput> = { words: undefined, whole: true, ...(newTools ? { newTools: true, replaces: true } : {}) } as const;
  await refused(input, "TURN_BUSY", /not finished yet/);
  expect(start).not.toHaveBeenCalled();
  session.simulateCrash();
  const gone = vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  try {
    const copy = await fork(input);
    expect(start.mock.calls[0]![2]).toMatchObject({ forkFrom: session.sessionId, words: {} });
    expect(copy.state).toBe("idle");
    if (newTools) {
      const saved = store.read(copy.taskId)!;
      expect(saved.toolNames).toContain("bash");
      expect(saved.toolsDigest).toBe("d".repeat(64));
      expect(saved.forkedFrom?.toolsDigest).toBe("c".repeat(64));
      expect(end).toHaveBeenCalledOnce();
    }
  } finally { gone.mockRestore(); }
}, LOADED_MS);

test.each(["page", "terminal"])("a whole copy from the %s keeps the words when a picture has no answer", async source => {
  const image = imageInput();
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("This plant?");
  session.recordUserAttachment({ kind: "image", mimeType: image.mediaType, filename: image.filename, content: image.bytes });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  const next = source === "page" ? await fork({ words: undefined, whole: true })
    : await copyService(old).fromTerminal(actor, session.sessionId, randomUUID(), {
      chat: () => ({ state: "open", ai: { provider: "stub", model: null } }), admit: vi.fn()
    });
  expect(next.state).toBe("idle");
  expect(start.mock.calls[0]![2]).toMatchObject({ forkFrom: session.sessionId, words: { stepsStay: true } });
  if (source === "page") expect(store.read(next.taskId)?.forkedFrom).toMatchObject({ sessionId: session.sessionId, stepsStay: true });
}, LOADED_MS);

test("a copy with every step keeps no mark for steps left behind", async () => {
  const next = await fork({ words: undefined, whole: true });
  expect(start.mock.calls[0]![2]).toMatchObject({ forkFrom: session.sessionId, whole: true });
  expect(store.read(next.taskId)?.forkedFrom?.stepsStay).toBeUndefined();
}, LOADED_MS);

import { authenticatedHistory, ChatTooLongError } from "../../src/studio/nativeTaskProjection.js";
import { readChatMemory } from "../../src/studio/nativeTaskMemory.js";

test.each([33, 65])("a signed chat of %i MiB keeps its record when the person asks for a copy", async size => {
  const padding = "x".repeat(256 * 1024);
  session.startTurn({ trigger: "user" });
  session.recordUserMessage("And tomorrow?");
  session.startStep();
  for (let i = 0; i < size * 4; i++) session.recordProjectedEvidence({
    eventType: "audit", payload: "note", meta: { auditType: "TEST_NOTE", padding, i }
  });
  session.endStep({ stopReason: "end_turn", usage: null });
  session.endTurn({ reason: "complete" });
  session.sealTurn();
  expect(() => authenticatedHistory(workspace, session.sessionId, "default")).toThrow(ChatTooLongError);
  const input = { words: undefined, whole: true, replaces: true } as const;
  if (size === 65) {
    await refused(input, "CHAT_TOO_LONG", /too long for AMC to open/);
    expect(start).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    return;
  }
  expect(() => readChatMemory(workspace, session.sessionId, "default", null)).toThrow(/could not check this chat/);
  expect(await fork(input)).toMatchObject({ state: "idle" });
  expect(start.mock.calls[0]![2]).toMatchObject({ forkFrom: session.sessionId });
  expect(end).toHaveBeenCalledOnce();
}, LOADED_MS);

import * as folders from "../../src/toolhub/openFolders.js";

test.each(["closed", "another agent"])("a copy waits for its own folder grant (%s)", async condition => {
  const path = join(workspace, "..", "notes");
  answer("Where are the notes?", path);
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "c".repeat(64), toolNames: ["fs_read"] };
  const open = vi.spyOn(folders, "openFoldersNow").mockImplementation((_, agent) => condition === "another agent" && agent === "editor" ? [path] : []);
  try {
    await refused({ words: undefined, whole: true, newTools: true, asked: true, replaces: true }, "STILL_CLOSED", /other folder is still closed/);
    expect(open).toHaveBeenCalledWith(workspace, "default");
    expect(start).not.toHaveBeenCalled();
  } finally { open.mockRestore(); }
}, LOADED_MS);

test.each([true, false])("a copy under today's rules carries the full tool choice when all were selected (%s)", async all => {
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "c".repeat(64), toolNames: ["fs_read"] };
  const copy = await fork({ words: undefined, whole: true, newTools: true }, old, all);
  expect(store.read(copy.taskId)?.toolNames).toEqual(all ? ["bash", "folder_read", "fs_read"] : ["fs_read"]);
}, LOADED_MS);

test("a chat with none of its chosen tools left asks for a new chat", async () => {
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "c".repeat(64), toolNames: ["web_search"] };
  await refused({ words: undefined, whole: true, newTools: true }, "TOOLS_GONE", /none of the tools/);
}, LOADED_MS);

test.each([
  { again: false, before: undefined, named: 1 },
  { again: true, before: undefined, named: undefined },
  { again: true, before: 1, named: 1 }
])("the question naming a copy follows the edit or retry $again after $before", async ({ again, before, named }) => {
  answer("Twice a week.");
  if (before) old.descriptor = { ...old.descriptor, forkedFrom: { taskId: "a".repeat(64), sessionId: randomUUID(), named: before } };
  const copy = await fork({ upTo: 1, ...(again && { again: true }) });
  expect(store.read(copy.taskId)?.forkedFrom?.named).toBe(named);
}, LOADED_MS);

test.each([true, false])("a plan copy asks by action only in an ordinary workspace (%s)", async ordinary => {
  const { mkdirSync } = await import("node:fs");
  if (!ordinary) mkdirSync(join(workspace, "amc-control-plans", "regulated-starter"), { recursive: true });
  old.descriptor = { ...old.descriptor, tools: "workspace", toolsDigest: "d".repeat(64), toolNames: ["fs_read"], approvalMode: "refuse" };
  const next = await fork({ words: undefined, whole: true });
  expect(store.read(next.taskId)?.approvalMode).toBe(ordinary ? "default" : undefined);
}, LOADED_MS);

test("listing every agent keeps the person's chats and distinguishes a private chat that ended", async () => {
  const { visible, notSeen } = await import("../../src/studio/nativeTaskDescriptors.js");
  const mine = { ...actor, everyAgent: true as const }, other = { ...mine, principalId: "session:LOCAL_USER:other" };
  const chat = { ...old.descriptor, agentId: "research" };
  expect(visible(actor, chat)).toBe(false);
  expect(visible(mine, chat)).toBe(true);
  expect(visible(other, chat)).toBe(false);
  const ended = { ...chat, wordsDeletedAt: Date.now(), settings: { "chat.private": true } };
  expect(visible(mine, ended)).toBe(false);
  expect(notSeen(mine, ended).message).toContain("private");
  expect(notSeen(other, ended).message).toBe(notSeen(other, chat).message);
});
