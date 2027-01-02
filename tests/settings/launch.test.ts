/** A chat in the browser starts with its person's settings, keeps them in its signed record, and its program gets them. */
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());

/** A chat as long as the test says, without writing it: the record that AMC reads gets one more row. */
const long = vi.hoisted(() => ({ bytes: 0 }));
vi.mock("../../src/session/sessionEventHistory.js", async original => {
  const real = await original<typeof import("../../src/session/sessionEventHistory.js")>();
  return { ...real, loadSessionEventHistory: (params: Parameters<typeof real.loadSessionEventHistory>[0]) => {
    const history = real.loadSessionEventHistory(params);
    return long.bytes === 0 ? history : { ...history, historySha256: createHash("sha256").update(history.historySha256 + ":" + long.bytes).digest("hex"), events: [...history.events, { ...history.events.at(-1)!, meta_json: "x".repeat(long.bytes) }] };
  } };
});

import { NATIVE_TRIAL_REVIEW_ENV } from "../../src/acp/acpRuntimeContracts.js";
import * as profile from "../../src/leases/regulatedProfile.js";
import { initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { initUsersConfig } from "../../src/auth/authApi.js";
import { AMCNativeClient, type AMCNativeClientOptions } from "../../src/sdk/nativeAgentClient.js";
import { SessionService } from "../../src/session/sessionService.js";
import { changeSettings } from "../../src/settings/settingsStore.js";
import { startingToolsConfig } from "../../src/setup/startingRules.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../../src/studio/nativeTaskDescriptors.js";
import { createNativeTaskService } from "../../src/studio/nativeTaskService.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskStart } from "../../src/studio/nativeTaskTypes.js";
import { trialContext, trialReview } from "../../src/studio/nativeTrial.js";
import { initToolsConfig } from "../../src/toolhub/toolhubValidators.js";
import { lockVault } from "../../src/vault/vault.js";
import { initWorkspace } from "../../src/workspace.js";
import { installLayer } from "../helpers/managedLayer.js";
import { at, ownHome, PERSON } from "./home.js";

ownHome();
const me: NativeTaskActor = { principalId: `session:LOCAL_USER:${PERSON}`, agentId: "default", demo: false, pageChat: true };
const CLAUDE = { provider: "anthropic", model: "claude-opus-5" } as const, DEEPSEEK = { provider: "deepseek", model: "deepseek-chat" } as const;
const OLLAMA = { provider: "ollama", model: "a-model" } as const, OTHER_OLLAMA = { provider: "ollama", model: "another-model" } as const;
let service: NativeTaskService;
const sessions = new Map<string, SessionService>();

function open(environment: NodeJS.ProcessEnv = {}, rules: Partial<Parameters<typeof initWorkspace>[0]> = {}): void {
  initWorkspace({ workspacePath: at.project, agentId: "default", trustBoundaryMode: "isolated", ...rules });
  service = createNativeTaskService({ workspace: at.project, credentialsHome: at.home, credentialsFile: join(at.home, "credentials.yaml"),
    environment: { HOME: at.home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE, AMC_TRUST_WORKSPACE: "1",
      ANTHROPIC_API_KEY: "a-key-of-this-test", DEEPSEEK_API_KEY: "a-key-of-this-test", ...environment } });
}
// The real service with real signed records. Only the program of the chat is a stand-in: it answers "OK" at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.spyOn(AMCNativeClient, "start").mockImplementation(async () => {
    const session = (id?: string) => {
      const writer = id === undefined ? new SessionService(at.project) : sessions.get(id)!;
      if (id === undefined) {
        writer.open({ agentId: "default", harnessVersion: "test", compositionDigest: "chat", policyDigest: "chat" });
        sessions.set(writer.sessionId, writer);
      }
      return { sessionId: writer.sessionId, release: async () => {}, prompt(text: string) {
        writer.startTurn({ trigger: "user" }); writer.startStep(); writer.recordUserMessage(text);
        writer.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "OK", stopReason: "end_turn" });
        writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
        return { result: Promise.resolve(), cancel() {} };
      } };
    };
    return { capabilities: {}, newSession: async () => session(), resumeSession: async (id: string) => session(id), forkSession: async () => session(), close: async () => {} } as unknown as AMCNativeClient;
  });
});
afterEach(async () => {
  await service.close();
  vi.useRealTimers();
  for (const writer of sessions.values()) writer.disposeWithoutClosing();
  sessions.clear();
  lockVault(at.project);
});

