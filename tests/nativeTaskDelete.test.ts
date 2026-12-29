/** Deleting the words of one chat, on real records: what goes, what stays, and every reason to keep them. */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usersConfigPath } from "../src/auth/authApi.js";
import { registerTenant } from "../src/compliance/dataResidency.js";
import { openLedger, verifyLedgerIntegrity } from "../src/ledger/ledger.js";
import { runRetention } from "../src/ops/retention/retentionEngine.js";
import * as regimes from "../src/ops/retention/regimeRetention.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { setApiLogSink } from "../src/api/requestContext.js";
import * as gate from "../src/residency/deletionGate.js";
import { initLegalHoldRegistry, issueScopedLegalHold } from "../src/residency/legalHoldRegistry.js";
import { listChats } from "../src/session/chatRows.js";
import { forkSession, resumeSession } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { searchSessionSubjects } from "../src/session/sessionSubjectSearch.js";
import { createNativeInteractiveBookmark, navigateNativeInteractiveBookmark } from "../src/setup/nativeInteractiveBookmarks.js";
import { deleteChatWords, earlierParts } from "../src/studio/nativeTaskDelete.js";
import { NativeTaskDescriptors } from "../src/studio/nativeTaskDescriptors.js";
import { nativeTaskNames } from "../src/studio/nativeTaskNames.js";
import { searchChats } from "../src/studio/nativeTaskSearch.js";
import { lockVault } from "../src/vault/vault.js";
import { chatsEntrance, someone, type ChatsEntrance } from "./helpers/chatsEntrance.js";
import { account, at, browserChat, COMPUTER_ACCOUNT, identity, ownFolder, terminalChat } from "./helpers/keptChats.js";

const DAY = 86_400_000, begun = Date.now(), closed = { closed: true } as const;
ownFolder(() => begun - 60 * DAY);
let studio: ChatsEntrance | undefined;
beforeEach(() => { setApiLogSink(() => undefined); });
afterEach(async () => { setApiLogSink(null); vi.unstubAllGlobals(); await studio?.close(); studio = undefined; });

const claimant = () => ({ pid: process.pid, hostId: hostname(), bootId: "delete-test", startedAt: Date.now() });
const remove = (sessionId: string, number = sessionId, person = "the-person") => {
  const descriptors = new NativeTaskDescriptors(at.folder);
  return deleteChatWords(at.folder, { number, agentId: "default", sessionId, earlier: earlierParts([...descriptors.scan()], number) }, { account: person, descriptors });
};
type Row = { event_type: string; payload_pruned: number; path: string | null; first_path: string | null; meta_json: string; payload_inline: string | null };
function rowsOf(where: string, value: string): Row[] {
  const ledger = openLedger(at.folder, { readonly: true });
  try { return ledger.db.prepare(`SELECT event_type, payload_pruned, payload_path AS path, canonical_payload_path AS first_path, meta_json, payload_inline FROM evidence_events WHERE ${where} ORDER BY rowid`).all(value) as Row[]; }
  finally { ledger.close(); }
}
const recorded = (sessionId: string): Row[] => rowsOf("session_id = ?", sessionId);
const files = (sessionId: string): boolean[] => [...new Set(recorded(sessionId).flatMap(row => [row.path, row.first_path]))].flatMap(path => (path === null ? [] : [existsSync(join(at.folder, path))]));
const untouched = (sessionId: string): void => { expect(files(sessionId).every(Boolean)).toBe(true); expect(recorded(sessionId).some(row => row.payload_pruned === 1)).toBe(false); };
const names = (): string[] => listChats(at.folder, "default").rows.map(row => row.name).sort();
const say = (words: string) => async (action: () => Promise<unknown>): Promise<void> => { await expect(action()).rejects.toThrow(words); };

