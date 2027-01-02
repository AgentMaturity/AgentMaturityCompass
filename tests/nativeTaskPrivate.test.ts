/** A private chat: signed as one from its start, refused where its words could not go, and copied only as a private one. */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NATIVE_PRIVATE_CHAT_ENV } from "../src/acp/acpRuntimeContracts.js";
import { initUsersConfig } from "../src/auth/authApi.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import * as regulated from "../src/leases/regulatedProfile.js";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import * as regimes from "../src/ops/retention/regimeRetention.js";
import { NATIVE_ORDERED_INPUT_FORMAT, type NativeInputPart } from "../src/attachments/nativeOrderedInput.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { initLegalHoldRegistry, issueScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { AMCNativeClient } from "../src/sdk/nativeAgentClient.js";
import { sessionPayloadCap } from "../src/session/sessionPayloadCap.js";
import { resolveSpillPath } from "../src/session/spill/spillStore.js";
import { extractSpillRef } from "../src/session/spill/spillTypes.js";
import { SessionService } from "../src/session/sessionService.js";
import { changeSettings, settingsOf } from "../src/settings/settingsStore.js";
import { chatView, settingsView } from "../src/settings/settingsView.js";
import { deleteChatWords } from "../src/studio/nativeTaskDelete.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";
import { nativeTaskSchemas } from "../src/studio/nativeTaskOpenapi.js";
import { createNativeTaskService } from "../src/studio/nativeTaskService.js";
import type { NativeTaskActor, NativeTaskService, NativeTaskStart } from "../src/studio/nativeTaskTypes.js";
import { lockVault } from "../src/vault/vault.js";
import { initWorkspace } from "../src/workspace.js";
import { IMAGE_PNG_BASE64 } from "./fixtures/nativeAcpImageRuntime.js";
import { paddedPng } from "./helpers/paddedPng.js";
import { at, leave, ownHome, PERSON } from "./settings/home.js";

ownHome();
const me: NativeTaskActor = { principalId: `session:LOCAL_USER:${PERSON}`, agentId: "default", demo: false, pageChat: true };
const PRIVATE = { "chat.private": true } as const, CLAUDE = { provider: "anthropic", model: "claude-opus-5" } as const;
const sessions = new Map<string, SessionService>();
let service: NativeTaskService;

// The real service with real signed records. Only the program of the chat is a stand-in: it answers "OK" at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  vi.spyOn(AMCNativeClient, "start").mockImplementation(async () => {
    const session = (id?: string) => {
      const writer = id === undefined ? new SessionService(at.project) : sessions.get(id)!;
      if (id === undefined) { writer.open({ agentId: "default", harnessVersion: "test", compositionDigest: "chat", policyDigest: "chat" }); sessions.set(writer.sessionId, writer); }
      const promptParts = (parts: readonly NativeInputPart[]) => {
        writer.startTurn({ trigger: "user" }); writer.startStep();
        for (const part of parts) {
          if (part.type === "text") writer.recordUserMessage(part.text);
          else writer.recordUserAttachment({ kind: "image", filename: part.image.filename, content: part.image.bytes, mimeType: part.image.mediaType });
        }
        writer.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "OK", stopReason: "end_turn" });
        writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
        return { result: Promise.resolve(), cancel() {} };
      };
      return { sessionId: writer.sessionId, release: async () => {}, promptParts, prompt: (text: string) => promptParts([{ type: "text", text }]) };
    };
    const capabilities = { promptCapabilities: { image: true }, _meta: { "dev.agentmaturity.amc": { orderedImageInput: NATIVE_ORDERED_INPUT_FORMAT } } };
    return { capabilities, newSession: async () => session(), resumeSession: async (id: string) => session(id), forkSession: async () => session(), close: async () => {} } as unknown as AMCNativeClient;
  });
  initWorkspace({ workspacePath: at.project, agentId: "default", trustBoundaryMode: "isolated" });
  initUsersConfig({ workspace: at.project, username: "the-person", password: "Private-chats-fixture-1" });
  service = createNativeTaskService({ workspace: at.project, credentialsHome: at.home, credentialsFile: join(at.home, "credentials.yaml"),
    environment: { HOME: at.home, PATH: process.env.PATH, AMC_VAULT_PASSPHRASE: process.env.AMC_VAULT_PASSPHRASE, AMC_TRUST_WORKSPACE: "1", ANTHROPIC_API_KEY: "a-key-of-this-test", GEMINI_API_KEY: "a-key-of-this-test" } });
});
afterEach(async () => {
  await service.close();
  vi.useRealTimers();
  for (const writer of sessions.values()) writer.disposeWithoutClosing();
  sessions.clear();
  lockVault(at.project);
});