const request = (more: Partial<NativeTaskStart>): NativeTaskStart => ({ clientRequestId: randomUUID(), agentId: "default", provider: "stub", tools: "none", prompt: "Hello", ...more });
const record = (id: string): NativeTaskDescriptor => new NativeTaskDescriptors(at.project).read(id)!;
/** What the program of the last chat was told about thinking. */
const program = (): Pick<AMCNativeClientOptions, "thinking" | "reasoningEffort" | "thinkingBudget"> =>
  Object.fromEntries(Object.entries(vi.mocked(AMCNativeClient.start).mock.lastCall![0]).filter(([name]) => ["thinking", "reasoningEffort", "thinkingBudget"].includes(name)));
interface Chat { readonly id: string; readonly settings: NativeTaskDescriptor["settings"]; readonly program: ReturnType<typeof program> }
async function ready(id: string): Promise<Chat> {
  await vi.waitFor(() => expect(service.poll(me, id).task).toMatchObject({ state: "idle", error: null }), { timeout: 10_000 });
  // The page reads the settings where the record has them, and a chat with AMC's defaults has none.
  const { settings } = record(id);
  expect(service.poll(me, id).task.settings).toEqual(settings);
  return { id, settings, program: program() };
}
const start = async (input: Partial<NativeTaskStart>): Promise<Chat> => ready((await service.start(me, request(input))).taskId);
const goOn = async ({ id }: Chat, more: Partial<Parameters<NativeTaskService["fork"]>[2]> = {}): Promise<Chat> =>
  ready((await service.fork(me, id, { clientRequestId: randomUUID(), expectedRevision: record(id).revision, words: true, ...more })).taskId);
const chats = (): number => new NativeTaskDescriptors(at.project).list(true).length;

