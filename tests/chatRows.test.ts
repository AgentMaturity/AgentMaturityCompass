import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { publishFirstPerson } from "../src/auth/authApi.js";
import { createUserRecord } from "../src/auth/userSchema.js";
import { NoChatList, chatBy, chatsNamed, listChats, renameChat, shortNumbers, type ChatRow } from "../src/session/chatRows.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { resumeSession } from "../src/session/sessionResume.js";
import { SessionService } from "../src/session/sessionService.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { chatMarks, markChats } from "../src/studio/nativeTaskLocalData.js";
import { account, at, browserChat, COMPUTER_ACCOUNT, identity, ownFolder, terminalChat } from "./helpers/keptChats.js";

ownFolder();
const list = () => listChats(at.folder, "default");
const names = () => list().rows.map(row => row.name);

it("keeps the record of a terminal chat that ended before the first question", () => {
  const me = account(COMPUTER_ACCOUNT), id = terminalChat([], { closed: true });
  const label = "A question that did not start";
  for (const rows of [list().rows, listChats(at.folder, "default", { signedIn: me }).rows]) {
    expect(chatBy(rows, id)).toMatchObject({ sessionId: id, name: label, begun: "terminal", messages: 0 });
  }
  markChats(me, { [id]: { name: "Notebook" } });
  expect(names()).toEqual(["Notebook"]);
});

it("shows both kinds of chats once, by name, newest first, and leaves helpers and other agents out", () => {
  const me = account(COMPUTER_ACCOUNT), inTerminal = terminalChat(["Write the March invoice"], { closed: true });
  const inBrowser = browserChat(me, ["How do I water tomatoes?", "And in winter?"]);
  terminalChat(["Another agent's work"], { agentId: "reviewer" }); terminalChat(["From another program"], { runtime: "claude" });
  const parent = new SessionService(at.folder, openSessionEventStore(at.folder));
  parent.open({ ...identity, sessionId: "parent-chat" }); parent.startTurn({ trigger: "user" }); parent.recordUserMessage("Ask a helper");
  parent.recordProjectedEvidence({ eventType: "audit", payload: "{}", meta: { childSessionId: "helper-chat" } });
  parent.endTurn({ reason: "complete" }); parent.sealTurn(); parent.releaseWithoutClosing();
  terminalChat(["The helper's task"], { sessionId: "helper-chat" });

  const { rows, notes, person } = list();
  expect({ notes, person }).toEqual({ notes: [], person: me });
  expect(rows.map(({ name, begun, number, sessionId, messages, state, ai, away }) => ({ name, begun, number, sessionId, messages, state, ai, away }))).toEqual([
    { name: "Ask a helper", begun: "terminal", number: "parent-chat", sessionId: "parent-chat", messages: 1, state: "open", ai: null, away: false },
    { name: "How do I water tomatoes?", begun: "browser", number: inBrowser.taskId, sessionId: inBrowser.sessionId, messages: 2, state: "open",
      ai: { provider: "anthropic", model: "claude-opus-5-6" }, away: false },
    { name: "Write the March invoice", begun: "terminal", number: inTerminal, sessionId: inTerminal, messages: 1, state: "closed", ai: null, away: false }
  ]);
});

it("gives a name to a chat of either kind, hides a secret in it, and brings the first words back", () => {
  const me = account(COMPUTER_ACCOUNT), secret = "sk-" + "a1B2c3D4".repeat(5);
  browserChat(me, ["How do I water tomatoes?"]); const terminal = terminalChat(["Write the March invoice"]);
  const call = (which: string, title: string) => { const now = list(); return renameChat(at.folder, now, chatBy(now.rows, which), title); };
  expect(call("tomatoes", "  The garden ")).toBe("The garden");
  expect(call("invoice", "Money")).toBe("Money");
  expect(names().sort()).toEqual(["Money", "The garden"]);
  expect(chatMarks(me).marks).toEqual({ [terminal]: { name: "Money" } });
  expect(call("Money", `Key ${secret}`)).not.toContain(secret.slice(0, 12));
  expect(readFileSync(join(at.home, "state", "chats", `${THIS_COMPUTER}.json`), "utf8")).not.toContain(secret.slice(0, 12));
  expect(call(terminal, "")).toBe("Write the March invoice");
  expect(call("The garden", "")).toBe("How do I water tomatoes?");
  expect(chatMarks(me).marks).toEqual({});
  for (const title of ["two\nlines", "x".repeat(81), "a\u001b[31mb"]) expect(() => call("tomatoes", title)).toThrow("A name has 1 to 80 characters on one line.");
});