const request = (more: Partial<NativeTaskStart> = {}): NativeTaskStart => ({ clientRequestId: randomUUID(), agentId: "default", ...CLAUDE, tools: "none", prompt: "The secret garden", settings: PRIVATE, ...more });
const all = (): NativeTaskDescriptor[] => new NativeTaskDescriptors(at.project).list(true);
const record = (id: string): NativeTaskDescriptor => new NativeTaskDescriptors(at.project).read(id)!;
async function start(more: Partial<NativeTaskStart> = {}): Promise<NativeTaskDescriptor> {
  const { taskId } = await service.start(me, request(more));
  await vi.waitFor(() => expect(service.poll(me, taskId).task).toMatchObject({ state: "idle", error: null }), { timeout: 10_000 });
  return record(taskId);
}
const refused = async (code: string, words: string, more: Partial<NativeTaskStart> = {}): Promise<void> => {
  await expect(service.start(me, request(more))).rejects.toMatchObject({ code: `NATIVE_${code}`, message: expect.stringContaining(words) });
  expect(all()).toEqual([]); // before the first message, so there is nothing to delete
};

test("a private chat says so in its signed record, its program gives the AI no lines about the person, and its words go", async () => {
  const chat = await start();
  expect(chat.settings).toEqual(PRIVATE);
  expect(vi.mocked(AMCNativeClient.start).mock.lastCall![0].env).toMatchObject({ [NATIVE_PRIVATE_CHAT_ENV]: "1" });
  // The page finds a private chat that nobody ended by these fields of the list.
  expect(await service.list(me, false)).toEqual([expect.objectContaining({ taskId: chat.taskId, settings: PRIVATE, sessionId: chat.sessionId, archived: false })]);
  sessions.get(chat.sessionId!)!.close({ reason: "finished" });
  const descriptors = new NativeTaskDescriptors(at.project);
  expect(await deleteChatWords(at.project, { number: chat.taskId, agentId: "default", sessionId: chat.sessionId!, earlier: [] }, { account: PERSON, descriptors })).toEqual({ messages: 1 });
  expect(record(chat.taskId)).toMatchObject({ settings: PRIVATE, wordsDeletedAt: expect.any(Number) }); // the line that stays
  const ledger = openLedger(at.project, { readonly: true });
  try { expect(ledger.db.prepare("SELECT count(*) AS n FROM evidence_events WHERE session_id = ? AND payload_path IS NOT NULL").get(chat.sessionId!)).toEqual({ n: 0 }); }
  finally { ledger.close(); }
  expect(await verifyLedgerIntegrity(at.project)).toMatchObject({ ok: true });
});

test("an ordinary chat is not private, also not by a usual choice", async () => {
  expect((await start({ settings: {} })).settings).toBeUndefined();
  expect(vi.mocked(AMCNativeClient.start).mock.lastCall![0].env).not.toHaveProperty(NATIVE_PRIVATE_CHAT_ENV);
  expect(() => changeSettings(PERSON, PRIVATE)).toThrow("AMC has no setting chat.private.");
  leave({ ...PRIVATE }); // a file that another program wrote
  expect(settingsOf(PERSON).get("chat.private")).toBe(false);
  for (const { settings } of [settingsView(PERSON), chatView(PERSON, { ...CLAUDE, tools: "none" }, at.project)]) expect(settings.map(({ id }) => id)).not.toContain("chat.private");
});

test("an ordinary chat has every field that the contract calls required", async () => {
  const { taskId } = await start({ settings: {} });
  const sent = JSON.parse(JSON.stringify(service.poll(me, taskId).task)) as object;
  expect(Object.keys(sent)).toEqual(expect.arrayContaining((nativeTaskSchemas().NativeTask as { readonly required: string[] }).required));
});

test("a copy of a private chat is private, whatever the request says, and a chat cannot become private later", async () => {
  const chat = await start(), open = await start({ settings: {} });
  const copy = await service.fork(me, chat.taskId, { clientRequestId: randomUUID(), expectedRevision: record(chat.taskId).revision, words: true, settings: { "chat.private": false } });
  expect(record(copy.taskId).settings).toEqual(PRIVATE);
  await expect(service.fork(me, open.taskId, { clientRequestId: randomUUID(), expectedRevision: record(open.taskId).revision, words: true, settings: PRIVATE }))
    .rejects.toMatchObject({ code: "NATIVE_PRIVATE_NEW_ONLY" });
  await expect(service.fork(me, chat.taskId, { clientRequestId: randomUUID(), expectedRevision: record(chat.taskId).revision, words: true, provider: "gemini", model: "gemini-2.5-pro" }))
    .rejects.toMatchObject({ code: "NATIVE_PRIVATE_GEMINI" });
  expect(all()).toHaveLength(3);
});