describe("a new chat of the page", () => {
  beforeEach(() => { open(); });

  test("starts with what the person usually wants", async () => {
    expect(await start(CLAUDE)).toMatchObject({ settings: undefined, program: {} });
    changeSettings(PERSON, { "chat.effort": "high", "look.theme": "dark" });
    expect(await start(CLAUDE)).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
    // Not every model has a level, so the usual one steps aside there.
    expect(await start(OLLAMA)).toMatchObject({ settings: undefined, program: {} });
    installLayer({ person: { settings: { "chat.effort": "low" } } });
    expect(await start(CLAUDE)).toMatchObject({ settings: { "chat.effort": "low" }, program: { reasoningEffort: "low" } });
  }, 60_000);

  test("hands the person's numbers for commands to its program", async () => {
    changeSettings(PERSON, { "chat.command-time": 5, "chat.command-output": "16" });
    expect((await start(CLAUDE)).settings).toEqual({ "chat.command-time": 5, "chat.command-output": "16" });
    expect(vi.mocked(AMCNativeClient.start).mock.lastCall![0]).toMatchObject({ commandMinutes: 5, commandOutputKb: 16 });
  }, 60_000);

  test("or with what the person chose for this chat", async () => {
    changeSettings(PERSON, { "chat.effort": "high" });
    expect(await start({ ...CLAUDE, settings: { "chat.effort": "max" } })).toMatchObject({ settings: { "chat.effort": "max" }, program: { reasoningEffort: "max" } });
    expect(await start({ ...CLAUDE, settings: { "chat.effort": "auto" } })).toMatchObject({ settings: { "chat.effort": "auto" }, program: {} });
    expect(await start({ ...OLLAMA, settings: { "chat.effort": "off" } })).toMatchObject({ settings: { "chat.effort": "off" }, program: { thinking: "disabled" } });
  }, 60_000);

  test("does not start with a choice that its AI cannot do, or that AMC does not know", async () => {
    const refused = (settings: NonNullable<NativeTaskStart["settings"]>) => service.start(me, request({ ...DEEPSEEK, settings })).then(() => { throw new Error("expected a refusal"); }, (error: unknown) => error);
    expect(await refused({ "chat.effort": "medium" })).toMatchObject({ code: "NATIVE_AI_LACKS_VALUE", statusCode: 409,
      message: 'This AI cannot use "Medium" for "How hard the AI thinks". This AI does not have every level.' });
    expect(await refused({ "chat.effort": "hardest" })).toMatchObject({ code: "NATIVE_VALUE_REFUSED", statusCode: 400 });
    expect(await refused({ "look.theme": "dark" })).toMatchObject({ code: "NATIVE_SETTING_UNKNOWN", statusCode: 404 });
    expect(await refused({ "Not a name": true })).toMatchObject({ code: "NATIVE_INPUT_INVALID", statusCode: 400 });
    expect([chats(), vi.mocked(AMCNativeClient.start).mock.calls.length]).toEqual([0, 0]);
  }, 60_000);

  test("sent twice stays one chat with its first settings, also when the person changed them in between", async () => {
    changeSettings(PERSON, { "chat.effort": "high" });
    const same = request(CLAUDE), { taskId } = await service.start(me, same);
    await ready(taskId);
    changeSettings(PERSON, { "chat.effort": "low" });
    expect(await service.start(me, same)).toMatchObject({ taskId, settings: { "chat.effort": "high" } });
    expect([chats(), vi.mocked(AMCNativeClient.start).mock.calls.length]).toEqual([1, 1]);
    await expect(service.start(me, { ...same, settings: { "chat.effort": "low" } })).rejects.toMatchObject({ code: "NATIVE_REQUEST_CONFLICT", statusCode: 409 });
  }, 60_000);

  test("keeps its settings when it wakes up", async () => {
    changeSettings(PERSON, { "chat.effort": "high" });
    const { id } = await start(CLAUDE);
    await service.release(me, id, 1);
    changeSettings(PERSON, { "chat.effort": "low" });
    await service.resume(me, id, 1);
    expect(await ready(id)).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
    expect(vi.mocked(AMCNativeClient.start)).toHaveBeenCalledTimes(2);
  }, 60_000);

  test("uses the person's effort with DeepSeek and no folder", async () => {
    expect(await start(DEEPSEEK)).toMatchObject({ settings: undefined, program: {} });
    changeSettings(PERSON, { "chat.effort": "max" });
    expect(await start(DEEPSEEK)).toMatchObject({ settings: { "chat.effort": "max" }, program: { reasoningEffort: "max" } });
    expect(await start({ ...DEEPSEEK, settings: { "chat.effort": "off" } })).toMatchObject({ settings: { "chat.effort": "off" }, program: { thinking: "disabled" } });
  }, 60_000);
});

/** A workspace with a folder that chats may use. */
async function withFolder(environment: NodeJS.ProcessEnv = {}): Promise<Pick<NativeTaskStart, "tools" | "toolsDigest">> {
  open(environment, { startingRules: true });
  initUsersConfig({ workspace: at.project, username: "owner", password: randomUUID() });
  initApprovalPolicy(at.project);
  initToolsConfig(at.project, startingToolsConfig());
  const { scope } = await service.configuration(me);
  expect(scope.ready, scope.message).toBe(true);
  expect(scope.tools.map(tool => tool.name)).not.toContain("delegate"); // nobody gets helpers from the list alone
  return { tools: "workspace", toolsDigest: scope.digest! };
}

test("a chat with a folder lets DeepSeek think as hard as the person usually wants", async () => {
  const folder = await withFolder();
  changeSettings(PERSON, { "chat.effort": "high" });
  expect(await start({ ...DEEPSEEK, ...folder })).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
}, 60_000);