it("keeps a chat put away until its next message, with its name", () => {
  const me = account(COMPUTER_ACCOUNT), id = terminalChat(["Write the March invoice"], { sessionId: "invoice-chat" });
  markChats(me, { [id]: { away: 1, name: "Money" } });
  expect(list().rows).toMatchObject([{ away: true, name: "Money" }]);
  const { service: session } = resumeSession({ workspace: at.folder, sessionId: id, ...identity,
    claimant: { pid: process.pid, hostId: hostname(), bootId: "kept-chats", startedAt: Date.now() } });
  session.startTurn({ trigger: "user" }); session.recordUserMessage("And April?");
  session.endTurn({ reason: "complete" }); session.sealTurn(); session.releaseWithoutClosing();
  expect(list().rows).toMatchObject([{ away: false, name: "Money", messages: 2 }]);
});

it("knows the only person of a folder before the account has a name, and says when an account does not fit", async () => {
  terminalChat(["In the terminal"]);
  expect(list()).toMatchObject({ person: "this-computer", notes: [] });
  const first = createUserRecord({ username: "this-computer", roles: ["OPERATOR"], passwordHash: "scrypt$fixture" });
  await publishFirstPerson(at.folder, first);
  browserChat(first.userId, ["In the browser"]);
  expect(names().sort()).toEqual(["In the browser", "In the terminal"]);
  expect(list()).toMatchObject({ person: first.userId, notes: [] });
});

it("shows no browser chat to an account with another name, and says why", () => {
  browserChat(account("asha"), ["Asha's question"]); terminalChat(["In the terminal"]);
  expect(names()).toEqual(["In the terminal"]);
  expect(list().notes).toEqual(["The chats of the browser belong to another account. Your account in AMC needs the same name as your account on this computer. To go on with them in the browser, type: amc up"]);
});

it("shows chats of the terminal only to an owner when the folder has several accounts", () => {
  const asha = account("asha"), me = account(COMPUTER_ACCOUNT, ["OPERATOR"], false);
  browserChat(asha, ["Asha's question"]); browserChat(me, ["My question"]); terminalChat(["Whose question?"]);
  expect(names()).toEqual(["My question"]);
  expect(list().notes).toEqual(["The record of a terminal chat does not say who wrote it. With several accounts only an owner sees them."]);
});

it("shows an owner the chats of the terminal and never the browser chats of others", () => {
  const me = account(COMPUTER_ACCOUNT), asha = account("asha", ["OPERATOR"], false);
  const { taskId } = browserChat(asha, ["Asha's question"]); terminalChat(["Whose question?"]);
  expect(list()).toMatchObject({ person: me, rows: [{ name: "Whose question?" }], notes: [] });
  // A damaged record of a browser chat hides everything that could be somebody else's.
  writeFileSync(join(at.folder, ".amc", "studio-native-tasks", `${taskId}.json`), "{}");
  expect(list()).toMatchObject({ rows: [], notes: ["AMC cannot check the records of the chats from the browser, so it does not show whose they are."] });
});

it.each(["marker", "mode"])("refuses an agent process (%s)", kind => {
  terminalChat(["Private"]);
  if (kind === "marker") vi.stubEnv("CLAUDECODE", "1");
  else writeFileSync(join(at.folder, ".amc", "mode.json"), JSON.stringify({ mode: "agent" }));
  expect(list).toThrow("Only a person can open this list.");
});

