import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { handleNativeTasksRoute } from "../src/api/nativeTasksRouter.js";
import { runRetention } from "../src/ops/retention/retentionEngine.js";
import { SessionService } from "../src/session/sessionService.js";
import { NativeTaskDescriptors, nativeTaskId, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { firstWordsOf } from "../src/studio/nativeTaskNames.js";
import * as projection from "../src/studio/nativeTaskProjection.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskView } from "../src/studio/nativeTaskTypes.js";
import { sha256Hex } from "../src/utils/hash.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";

/** Real signed records and descriptors. No chat has a process here: a list and a name need none. */
const actor: NativeTaskActor = { principalId: "studio-test:owner", agentId: "default", demo: false };
const identity = { agentId: "default", harnessVersion: "names", compositionDigest: sha256Hex("composition"), policyDigest: sha256Hex("policy") };
const DAY = 24 * 60 * 60 * 1000;
let root: string, home: string;
const services: NativeTaskService[] = [];

function workspace(backend: "sqlite" | "jsonl" = "sqlite", at = Date.now()): void {
  vi.stubEnv("AMC_SESSION_STORE", backend);
  root = mkdtempSync(join(tmpdir(), "amc-chat-names-")); home = join(root, "operator-home"); mkdirSync(home, { mode: 0o700 });
  const clock = vi.spyOn(Date, "now").mockReturnValue(at);
  try { initWorkspace({ workspacePath: root, trustBoundaryMode: "isolated" }); } finally { clock.mockRestore(); }
}
function studio(): NativeTaskService {
  const service = createNativeTaskService({ workspace: root, credentialsHome: home, credentialsFile: join(home, "credentials.yaml"),
    environment: { HOME: home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: "names-fixture" } });
  services.push(service); return service;
}
/** A finished chat with these messages of its person, as Studio leaves it behind. */
function chat(messages: readonly string[], options: { readonly at?: number; readonly closed?: boolean; readonly principalId?: string } = {}): string {
  const clock = options.at === undefined ? undefined : vi.spyOn(Date, "now").mockReturnValue(options.at);
  try {
    const session = new SessionService(root), principalId = options.principalId ?? actor.principalId; session.open(identity);
    for (const message of messages) {
      session.startTurn({ trigger: "user" }); session.recordUserMessage(message); session.startStep();
      session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "An answer.", stopReason: "end_turn" });
      session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn();
    }
    if (options.closed) session.close({ reason: "finished" }); else session.releaseWithoutClosing();
    const descriptors = new NativeTaskDescriptors(root), clientRequestId = randomUUID(), taskId = nativeTaskId(principalId, clientRequestId), now = Date.now();
    descriptors.lock(() => descriptors.write({ kind: "amc/studio-native-task/v1", taskId, principalId, agentId: "default", demo: false,
      sessionId: session.sessionId, provider: "stub", model: null, tools: "none", toolsDigest: null, maxSteps: 2, maxTokens: 64, createdAt: now, updatedAt: now,
      revision: 1, pendingTurn: false, closed: options.closed === true, submissions: [{ clientRequestId, bodyHash: sha256Hex("body"), revision: 1 }] }));
    return taskId;
  } finally { clock?.mockRestore(); }
}
const file = (taskId: string): string => readFileSync(join(root, ".amc", "studio-native-tasks", `${taskId}.json`), "utf8");
const kept = (taskId: string): NativeTaskDescriptor => new NativeTaskDescriptors(root).read(taskId)!;
const listed = (service: NativeTaskService, taskId: string): NativeTaskView => service.list(actor, true).find(task => task.taskId === taskId)!;
/** The title in the list and in the chat itself, which have to agree. */
function titleOf(service: NativeTaskService, taskId: string): string {
  const { title } = listed(service, taskId);
  expect(service.poll(actor, taskId).task.title).toBe(title);
  return title;
}

beforeEach(() => { vi.stubEnv("AMC_VAULT_PASSPHRASE", "names-fixture"); vi.stubEnv("AMC_NO_SIGN", undefined); });
afterEach(async () => {
  for (const service of services.splice(0)) await service.close();
  vi.restoreAllMocks();
  if (root) { lockVault(root); rmSync(root, { recursive: true, force: true }); }
  vi.unstubAllEnvs();
});

