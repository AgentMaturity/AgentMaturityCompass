/** Finding words that were said: in the function, through Studio's entrance, and never in the chats of somebody else. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setApiLogSink } from "../src/api/requestContext.js";
import { openLedger } from "../src/ledger/ledger.js";
import { isContextSnapshot } from "../src/prompt/assembly/interpolate.js";
import { listChats } from "../src/session/chatRows.js";
import { lineWith, searchChats, searchWords } from "../src/studio/nativeTaskSearch.js";
import { chatsEntrance, someone, type ChatsEntrance } from "./helpers/chatsEntrance.js";
import { account, at, browserChat, COMPUTER_ACCOUNT, ownFolder, terminalChat } from "./helpers/keptChats.js";

ownFolder();
const logged: string[] = [];
let studio: ChatsEntrance | undefined;
beforeEach(() => { logged.length = 0; setApiLogSink(entry => { logged.push(JSON.stringify(entry)); }); });
afterEach(async () => { setApiLogSink(null); await studio?.close(); studio = undefined; });

const chats = () => listChats(at.folder, "default").rows;
const lines = async (words: string) => (await searchChats(at.folder, chats(), words)).hits.map(hit => hit.line);

it("finds words in questions and answers, whatever the case and the accents, one line for each chat and the newest first", async () => {
  const garden = terminalChat(["How do I water tomatoes?", { asked: "And basil?", answered: "Water the tomatoes in the morning." }]);
  const cafe = terminalChat([{ asked: "Name a place.", answered: "The Café  Größe\nserves TOMATOES on toast." }]);
  expect((await searchChats(at.folder, chats(), "tomatoes")).hits).toEqual([
    { number: cafe, line: "The Café Größe serves TOMATOES on toast." }, { number: garden, line: "How do I water tomatoes?" }]);
  expect(await lines("cafe grosse")).toEqual([]);
  expect(await lines("  CAFE große ")).toHaveLength(1);
  expect(await lines("toast place")).toEqual([]); // both words have to stand in one message
  expect(await lines("holiday")).toEqual([]);
});

it("leaves out what AMC itself told the AI", async () => {
  const note = "Current runtime context. This snapshot supersedes earlier runtime-context snapshots.\n\nThe folder is called orchard.";
  expect(isContextSnapshot(note)).toBe(true);
  terminalChat([note, "What is here?"]);
  expect(await lines("orchard")).toEqual([]);
  expect(await lines("what is")).toHaveLength(1);
});

it("keeps the line short, cuts between words, and hides a secret", async () => {
  const key = `sk-ant-api03-${"q7Zr2".repeat(12)}`, line = lineWith(`${"before ".repeat(40)}the needle ${key} ${"after ".repeat(60)}`, ["needle"])!;
  expect(line).toMatch(/^…before .* the needle <AMC_REDACTED> after .*…$/);
  expect(line.length).toBeLessThanOrEqual(160);
  terminalChat([`My key is ${key}`]);
  expect(await lines("q7Zr2q7Zr2")).toEqual([]);
  expect(await lines("my key")).toEqual(["My key is <AMC_REDACTED>"]);
});

it("does not find deleted words, and says how many chats it could not read", async () => {
  const gone = terminalChat(["The secret garden"]), lost = terminalChat(["The other garden"]);
  const ledger = openLedger(at.folder);
  try {
    for (const trigger of ledger.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'evidence_events'").all() as { name: string }[]) ledger.db.exec(`DROP TRIGGER "${trigger.name}"`);
    ledger.db.prepare("UPDATE evidence_events SET payload_inline = NULL, payload_path = NULL, payload_pruned = 1 WHERE session_id = ?").run(gone);
    ledger.db.prepare("UPDATE evidence_events SET payload_inline = NULL, payload_path = NULL, canonical_payload_path = NULL WHERE session_id = ?").run(lost);
  } finally { ledger.close(); }
  const rows = [gone, lost].map(sessionId => ({ number: sessionId, sessionId }));
  expect(await searchChats(at.folder, rows, "garden")).toEqual({ hits: [], after: null, unread: 1 });
});

it("stops after its time and goes on behind the last chat", async () => {
  for (const name of ["one", "two", "three"]) terminalChat([`Plant number ${name}`]);
  const rows = chats(), first = await searchChats(at.folder, rows, "plant", { forMs: 0 });
  expect(first).toMatchObject({ hits: [{ line: "Plant number three" }], after: rows[0]!.number });
  const second = await searchChats(at.folder, rows, "plant", { forMs: 0, after: first.after! });
  expect(second).toMatchObject({ hits: [{ line: "Plant number two" }], after: rows[1]!.number });
  expect(await searchChats(at.folder, rows, "plant", { forMs: 0, after: second.after! })).toMatchObject({ hits: [{ line: "Plant number one" }], after: null });
});

it("searches a folder that keeps its chats in files", async () => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const id = terminalChat(["How do I water tomatoes?"]);
  expect((await searchChats(at.folder, [{ number: id, sessionId: id }], "water")).hits).toHaveLength(1);
});

it("wants two letters and not too many", () => {
  for (const short of ["", " a ", "?!", "a -"]) expect(() => searchWords(short)).toThrow("Type at least 2 letters.");
  expect(() => searchWords("a".repeat(201))).toThrow("Type at most 200 letters.");
  expect(searchWords("ab")).toEqual(["ab"]);
});

it("gives the page only the chats of the person who signed in, and writes the words down nowhere", async () => {
  const me = account(COMPUTER_ACCOUNT), other = account("colleague", ["OPERATOR"], false);
  const mine = browserChat(me, ["My tomatoes need water"]); browserChat(other, ["Their tomatoes are ill"]); terminalChat(["Tomatoes in the terminal"]);
  studio = await chatsEntrance(at.folder, someone(me));
  const events = openLedger(at.folder), count = () => (events.db.prepare("SELECT count(*) AS n FROM evidence_events").get() as { n: number }).n, before = count();
  const found = await studio.send("POST", "/search?agentId=default", { words: "tomatoes" });
  expect(found).toMatchObject({ status: 200, data: { hits: [{ number: mine.taskId, name: "My tomatoes need water", line: "My tomatoes need water", at: expect.any(Number) }], after: null, unread: 0 } });
  studio.who = someone(other, "OPERATOR");
  expect((await studio.send("POST", "/search", { words: "tomatoes" })).data.hits).toMatchObject([{ line: "Their tomatoes are ill" }]);
  expect(await studio.send("POST", "/search", { words: "t" })).toMatchObject({ status: 400, code: "NATIVE_SEARCH_TOO_SHORT", error: "Type at least 2 letters." });
  expect((await studio.send("POST", "/search", { words: "tomatoes", person: me })).status).toBe(400);
  expect((await studio.send("POST", "/search", { words: "tomatoes" }, { origin: studio.origin })).status).toBe(403);
  expect((await studio.send("POST", "/search", { words: "tomatoes" }, { ...studio.page, "x-forwarded-for": "10.0.0.7" })).code).toBe("CHAT_PRIVATE");
  expect(count()).toBe(before); events.close();
  expect(logged.length).toBeGreaterThan(0);
  expect(logged.join("\n")).not.toMatch(/tomatoes/i);
});

it("returns a search result only while the same person stays signed in", async () => {
  const me = account(COMPUTER_ACCOUNT), mine = browserChat(me, ["Tomatoes in the garden"]);
  const entrance = studio = await chatsEntrance(at.folder, someone(me));
  const search = () => entrance.send("POST", "/search?agentId=default", { words: "tomatoes" });
  const service = await import("../src/studio/nativeTaskSearch.js"), run = service.searchChats;
  const lookup = vi.spyOn(service, "searchChats").mockImplementationOnce(async (...args) => {
    const result = await run(...args);
    entrance.who = null;
    return result;
  });
  try {
    const reply = await search();
    expect(lookup).toHaveBeenCalledOnce();
    expect((await lookup.mock.results[0]!.value).hits).toMatchObject([{ number: mine.taskId }]);
    expect(reply.status).toBe(401);
    expect(reply).not.toHaveProperty("data");
    expect(JSON.stringify(reply)).not.toContain("garden");
  } finally { lookup.mockRestore(); }
  entrance.who = someone(me);
  expect(await search()).toMatchObject({ status: 200, data: { hits: [{ number: mine.taskId, line: "Tomatoes in the garden" }] } });
});

it("searches this person's chats across agents and omits Setup trials of other agents", async () => {
  const me = account(COMPUTER_ACCOUNT), other = account("colleague", ["OPERATOR"], false);
  const here = browserChat(me, ["Garden here"]), away = browserChat(me, ["Garden there"], { agentId: "desk" });
  browserChat(other, ["Garden elsewhere"], { agentId: "desk" });
  const digest = "a".repeat(64);
  browserChat(me, ["Garden trial"], { agentId: "desk", more: { maxSteps: 1, maxTokens: 1024, trial: { projectId: "a4p_" + "a".repeat(32), headSeq: 1, headDigest: digest,
    answersDigest: digest, packDigest: null, connection: "configured", contextDigest: digest, reviewDigest: digest } } });
  studio = await chatsEntrance(at.folder, someone(me));
  const search = (query: string) => studio!.send("POST", "/search?agentId=default" + query, { words: "garden" });
  expect((await search("")).data.hits).toMatchObject([{ number: here.taskId }]);
  const found = await search("&everyAgent=true");
  expect(found.data.hits).toHaveLength(2);
  expect(found.data.hits).toEqual(expect.arrayContaining([expect.objectContaining({ number: here.taskId }), expect.objectContaining({ number: away.taskId, agentId: "desk" })]));
  for (const value of ["false", "1", "", "TRUE"]) expect((await search("&everyAgent=" + value)).status).toBe(400);
});

it("the terminal list and Go on here use the name the person gave the chat", async () => {
  const { markChats } = await import("../src/studio/nativeTaskLocalData.js");
  const me = account("asha"), id = terminalChat(["First words"]);
  markChats(me, { [id]: { name: "The garden" } });
  const title = vi.fn((_actor, taskId, input) => ({ taskId, ...input }));
  studio = await chatsEntrance(at.folder, someone(me), {
    fromTerminal: vi.fn().mockResolvedValue({ taskId: "copy" }), title
  });
  expect((await studio.send("GET", "/terminal?agentId=default")).data.chats).toMatchObject([{ number: id, name: "The garden" }]);
  const copied = await studio.send("POST", "/terminal/" + id + "/go-on?agentId=default", { clientRequestId: crypto.randomUUID() });
  expect(copied).toMatchObject({ status: 202, data: { taskId: "copy", title: "The garden" } });
  expect(title).toHaveBeenCalledWith(expect.objectContaining({ agentId: "default" }), "copy", { title: "The garden" });
});

it("opening a terminal search result keeps its name while the person is alone in the folder", async () => {
  const { markChats } = await import("../src/studio/nativeTaskLocalData.js");
  const { THIS_COMPUTER } = await import("../src/you/personalFile.js");
  const me = account("asha"), id = terminalChat(["How much water do tomatoes need?"]);
  markChats(THIS_COMPUTER, { [id]: { name: "Plant care" } });
  studio = await chatsEntrance(at.folder, someone(me));
  const search = () => studio!.send("POST", "/search?agentId=default&everyAgent=true", { words: "tomatoes" });
  const found = await search();
  expect(found).toMatchObject({ status: 200, data: { hits: [{ number: id, agentId: "default", name: "Plant care" }] } });
  const path = `/terminal/${id}?agentId=default`;
  expect(await studio.send("GET", path)).toMatchObject({ status: 200, data: { chat: { number: id, name: "Plant care" } } });
  account("colleague", ["OPERATOR"], false);
  expect((await search()).data.hits).toEqual([]);
  expect(await studio.send("GET", path)).toMatchObject({ status: 404, code: "NATIVE_CHAT_NOT_FOUND" });
});