const row = (number: string, name: string): ChatRow => ({ number, sessionId: `s-${number}`, name, begun: "terminal", ai: null, at: 1, messages: 1, state: "open", away: false });
it("finds a chat by the first letters of its number, its name or some words, and never guesses", () => {
  const rows = [row("3f2a11112", "Garden"), row("3f2a22222", "Garden in winter"), row("b7c1d2e3f", "The March invoice")];
  expect([...shortNumbers(rows).values()]).toEqual(["3f2a1", "3f2a2", "b7c1"]);
  for (const [typed, number] of [["3f2a1", "3f2a11112"], ["b7", "b7c1d2e3f"], ["garden", "3f2a11112"], ["invoice march", "b7c1d2e3f"], ["s-3f2a22222", "3f2a22222"]])
    expect(chatBy(rows, typed!).number).toBe(number);
  expect(() => chatBy(rows, "3f2")).toThrow("Two chats begin with 3f2. Type more letters.");
  expect(() => chatBy(rows, "gard")).toThrow("Two chats have this name or these words. Type the letters of one: 3f2a1, 3f2a2");
  for (const typed of ["", "zzz", "holiday"]) expect(() => chatBy(rows, typed)).toThrow("No chat begins with these letters or has this name. To see your chats, type: amc sessions list");
  expect(chatsNamed(rows, "WINTER garden").map(({ number }) => number)).toEqual(["3f2a22222"]);
});

it.each([["Find tomatoes", "Goal: Find tomatoes"], ["", "New chat"]])("names the goal from the first round with %s", (words, title) => {
  const goal = new SessionService(at.folder, openSessionEventStore(at.folder));
  goal.open({ ...identity, sessionId: "my-goal" });
  goal.recordLoopEvent({ kind: "delegation-started", childRunAs: "goal-round", childSessionId: "first-round",
    governedAs: "default", depth: 1, packetId: "goal-round-one" });
  goal.releaseWithoutClosing();
  terminalChat(words ? [words] : [], { sessionId: "first-round" });
  const { rows } = list();
  expect(rows.map(row => row.name)).toEqual([title]);
  if (words) expect(chatBy(rows, "tomatoes").sessionId).toBe("my-goal");
});

it.each(["line", "time", "signature", "file"])("refuses a chat list with a damaged %s", kind => {
  vi.stubEnv("AMC_SESSION_STORE", "jsonl");
  const id = terminalChat(["Private question"]);
  expect(names()).toEqual(["Private question"]);
  const path = join(at.folder, ".amc", "jsonl", "events.jsonl");
  const lines = readFileSync(path, "utf8").trimEnd().split("\n");
  const index = lines.findIndex(line => line.includes(id) && line.includes("user/message"));
  expect(index).not.toBe(-1);
  const row = JSON.parse(lines[index]!) as object;
  lines[index] = kind === "line" ? "{" : JSON.stringify({ ...row, ...(kind === "time" ? { ts: "yesterday" } : { writer_sig: "" }) });
  writeFileSync(path, kind === "file" ? "not a record" : lines.join("\n") + "\n");
  expect(list).toThrow(NoChatList);
});

it("explains where to start when a folder has no AMC workspace", () => {
  const sub = join(at.folder, "plain");
  mkdirSync(sub);
  expect(() => listChats(sub, "default")).toThrow("AMC is not set up in this folder. Go to your workspace, or start here with: amc");
  expect(existsSync(join(sub, ".amc"))).toBe(false);
});

import { nameStays, terminalName } from "../src/session/chatRows.js";

it.each([["another", false], [COMPUTER_ACCOUNT, false], [COMPUTER_ACCOUNT, true]] as const)("the page reads the terminal name for %s with a second account %s", (username, shared) => {
  const me = account(username), id = terminalChat(["First words"]);
  markChats(THIS_COMPUTER, { [id]: { name: "On this computer" } });
  const viewer = shared ? account("colleague", ["OPERATOR"], false) : me;
  expect(terminalName(at.folder, viewer)(id)).toBe(shared ? undefined : "On this computer");
  markChats(me, { [id]: { name: "My title" } });
  expect(terminalName(at.folder, me)(id)).toBe("My title");
});