test("AMC refuses before the first message where it could not delete the words", async () => {
  await refused("PRIVATE_GEMINI", "AMC keeps answers of Gemini in its signed record.", { provider: "gemini", model: "gemini-2.5-pro" });
  const floor = vi.spyOn(regimes, "regimeFloor").mockReturnValue({ days: 183 } as ReturnType<typeof regimes.regimeFloor>);
  await refused("PRIVATE_KEPT", "The rules of this folder keep every chat, so there are no private chats here.");
  floor.mockRestore();
  const plan = vi.spyOn(regulated, "regulatedLeaseProfile").mockReturnValue({ regulated: true, maxLeaseTtlMs: null, verified: true });
  await refused("PRIVATE_KEPT", "The rules of this folder keep every chat");
  plan.mockRestore();
  const policy = loadOpsPolicy(at.project);
  policy.opsPolicy.retention.maxBlobBytes = 65_536;
  writeFileSync(opsPolicyPath(at.project), JSON.stringify(policy));
  signOpsPolicy(at.project);
  const picture = paddedPng(Buffer.from(IMAGE_PNG_BASE64, "base64"), 70_000).toString("base64");
  const { prompt: _, ...rest } = request();
  await expect(service.start(me, { ...rest, input: { format: NATIVE_ORDERED_INPUT_FORMAT, parts: [{ type: "text", text: "What is this?" }, { type: "image", mimeType: "image/png", data: picture }] } }))
    .rejects.toMatchObject({ code: "NATIVE_INPUT_TOO_LARGE", message: expect.stringContaining("retention.maxBlobBytes") });
  expect(all()).toEqual([]);
});

test("a private chat with a large picture loses its words and picture when it ends", async () => {
  const picture = paddedPng(Buffer.from(IMAGE_PNG_BASE64, "base64"), sessionPayloadCap(at.project) + 1).toString("base64");
  const { prompt: _, ...rest } = request();
  const { taskId } = await service.start(me, { ...rest, input: { format: NATIVE_ORDERED_INPUT_FORMAT, parts: [
    { type: "text", text: "What is this?" }, { type: "image", mimeType: "image/png", data: picture }
  ] } });
  await vi.waitFor(() => expect(service.poll(me, taskId).task).toMatchObject({ state: "idle", error: null }), { timeout: 10_000 });
  const sessionId = record(taskId).sessionId!;
  expect(record(taskId).settings).toEqual(PRIVATE);
  sessions.get(sessionId)!.close({ reason: "finished" });
  const payloads = () => {
    const ledger = openLedger(at.project, { readonly: true });
    try { return ledger.getAllEvents().filter(row => row.session_id === sessionId && row.payload_path !== null); }
    finally { ledger.close(); }
  };
  const image = payloads().find(row => row.event_type === "user/attachment")!;
  const path = resolveSpillPath(at.project, extractSpillRef(image.meta_json)!.locator!)!;
  expect(existsSync(path)).toBe(true);
  const descriptors = new NativeTaskDescriptors(at.project);
  expect(await deleteChatWords(at.project, { number: taskId, agentId: "default", sessionId, earlier: [] }, { account: PERSON, descriptors })).toEqual({ messages: 1 });
  expect(payloads()).toEqual([]);
  expect(existsSync(path)).toBe(false);
  expect(record(taskId).wordsDeletedAt).toEqual(expect.any(Number));
  expect(await verifyLedgerIntegrity(at.project)).toMatchObject({ ok: true });
});

test("a folder, files without a lock, and a person without an account have no private chats", async () => {
  const { checkedPrivate } = await import("../src/studio/nativeTaskPrivate.js"), chosen = { settings: PRIVATE };
  const check = (tools: string, principal = me.principalId) => () => checkedPrivate(at.project, principal, { ...CLAUDE, tools }, chosen);
  expect(check("none")()).toBe(chosen);
  expect(check("workspace")).toThrow("A private chat cannot work in a folder, because AMC keeps the record of that work.");
  expect(check("web")).toThrow("A private chat cannot use the web, because AMC keeps the record of that work.");
  expect(check("none", "session:LOCAL_USER:this-computer")).toThrow("needs an account of your own");
  const policy = join(at.project, ".amc", "ops-policy.yaml");
  writeFileSync(policy, readFileSync(policy, "utf8").replace(/blobEncryptionEnabled: true/, "blobEncryptionEnabled: false"));
  signOpsPolicy(at.project);
  expect(check("none")).toThrow("This folder keeps the words of its chats in files without a lock");
  registerTenant({ tenantId: "tenant", workspaceId: "folder", region: "eu-west-1" }, at.project); initLegalHoldRegistry(at.project);
  issueScopedLegalHold({ workspace: at.project, scope: { tenantId: "tenant", workspaceIds: ["folder"], sessionIds: [], dataKinds: ["evidence-payloads"] }, issuedBy: "owner", reason: "A case" });
  expect(check("none")).toThrow("The rules of this folder keep every chat");
  vi.stubEnv("AMC_NO_SIGN", "1");
  expect(check("none")).toThrow("AMC cannot sign in this folder now");
});