describe("the name of a chat", () => {
  test.each([
    ["How do I water tomatoes?", "How do I water tomatoes?"],
    ["  How do I\n\n water\ttomatoes when it is very hot outside and nobody is at home?", "How do I water tomatoes when it is very hot outside and"],
    ["x".repeat(59) + " yes", "x".repeat(59)],
    ["x".repeat(200), "x".repeat(60)],
    ["\u{1F345}".repeat(80), "\u{1F345}".repeat(60)],
    ["夏の暑い日に庭のトマトへ水をやるのは朝と夕方のどちらが良いですか".repeat(3), expect.stringMatching(/^夏の暑い日に.{40,54}$/u)],
    [" \u0000\n ", ""]
  ])("begins with the words %j", (message, title) => { expect(firstWordsOf(message)).toEqual(title); });

  test.each(["sqlite", "jsonl"] as const)("is the first words of the first message until its person gives another one (%s)", backend => {
    workspace(backend);
    const id = chat(["How do I water tomatoes when it is very hot outside and nobody is at home?", "And in winter?"]), service = studio(), before = kept(id);
    const automatic = "How do I water tomatoes when it is very hot outside and";
    expect(titleOf(service, id)).toBe(automatic);
    expect(service.title(actor, id, { title: "  Watering the garden " })).toMatchObject({ title: "Watering the garden", named: true, revision: 1, updatedAt: before.updatedAt });
    expect(titleOf(service, id)).toBe("Watering the garden");
    expect(titleOf(studio(), id)).toBe("Watering the garden"); // AMC was started again
    const { name, ...rest } = kept(id);
    expect(rest).toEqual(before);
    expect(file(id)).not.toContain("garden");
    expect(Buffer.from(name!, "base64").toString("utf8")).not.toContain("garden");
    const back = service.title(actor, id, { title: "" });
    expect(back.title).toBe(automatic);
    expect(back).not.toHaveProperty("named");
    expect(kept(id)).toEqual(before);
  });

  test("hides a secret, as a message does", () => {
    workspace();
    const secret = "sk-" + "a1B2c3D4".repeat(5), id = chat([`My key is ${secret} and it does not work`]), service = studio();
    expect(titleOf(service, id)).toMatch(/^My key is /);
    expect(titleOf(service, id)).not.toContain(secret.slice(0, 12));
    expect(service.title(actor, id, { title: `Key ${secret}` }).title).not.toContain(secret.slice(0, 12));
  });

  test("can be given by the chat's own person only, on one line of at most 80 characters, also to a closed chat", () => {
    workspace();
    const id = chat(["Hello"], { closed: true }), service = studio();
    for (const title of ["x".repeat(81), " ", "\u200b", "a\u200bb", "\u200d", "\u0301", "a\u202eb", "👩‍👩‍👦".repeat(81), "two\nlines", "a\u0000b"])
      expect(() => service.title(actor, id, { title })).toThrow(expect.objectContaining({ statusCode: 400,
        message: "A name has 1 to 80 characters on one line. An empty name brings back the first words of the chat." }));
    expect(() => service.title({ ...actor, principalId: "studio-test:other" }, id, { title: "Mine" })).toThrow(expect.objectContaining({ statusCode: 404 }));
    expect(kept(id).name).toBeUndefined();
    for (const title of ["x", "می\u200cخواهم", "क्\u200dष", "👨‍👩‍👧‍👦".repeat(80), "\u{1F345}".repeat(40), "x".repeat(80)])
      expect(service.title(actor, id, { title })).toMatchObject({ title, state: "closed" });
  });

  test("goes when the words of the chat are removed, and cannot be given again", () => {
    workspace("sqlite", Date.now() - 60 * DAY);
    const id = chat(["How do I water tomatoes?", "And in winter?"], { at: Date.now() - 40 * DAY, closed: true }), other = chat(["Hello"]), service = studio();
    service.title(actor, id, { title: "Watering the garden" }); service.title(actor, other, { title: "Greeting" });
    runRetention({ workspace: root, dryRun: false });
    expect(service.poll(actor, id).task.title).toBe("The words of this chat were removed");
    expect(titleOf(service, id)).toBe("The words of this chat were removed");
    expect(kept(id).name).toBeUndefined();
    expect(() => service.title(actor, id, { title: "Again" })).toThrow(expect.objectContaining({ statusCode: 409,
      message: "The words of this chat were removed, so AMC keeps no name for it either." }));
    expect(titleOf(service, other)).toBe("Greeting");
  });

  test("stays when a message says the same as AMC does about removed words", () => {
    workspace(); const taskId = chat(["The words of this chat were removed"]), service = studio();
    service.title(actor, taskId, { title: "Notices" });
    expect(titleOf(service, taskId)).toBe("Notices");
  });

  test("does not stop the list when the vault is locked, and is not saved without its lock", () => {
    workspace();
    const id = chat(["How do I water tomatoes?"]);
    studio().title(actor, id, { title: "Watering the garden" });
    const before = kept(id);
    lockVault(root); vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
    const service = studio();
    expect(listed(service, id).title).toBe("AMC cannot read the words of this chat");
    expect(listed(service, id)).not.toHaveProperty("named");
    expect(() => service.title(actor, id, { title: "Other" })).toThrow(expect.objectContaining({ statusCode: 409,
      message: "AMC could not lock this name away like your messages, so it did not save it. Unlock the vault, then try again." }));
    expect(kept(id)).toEqual(before);
  });
});