it("a shared folder explains where terminal names stay only for a terminal chat", () => {
  const me = account(COMPUTER_ACCOUNT);
  account("colleague", ["OPERATOR"], false);
  terminalChat(["A terminal"]); browserChat(me, ["A page"]);
  const rows = list().rows;
  expect(nameStays(at.folder, chatBy(rows, "terminal"))).toContain("only in the terminal");
  expect(nameStays(at.folder, chatBy(rows, "page"))).toBe("");
});

it.each(["first words", "given name", "empty parent", "deleted parent", "note alone", "record of the note alone"])("the terminal and the picker agree through two short forms (%s)", async kind => {
  const { recordHandoffNote } = await import("../src/session/handoffNote.js");
  const { namedChats } = await import("../src/setup/nativeInteractiveNavigation.js");
  const first = terminalChat(kind === "empty parent" ? [] : ["Grow beans"], { closed: kind === "deleted parent" });
  if (kind === "given name") {
    const chats = list();
    renameChat(at.folder, chats, chatBy(chats.rows, first), "Garden");
  }
  function next(parent: string, id: string, text?: string): void {
    const session = new SessionService(at.folder, openSessionEventStore(at.folder));
    session.open({ ...identity, sessionId: id, parent: { sessionId: parent, finalEventHash: "a".repeat(64), seq: 1 } });
    session.startTurn({ trigger: "user" });
    if (text === undefined && kind === "record of the note alone") {
      session.recordProjectedEvidence({ eventType: "audit", payload: "{}", meta: { auditType: "HANDOFF_NOTE_ATTACHED", parentSessionId: parent } });
    } else recordHandoffNote(session, "A short form", parent);
    if (text !== undefined) session.recordUserMessage(text);
    session.endTurn({ reason: "complete" });
    session.sealTurn();
    session.releaseWithoutClosing();
  }
  next(first, "next-one", "Water them");
  next("next-one", "next-two", kind === "note alone" || kind === "record of the note alone" ? undefined : "Pick them");
  if (kind === "deleted parent") {
    const { deleteChatWords } = await import("../src/studio/nativeTaskDelete.js");
    const { NativeTaskDescriptors } = await import("../src/studio/nativeTaskDescriptors.js");
    expect(chatBy(list().rows, "next-two").name).toBe("Grow beans");
    await deleteChatWords(at.folder, { number: first, agentId: "default", sessionId: first, earlier: [] },
      { account: THIS_COMPUTER, descriptors: new NativeTaskDescriptors(at.folder) });
    expect(list().rows.some(row => row.number === first)).toBe(false);
  }
  const expected = kind === "given name" ? "Garden" : kind === "empty parent" || kind === "deleted parent" ? "Water them" : "Grow beans";
  for (const number of ["next-one", "next-two"]) {
    expect(list().rows.find(row => row.number === number)?.name).toBe(expected);
    expect(namedChats(at.folder, "default").find(row => row.chat.sessionId === number)?.name).toBe(expected);
  }
});

it("two rounds of a goal give one name from the first question and no extra chats in the picker", async () => {
  const { namedChats } = await import("../src/setup/nativeInteractiveNavigation.js");
  const goal = new SessionService(at.folder, openSessionEventStore(at.folder));
  goal.open({ ...identity, sessionId: "my-goal" });
  for (const round of ["one", "two"]) {
    goal.recordLoopEvent({ kind: "delegation-started", childRunAs: "goal-round", childSessionId: round,
      governedAs: "default", depth: 1, packetId: "goal-round-" + round });
  }
  goal.releaseWithoutClosing();
  terminalChat(["Find tomatoes"], { sessionId: "one" });
  terminalChat(["Compare prices"], { sessionId: "two" });
  expect(list().rows).toMatchObject([{ name: "Goal: Find tomatoes", sessionId: "my-goal" }]);
  expect(namedChats(at.folder, "default")).toEqual([]);
});