it("takes the words and their files of a chat of today, keeps everybody else's, and signs a note without words", async () => {
  const other = terminalChat(["How do I water tomatoes?"], { at: begun - DAY }), mine = terminalChat(["The secret garden", "And the gate"], closed), late = terminalChat(["Written afterwards"], closed);
  expect(files(mine).length).toBeGreaterThan(3);
  expect(await remove(mine)).toEqual({ messages: 2 });
  expect(files(mine).some(Boolean)).toBe(false);
  for (const id of [other, late]) untouched(id);
  expect(names()).toEqual(["How do I water tomatoes?", "Written afterwards"]);
  const note = rowsOf("meta_json LIKE ?", "%CHAT_WORDS_DELETED%");
  expect(note).toHaveLength(1);
  expect(JSON.parse(note[0]!.payload_inline!)).toEqual({ auditType: "CHAT_WORDS_DELETED", chat: mine, messages: 2, account: "the-person" });
  expect(await verifyLedgerIntegrity(at.folder)).toMatchObject({ ok: true });
  expect(await remove(mine)).toEqual({ messages: 2 }); // once more, as after a failure at the end

  // The other chats go on, are copied, found and kept in a bookmark, and the usual clean-up still runs.
  const { service } = resumeSession({ workspace: at.folder, sessionId: other, claimant: claimant(), ...identity });
  service.startTurn({ trigger: "user" }); service.recordUserMessage("And basil?"); service.endTurn({ reason: "complete" }); service.sealTurn(); service.releaseWithoutClosing();
  forkSession({ workspace: at.folder, parentSessionId: other, claimant: claimant(), ...identity }).service.releaseWithoutClosing();
  const rows = listChats(at.folder, "default").rows;
  expect((await searchChats(at.folder, rows, "tomatoes")).hits.length).toBeGreaterThan(0);
  expect((await searchChats(at.folder, rows, "secret")).hits).toEqual([]);
  await createNativeInteractiveBookmark(at.folder, { name: "water", sessionId: other });
  expect(navigateNativeInteractiveBookmark(at.folder, "water").events.length).toBeGreaterThan(0);
  vi.stubGlobal("process", Object.create(process, { stdin: { value: { isTTY: true } } }));
  expect(searchSessionSubjects(at.folder, ["tomatoes"]).hits.map(hit => hit.sessionId)).toContain(other);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 9 * DAY);
  try {
    expect(runRetention({ workspace: at.folder, dryRun: false }).archivedEventCount).toBeGreaterThan(0);
    const checked = await verifyLedgerIntegrity(at.folder);
    expect(checked).toMatchObject({ errors: [], ok: true });
  } finally { clock.mockRestore(); }
}, 120_000);

it("an added file goes with its chat, and stays with another chat that holds the same file", async () => {
  const withFile = (content: string): string => {
    const session = new SessionService(at.folder, openSessionEventStore(at.folder));
    session.open(identity); session.startTurn({ trigger: "user" }); session.recordUserMessage("Read this");
    session.recordUserAttachment({ filename: "garden.txt", content, kind: "text", mimeType: "text/plain" });
    session.endTurn({ reason: "complete" }); session.sealTurn(); session.close({ reason: "finished" }); session.disposeWithoutClosing();
    return session.sessionId!;
  };
  const mine = withFile("The secret garden"), other = withFile("The secret garden"), added = (id: string) => rowsOf("event_type = 'user/attachment' AND session_id = ?", id)[0]!;
  expect(existsSync(join(at.folder, added(mine).first_path!))).toBe(true);
  await remove(mine);
  expect(added(mine)).toMatchObject({ path: null, payload_inline: null, payload_pruned: 1 });
  expect(files(mine).some(Boolean)).toBe(false);
  untouched(other);
  expect(await verifyLedgerIntegrity(at.folder)).toMatchObject({ errors: [], ok: true });
}, 60_000);

it("a copy keeps its words and goes on, and a second deletion follows the first", async () => {
  const first = terminalChat(["The secret garden"], closed);
  const { service } = forkSession({ workspace: at.folder, parentSessionId: first, claimant: claimant(), ...identity });
  const copy = service.sessionId!; service.releaseWithoutClosing();
  await remove(first);
  untouched(copy);
  const again = resumeSession({ workspace: at.folder, sessionId: copy, claimant: claimant(), ...identity });
  again.service.close({ reason: "closed" }); again.service.disposeWithoutClosing();
  await remove(copy);
  expect(files(copy).some(Boolean)).toBe(false);
  expect(await verifyLedgerIntegrity(at.folder)).toMatchObject({ ok: true });
}, 60_000);