describe("the list of chats", () => {
  test("answers for 100 chats in under 300 ms, and reads the record of none of them", async () => {
    workspace();
    for (let i = 0; i < 100; i++) chat(Array.from({ length: i < 3 ? 40 : 1 }, (_, n) => `Question ${n} of chat ${i}`));
    const read = vi.spyOn(projection, "readNativeTaskProjection"), service = studio();
    const server = createServer((req, res) => void handleNativeTasksRoute(new URL(req.url!, "http://names.invalid").pathname, req.method!, req, res, { workspace: root,
      nativeTasks: { principalId: actor.principalId, demo: false, service, nativeCsrfToken: null, admissionActor: {} as never, executionAllowed: () => true } }));
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    try {
      const { port } = server.address() as { port: number }, took: number[] = [];
      for (let i = 0; i < 6; i++) {
        const begin = performance.now(), answer = await fetch(`http://127.0.0.1:${port}/api/v1/native-tasks?agentId=default`);
        const { tasks } = (await answer.json() as { data: { tasks: NativeTaskView[] } }).data;
        took.push(performance.now() - begin);
        expect(tasks).toHaveLength(100);
        expect(new Set(tasks.map(task => task.title)).size).toBe(100);
        expect(tasks[0]).toMatchObject({ title: "Question 0 of chat 99", state: "released", canResume: false, approvals: [],
          history: { status: "not-read", message: "The list does not check the record of a chat. Open the chat to check it." } });
      }
      expect(read).not.toHaveBeenCalled();
      expect(Math.min(...took), `The list took ${took.map(Math.round).join(", ")} ms`).toBeLessThan(300);
      expect(service.poll(actor, service.list(actor)[0]!.taskId).task).toMatchObject({ title: "Question 0 of chat 99", canResume: true, history: { status: "authenticated" } });
    } finally { server.closeAllConnections(); server.close(); }
  }, 300_000);
});

test.each(["edit", "another AI", "retry", "removed"])("the list and open copy use the same automatic name after %s", reason => {
  workspace("sqlite", Date.now() - 60 * DAY);
  const parent = kept(chat(["Grow tomatoes", "Grow beans"], { at: Date.now() - 41 * DAY, closed: true }));
  const edited = reason === "edit" || reason === "removed";
  const id = chat(["Grow tomatoes", edited ? "Grow peas" : "Grow beans"], { at: Date.now() - 40 * DAY, closed: true });
  const descriptors = new NativeTaskDescriptors(root), original = kept(id);
  descriptors.lock(() => {
    if (reason === "another AI") descriptors.write({ ...parent, continuedBy: id });
    descriptors.write({ ...original, ...(reason === "another AI" && { provider: "lmstudio" as const, model: "local" }),
      forkedFrom: { taskId: parent.taskId, sessionId: parent.sessionId!, ...(edited && { named: 1 }) } });
  });
  if (reason === "removed") runRetention({ workspace: root, dryRun: false });
  const service = studio();
  expect(titleOf(service, id)).toBe(reason === "removed" ? "The words of this chat were removed" : reason === "edit" ? "Grow peas" : "Grow tomatoes");
  expect(service.list(actor).some(task => task.taskId === parent.taskId)).toBe(reason !== "another AI");
});

test("everyAgent lists only this person's chats and identifies a trial", () => {
  workspace();
  const local = chat(["Local"]), away = chat(["Other agent"]), trial = chat(["A test"]);
  chat(["Someone else"], { principalId: "studio-test:other" });
  const store = new NativeTaskDescriptors(root), digest = "a".repeat(64);
  store.lock(() => {
    store.write({ ...kept(away), agentId: "desk" });
    store.write({ ...kept(trial), agentId: "desk", maxSteps: 1, maxTokens: 1024, trial: {
      projectId: "a4p_" + "a".repeat(32), headSeq: 1, headDigest: digest, answersDigest: digest,
      packDigest: null, connection: "configured", contextDigest: digest, reviewDigest: digest
    } });
  });
  const service = studio();
  expect(service.list(actor).map(task => task.taskId)).toEqual([local]);
  const all = service.list({ ...actor, everyAgent: true });
  expect(all.map(task => task.taskId).sort()).toEqual([local, away, trial].sort());
  expect(all.find(task => task.taskId === trial)?.trial).toBeTruthy();
});

test.each(["deleted", "private", "other agent", "other person"])("opening an unavailable chat gives the right explanation (%s)", reason => {
  workspace();
  const id = chat(["Garden"], { closed: true }), saved = kept(id), store = new NativeTaskDescriptors(root);
  if (reason !== "other agent") store.lock(() => store.write({ ...saved, wordsDeletedAt: Date.now(),
    ...(reason === "private" ? { settings: { "chat.private": true } } : {}) }));
  const service = studio();
  const viewer = reason === "other person" ? { ...actor, principalId: "studio-test:other" }
    : reason === "other agent" ? { ...actor, agentId: "desk" } : actor;
  const sentences = {
    deleted: "You deleted the words of this chat. You can begin a new one here.",
    private: "This chat was private and has ended. Its words are gone. You can begin a new one here.",
    "other agent": "This chat is yours, with another of your agents.",
    "other person": "Nothing here for your account. Chats belong to the person who began them, and deleted ones are gone."
  };
  expect(() => service.poll(viewer, id)).toThrow(sentences[reason as keyof typeof sentences]);
});