describe("helpers", () => {
  const ON = { "chat.helpers": true };
  const refused = (input: Partial<NativeTaskStart>, actor = me) => service.start(actor, request({ ...CLAUDE, settings: ON, ...input })).then(() => { throw new Error("expected a refusal"); }, (error: unknown) => error);

  test("a chat with a folder keeps the choice in its record, and so does the one that goes on from it", async () => {
    const folder = await withFolder(), old = await start({ ...CLAUDE, ...folder, settings: { ...ON, "chat.helpers.at-once": 2, "chat.helpers.minutes": 59 } });
    expect(old.settings).toEqual({ ...ON, "chat.helpers.at-once": 2, "chat.helpers.minutes": 59 });
    const { taskId } = await service.fork(me, old.id, { clientRequestId: randomUUID(), expectedRevision: record(old.id).revision });
    expect((await ready(taskId)).settings).toEqual(old.settings);
    changeSettings(PERSON, ON);
    expect((await start({ ...CLAUDE, ...folder })).settings).toEqual(ON);
    // The usual choice steps aside where it cannot count, and nothing of it is in the record.
    expect((await start(CLAUDE)).settings).toBeUndefined();
  }, 90_000);

  test("asking for them where they cannot work is refused with the reason, and no chat starts", async () => {
    const folder = await withFolder({ AMC_DETACHED_TASKS: "1" });
    expect(await refused({})).toMatchObject({ code: "NATIVE_AI_LACKS_VALUE", statusCode: 409, message: "Helpers read the files of a folder. Start a chat with a folder first." });
    expect(await refused({ ...folder, toolNames: ["fs.read"] })).toMatchObject({ statusCode: 409, message: "This agent has a fixed list of tools. Helpers are not on it." });
    const cap = vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, verified: true, maxLeaseTtlMs: 30 * 60_000 });
    try {
      expect((await service.configuration(me)).limits.turnTimeoutMs).toBe(10 * 60_000);
      expect(await refused({ ...folder, settings: { ...ON, "chat.helpers.minutes": 10 } })).toMatchObject({ statusCode: 409, message: "One answer may take 10 minutes here, so a helper gets at most 9." });
    } finally { cap.mockRestore(); }
    expect(await refused({ ...folder, settings: { ...ON, "chat.helpers.minutes": 60 } })).toMatchObject({ code: "NATIVE_VALUE_REFUSED", statusCode: 400, message: 'AMC cannot use this value for "Minutes for each helper". It can be a number from 1 to 59.' });
    expect(service.chatAi!({ ...CLAUDE, tools: "workspace" })).toMatchObject({ noHelpers: null });
    expect(service.chatAi!({ ...CLAUDE, tools: "none" })).toEqual({ ...CLAUDE, tools: "none", workspace: at.project });
    vi.stubEnv("AMC_SESSION_STORE", "jsonl");
    expect(service.chatAi!({ ...CLAUDE, tools: "workspace" }).noHelpers).toBe("This workspace keeps one record at a time. Helpers need the usual store.");
    vi.stubEnv("AMC_SESSION_STORE", undefined);
    expect(chats()).toBe(0);
  }, 60_000);
});