it("the page asks first, names the copies, deletes only the person's own closed chat, and takes its name", async () => {
  const me = account(COMPUTER_ACCOUNT), them = account("asha", ["OWNER"], false);
  const mine = browserChat(me, ["The secret garden"], { closed: true }), copied = forkSession({ workspace: at.folder, parentSessionId: mine.sessionId, claimant: claimant(), ...identity }).service;
  copied.releaseWithoutClosing();
  const copy = browserChat(me, ["Another"], { more: { sessionId: copied.sessionId! } }), descriptors = new NativeTaskDescriptors(at.folder), entry = { descriptor: descriptors.read(mine.taskId)! };
  nativeTaskNames(at.folder, descriptors).give(entry, { title: "Private name" });
  forkSession({ workspace: at.folder, parentSessionId: mine.sessionId, claimant: claimant(), ...identity }).service.releaseWithoutClosing(); // as the terminal makes one
  studio = await chatsEntrance(at.folder, someone(me));
  const way = `/${mine.taskId}/delete-words`;
  expect(await studio.send("GET", way)).toMatchObject({ status: 200, data: { question: expect.stringMatching(/AMC keeps a record that a chat took place, without the words\..*copied from the other: “The secret garden”\. .* Another copy that is not in this list/) } });
  expect((await studio.send("POST", way, {})).status).toBe(400);
  expect((await studio.send("POST", way, { confirmed: false })).status).toBe(400);
  studio.who = someone(them);
  expect((await studio.send("GET", way)).status).toBe(404);
  expect((await studio.send("POST", way, { confirmed: true })).status).toBe(404);
  studio.who = someone(me);
  expect(await studio.send("POST", `/${copy.taskId}/delete-words`, { confirmed: true })).toMatchObject({ status: 409, code: "NATIVE_DELETE_NOT_CLOSED" });
  untouched(mine.sessionId);
  expect(await studio.send("POST", way, { confirmed: true })).toMatchObject({ status: 200, data: { messages: 1 } });
  expect(files(mine.sessionId).some(Boolean)).toBe(false);
  untouched(copied.sessionId!);
  expect(descriptors.read(mine.taskId)).toMatchObject({ wordsDeletedAt: expect.any(Number) });
  expect(descriptors.read(mine.taskId)!.name).toBeUndefined();
  expect((await studio.send("GET", way)).status).toBe(404);
  expect(JSON.parse(rowsOf("meta_json LIKE ?", "%CHAT_WORDS_DELETED%")[0]!.payload_inline!)).toMatchObject({ chat: mine.taskId, account: me });
}, 60_000);

it("takes the hidden parts of a chat that went on with another AI, too", async () => {
  const me = account(COMPUTER_ACCOUNT), now = browserChat(me, ["The garden, second part"], closed), before = browserChat(me, ["The secret garden"], { more: { continuedBy: now.taskId } });
  await remove(now.sessionId, now.taskId, me);
  for (const id of [now.sessionId, before.sessionId]) expect(files(id).some(Boolean)).toBe(false);
  expect(names()).toEqual([]);
}, 60_000);

/** A closed chat with one more record in it. */
function chatWith(add: (session: SessionService) => void): string {
  const session = new SessionService(at.folder, openSessionEventStore(at.folder));
  session.open(identity); session.startTurn({ trigger: "user" }); session.recordUserMessage("Read it"); session.startStep(); add(session);
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn(); session.close({ reason: "finished" }); session.disposeWithoutClosing();
  return session.sessionId!;
}

it("keeps a chat whose words belong to other work or stand in signed rows", async () => {
  const worked = chatWith(session => {
    session.recordToolCall({ toolCallId: "read-1", toolName: "read", dispatch: "native", parentToken: null, args: "{}" });
    session.recordToolResult({ toolCallId: "read-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "x" });
  });
  await say("This chat worked in a folder or on the web.")(() => remove(worked));
  const thought = JSON.stringify({ type: "reasoning", id: "rs_1", encrypted_content: "sealed", summary: [{ type: "summary_text", text: "They have a secret garden" }] });
  const openai = chatWith(session => { session.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", content: "", stopReason: "end_turn", openai: { version: 1, item: thought, headerEventId: "header" } }); });
  await say("notes that the AI of OpenAI wrote while it was thinking")(() => remove(openai));
  const gemini = chatWith(session => { session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "A garden", stopReason: "end_turn", gemini: { version: 1, responseId: "r-1", partIndex: 0, partJson: JSON.stringify({ text: "A garden" }), headerEventId: "header" } }); });
  await say("This chat holds answers of Gemini. AMC keeps them in its signed record")(() => remove(gemini));
  for (const id of [worked, openai, gemini]) untouched(id);
}, 60_000);

it("keeps a chat while an answer is written, while it is open, where AMC cannot sign, and in another store", async () => {
  const live = new SessionService(at.folder, openSessionEventStore(at.folder)); live.open(identity); live.startTurn({ trigger: "user" }); live.recordUserMessage("Being written");
  await say("An answer is still being written. Stop it first.")(() => remove(live.sessionId!));
  live.endTurn({ reason: "complete" }); live.sealTurn(); live.releaseWithoutClosing();
  await say("This chat is still open.")(() => remove(live.sessionId!));
  const id = terminalChat(["The secret garden"], closed);
  vi.stubEnv("AMC_NO_SIGN", "1");
  await say("AMC cannot sign in this folder now, so it deleted nothing.")(() => remove(id));
  vi.stubEnv("AMC_NO_SIGN", undefined);
  lockVault(at.folder);
  const passphrase = process.env.AMC_VAULT_PASSPHRASE; vi.stubEnv("AMC_VAULT_PASSPHRASE", undefined);
  await say("AMC cannot sign in this folder now, so it deleted nothing.")(() => remove(id));
  vi.stubEnv("AMC_VAULT_PASSPHRASE", passphrase);
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  await say("This folder keeps its chats in files or in a shared database.")(() => remove(id));
  vi.stubEnv("AMC_SESSION_STORE", undefined);
  untouched(id);
}, 60_000);

it("follows the keeping time of the rules and a legal hold, also one that comes in between", async () => {
  const id = terminalChat(["The secret garden"], closed);
  const rule = vi.spyOn(regimes, "regimeFloor").mockImplementation((_, kind) => ({ days: kind === "logs" ? 30 : 10, regimeIds: ["fixture"] }));
  const day = new Date(Date.now() + 30 * DAY).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  await say(`The rules of this folder keep chats for at least 30 days. You can delete this one after ${day}.`)(() => remove(id));
  rule.mockImplementation(() => { throw new Error("unreadable plan"); });
  await say("AMC cannot read how long the rules of this folder keep chats, so it deleted nothing.")(() => remove(id));
  rule.mockRestore();
  const denied = vi.spyOn(gate, "withDeletionGate").mockImplementation(() => { throw new gate.DeletionDenied({ verdict: "held", holdIds: ["late"] }, true); });
  await say("This chat is kept because of a legal hold. AMC deleted nothing.")(() => remove(id));
  expect(denied).toHaveBeenCalled();
  denied.mockRestore();
  untouched(id);
  registerTenant({ tenantId: "tenant", workspaceId: "folder", region: "eu-west-1" }, at.folder); initLegalHoldRegistry(at.folder);
  issueScopedLegalHold({ workspace: at.folder, scope: { tenantId: "tenant", workspaceIds: ["folder"], sessionIds: [id], dataKinds: ["evidence-payloads"] }, issuedBy: "owner", reason: "A case" });
  await say("This chat is kept because of a legal hold. AMC deleted nothing.")(() => remove(id));
  untouched(id);
  expect(rowsOf("meta_json LIKE ?", "%CHAT_WORDS_DELETED%")).toEqual([]);
  expect(readFileSync(join(at.folder, ".amc", "evidence.sqlite")).length).toBeGreaterThan(0);
}, 60_000);

it("a link gives the same reply for another person's chat, its deleted words and an unknown number", async () => {
  const { createNativeTaskService } = await import("../src/studio/nativeTaskService.js");
  const me = account(COMPUTER_ACCOUNT), other = account("asha", ["OWNER"], false);
  const mine = browserChat(me, ["Garden plans"], closed);
  const service = createNativeTaskService({ workspace: at.folder, credentialsHome: at.home, credentialsFile: join(at.home, "credentials.yaml") });
  try {
    const entrance = studio = await chatsEntrance(at.folder, someone(other), service);
    const read = async (id: string) => {
      const response = await fetch(entrance.origin + "/api/v1/native-tasks/" + id + "?agentId=default", { headers: entrance.page });
      return { status: response.status, body: await response.json() };
    };
    const missing = { status: 404, body: { ok: false, code: "NATIVE_TASK_NOT_FOUND",
      error: "Nothing here for your account. Chats belong to the person who began them, and deleted ones are gone." } };
    expect(await read("f".repeat(64))).toEqual(missing);
    expect(await read("not-a-number")).toEqual(missing);
    expect(await read(mine.taskId)).toEqual(missing);
    entrance.who = someone(me);
    expect((await read(mine.taskId)).status).toBe(200);
    expect((await entrance.send("POST", "/" + mine.taskId + "/delete-words", { confirmed: true })).status).toBe(200);
    expect(await read(mine.taskId)).toMatchObject({ status: 404, body: { error: "You deleted the words of this chat. You can begin a new one here." } });
    entrance.who = someone(other);
    expect(await read(mine.taskId)).toEqual(missing);
  } finally { await service.close(); }
});

it("checks the signed list of accounts before taking the words of a closed chat", async () => {
  const person = account(COMPUTER_ACCOUNT), mine = terminalChat(["Water tomatoes"], closed);
  appendFileSync(usersConfigPath(at.folder), "\n# changed\n");
  await expect(remove(mine, mine, person)).rejects.toThrow("users signature invalid");
  untouched(mine);
  expect(rowsOf("meta_json LIKE ?", "%CHAT_WORDS_DELETED%")).toEqual([]);
});