describe("a chat that goes on from another one", () => {
  beforeEach(() => { open(); });

  test("works as that one did, not as the person wants new chats now", async () => {
    changeSettings(PERSON, { "chat.effort": "high" });
    const old = await start(CLAUDE), plain = await start({ ...CLAUDE, settings: { "chat.effort": "auto" } });
    changeSettings(PERSON, { "chat.effort": "low" });
    expect(await goOn(old)).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
    expect(await goOn(plain)).toMatchObject({ program: {} });
  }, 60_000);

  test("takes a new choice, and refuses one that its AI cannot do", async () => {
    const old = await start({ ...CLAUDE, settings: { "chat.effort": "high" } }), before = chats();
    const changed = await goOn(old, { settings: { "chat.effort": "low" } });
    expect(changed).toMatchObject({ settings: { "chat.effort": "low" }, program: { reasoningEffort: "low" } });
    expect(record(old.id).settings).toEqual({ "chat.effort": "high" });
    await expect(goOn(old, { ...DEEPSEEK, settings: { "chat.effort": "medium" } })).rejects.toMatchObject({ code: "NATIVE_AI_LACKS_VALUE", statusCode: 409 });
    expect(chats()).toBe(before + 1);
  }, 60_000);

  test("keeps a level that this very model has answered with, and not with another model", async () => {
    const old = await start({ ...OLLAMA, settings: { "chat.effort": "high" } });
    expect(await goOn(old)).toMatchObject({ settings: { "chat.effort": "high" }, program: old.program });
    expect(await goOn(old, OTHER_OLLAMA)).toMatchObject({ settings: undefined, program: {} });
    expect(await goOn(old, CLAUDE)).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
  }, 60_000);

  test("a copy keeps automatic effort across companies until the person asks for another level", async () => {
    const plain = await start(DEEPSEEK);
    expect(await goOn(plain)).toMatchObject({ settings: undefined, program: {} });
    expect(await goOn(plain, CLAUDE)).toMatchObject({ settings: undefined, program: {} });
    changeSettings(PERSON, { "chat.effort": "high" });
    expect(await goOn(plain, CLAUDE)).toMatchObject({ settings: undefined, program: {} });
    expect(await goOn(plain, { ...CLAUDE, settings: { "chat.effort": "high" } })).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
    changeSettings(PERSON, { "chat.effort": "low" });
    expect(await goOn(plain, CLAUDE)).toMatchObject({ settings: undefined, program: {} });
    changeSettings(PERSON, { "ai.effort": ["anthropic/claude-opus-5 high"] });
    expect(await goOn(plain, CLAUDE)).toMatchObject({ settings: { "chat.effort": "high" }, program: { reasoningEffort: "high" } });
  }, 60_000);
});

describe("the steps for one answer", () => {
  beforeEach(() => { open(); });
  /** What the signed record names, and what the program of the chat was told. */
  const steps = ({ id }: Pick<Chat, "id">) => [record(id).maxSteps, vi.mocked(AMCNativeClient.start).mock.lastCall![0].maxSteps];
  const { pageChat: _page, ...agent } = me;

  test("are 128 for a person, or the number that they chose, and 8 for a caller that nobody watches", async () => {
    expect((await service.configuration(me)).limits).toMatchObject({ maxSteps: 256, steps: 128 });
    expect(steps(await start(CLAUDE))).toEqual([128, 128]);
    changeSettings(PERSON, { "chat.steps": 20 });
    const usual = await start(CLAUDE);
    expect([usual.settings, steps(usual)]).toEqual([{ "chat.steps": 20 }, [20, 20]]);
    const chosen = await start({ ...CLAUDE, settings: { "chat.steps": 256 } });
    expect([chosen.settings, steps(chosen)]).toEqual([{ "chat.steps": 256 }, [256, 256]]);
    expect(steps(await start({ ...CLAUDE, maxSteps: 1 }))).toEqual([1, 1]);
    const { taskId } = await service.start(agent, request(CLAUDE));
    expect(record(taskId).maxSteps).toBe(8);
  }, 60_000);

  test("are a whole number from 1 to 256", async () => {
    for (const steps of [0, 257, 1.5, "many"]) await expect(service.start(me, request({ ...CLAUDE, settings: { "chat.steps": steps } })), String(steps))
      .rejects.toMatchObject({ code: "NATIVE_VALUE_REFUSED", statusCode: 400, message: 'AMC cannot use this value for "Steps for one answer". It can be a number from 1 to 256.' });
    for (const maxSteps of [0, 257, 1.5]) await expect(service.start(me, request({ ...CLAUDE, maxSteps })), String(maxSteps)).rejects.toMatchObject({ code: "NATIVE_INPUT_INVALID" });
    expect(chats()).toBe(0);
  }, 60_000);

  test("go along into a copy of the chat, unless the person chooses others there", async () => {
    const old = await start({ ...CLAUDE, maxSteps: 8 });
    expect(steps(await goOn(old))).toEqual([8, 8]);
    const more = await goOn(old, { settings: { "chat.steps": 128 } });
    expect([more.settings, steps(more)]).toEqual([{ "chat.steps": 128 }, [128, 128]]);
    expect(steps(await goOn(more))).toEqual([128, 128]);
  }, 60_000);
});

test("a chat that AMC cannot open any more says so, and its record stays", async () => {
  open();
  const { id } = await start(CLAUDE), words = "This chat has grown too long for AMC to open. Its record is whole. Go on in a new chat.";
  const look = () => { vi.setSystemTime(Date.now() + 60_000); return service.poll(me, id).task.history; }; // AMC reads the record again
  const MB = 1024 * 1024;
  await service.release(me, id, 1);
  try {
    long.bytes = 17 * MB; // this much opens; only the row that the test added is wrong
    expect(look().tooLong).toBeUndefined();
    long.bytes = 33 * MB;
    expect(look()).toMatchObject({ status: "unavailable", tooLong: true, message: words });
    const refusal = { code: "NATIVE_CHAT_TOO_LONG", statusCode: 409, message: words };
    await expect(service.resume(me, id, 1)).rejects.toMatchObject(refusal);
    // At 33 MiB a copy still checks the extra row, which the chat never signed.
    const copy = () => service.fork(me, id, { clientRequestId: randomUUID(), expectedRevision: 1 });
    await expect(copy()).rejects.toMatchObject({ code: "NATIVE_FORK_TAMPERED", statusCode: 409,
      message: "The record of this chat does not check out, so AMC copied nothing. In a terminal, amc session check shows what is wrong and what you can do." });
    long.bytes = 65 * MB;
    await expect(copy()).rejects.toMatchObject(refusal);
  } finally { long.bytes = 0; }
  expect(look()).toMatchObject({ status: "authenticated" });
}, 60_000);

describe("only a chat of the page gets them", () => {
  const usual = { "chat.effort": "high" };
  const { pageChat: _page, ...agent } = me;

  test("not the chat of an agent, and not a reviewed example", async () => {
    open();
    changeSettings(PERSON, usual);
    const settingsAt = async (actor: NativeTaskActor, input: NativeTaskStart, trial?: Parameters<NativeTaskService["start"]>[2]) => {
      const { taskId } = await service.start(actor, input, trial);
      await vi.waitFor(() => expect(service.poll(actor, taskId).task.state).toMatch(trial === undefined ? /^idle$/ : /^released$/), { timeout: 10_000 }); // an example ends after its answer
      return [record(taskId).settings, program()];
    };
    expect(await settingsAt(me, request(CLAUDE))).toEqual([usual, { reasoningEffort: "high" }]);
    expect(await settingsAt(agent, request(CLAUDE))).toEqual([undefined, {}]);
    expect(await settingsAt(agent, request(DEEPSEEK))).toEqual([undefined, {}]);
    const input = request({ ...CLAUDE, maxSteps: 1, maxTokens: 1024 }), { contextDigest } = trialContext(at.project, "default", "anthropic");
    const binding = trialReview(agent, input, { contextDigest, projectId: `a4p_${"a".repeat(32)}`, headDigest: "3".repeat(64), headSeq: 2, answersDigest: "1".repeat(64), packDigest: null, connection: "configured" });
    expect(await settingsAt(agent, input, { binding, assertCurrent() {} })).toEqual([undefined, {}]);
    expect(vi.mocked(AMCNativeClient.start).mock.lastCall![0].env).toMatchObject({ [NATIVE_TRIAL_REVIEW_ENV]: binding.reviewDigest });
  }, 60_000);

  test("not the background chat of a workflow, but the one that a person sends to the background", async () => {
    open({ AMC_DETACHED_TASKS: "1" });
    const { userId } = initUsersConfig({ workspace: at.project, username: "owner", password: randomUUID() }).owner;
    changeSettings(userId, usual);
    const owner = { ...agent, principalId: `session:LOCAL_USER:${userId}` };
    const inBackground = async (actor: NativeTaskActor) => { const { settings, detached } = record((await service.start(actor, request({ ...CLAUDE, detached: true }))).taskId); return [detached, settings]; };
    expect(await inBackground(owner)).toEqual([true, undefined]);
    expect(await inBackground({ ...owner, pageChat: true })).toEqual([true, usual]);
  }, 60_000);
});
