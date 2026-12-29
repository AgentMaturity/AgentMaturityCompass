import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { registerLateStageCliCommands } from "../src/cli-late-stage-commands.js";
import { withContinuityChatOptions } from "../src/cli/agentLoopContinuityOptions.js";
import { recordNamed, registerSessionListCommands } from "../src/cli-session-list-commands.js";
import { registerToldCommands } from "../src/cli-told-commands.js";
import { openSessionEventStore } from "../src/persistence/openSessionEventStore.js";
import { SessionHistoryRefused } from "../src/session/sessionHistoryReader.js";
import { SessionService } from "../src/session/sessionService.js";
import { lockVault } from "../src/vault/vault.js";
import { chatMarks, markChats } from "../src/studio/nativeTaskLocalData.js";
import { account, at, browserChat, COMPUTER_ACCOUNT, identity, ownFolder, terminalChat } from "./helpers/keptChats.js";

const { chat, record } = vi.hoisted(() => ({ chat: vi.fn(), record: { grows: 0 } }));
vi.mock("../src/setup/nativeInteractiveSession.js", async original => ({ ...await original<typeof import("../src/setup/nativeInteractiveSession.js")>(), runNativeInteractiveSession: chat }));
// So often somebody else writes while AMC reads.
vi.mock("../src/session/chatRows.js", async original => {
  const real = await original<typeof import("../src/session/chatRows.js")>();
  return { ...real, listChats: (...given: Parameters<typeof real.listChats>) => {
    if (record.grows > 0) { record.grows -= 1; throw new SessionHistoryRefused("CHANGED", "History or trust changed during loading; quiesce writers and explicitly load a new snapshot."); }
    return real.listChats(...given);
  } };
});

ownFolder();
const before = process.cwd();
beforeEach(() => { process.chdir(at.folder); });
afterEach(() => { process.chdir(before); process.exitCode = undefined; record.grows = 0; });

let answer = "";
const started: (readonly string[])[] = [];
/** One command as a person types it: what it says, and what it starts. */
async function amc(...args: string[]): Promise<{ readonly out: string; readonly failed: boolean; readonly starts: readonly (readonly string[])[] }> {
  const said: string[] = [], keep = (...line: unknown[]): void => { said.push(line.join(" ")); };
  vi.spyOn(console, "log").mockImplementation(keep); vi.spyOn(console, "error").mockImplementation(keep);
  vi.spyOn(process.stdout, "write").mockImplementation(text => { said.push(String(text).trimEnd()); return true; });
  started.length = 0; process.exitCode = undefined;
  const program = new Command().exitOverride();
  registerSessionListCommands(program.command("session"), async command => { started.push(command); return 0; }, async () => answer);
  registerToldCommands(program);
  registerLateStageCliCommands({ program, activeAgent: () => undefined, demo: program.command("demo"), dashboard: program.command("dashboard"),
    watch: program.command("watch"), monitor: program.command("monitor"), integrations: program.command("integrations"), openExternalUrl: () => false });
  try { await program.parseAsync(args, { from: "user" }); } catch (error) { said.push((error as Error).message); process.exitCode = 1; }
  finally { vi.mocked(console.log).mockRestore(); vi.mocked(console.error).mockRestore(); vi.mocked(process.stdout.write).mockRestore(); }
  return { out: said.join("\n"), failed: process.exitCode === 1, starts: [...started] };
}

it("lists chats by name, finds them by words, and gives a program the same", async () => {
  const me = account(COMPUTER_ACCOUNT), invoice = terminalChat(["Write the March invoice"]), { taskId, sessionId } = browserChat(me, ["How do I water tomatoes?", "And in winter?"]);
  expect(recordNamed(at.folder, invoice)).toBe(invoice);
  expect(recordNamed(at.folder, "tomatoes")).toBe(sessionId);
  expect(recordNamed(at.folder, "missing chat")).toBe("missing chat");
  const { out } = await amc("sessions", "list");
  expect(out).toMatch(new RegExp(`${taskId.slice(0, 4)}  How do I water tomatoes\\? · \\d+ \\w+,? \\d\\d:\\d\\d · 2 messages · anthropic claude-opus-5-6 · begun in the browser\\n +${invoice.slice(0, 4)}  Write the March invoice · .* · 1 message\\n`));
  expect(out).toContain("Activity from other programs:");
  const found = await amc("sessions", "list", "INVOICE", "write");
  expect(found.out).toContain("Write the March invoice");
  expect(found.out).not.toMatch(/tomatoes|other programs/);
  expect((await amc("sessions", "list", "holiday")).out).toContain("No chat has these words in its name.");
  expect((await amc("sessions", "list", "--full")).out).toContain(`${sessionId}  How do I`);
  expect((await amc("sessions", "list", "--limit", "1")).out).toContain("1 more. To see them, type: amc sessions list --limit 2");
  expect(JSON.parse((await amc("sessions", "list", "tomatoes", "--json")).out)).toEqual([expect.objectContaining({ number: taskId, name: "How do I water tomatoes?", begun: "browser", messages: 2 })]);
  expect(JSON.parse((await amc("sessions", "list", "--chats", "--json")).out)).toHaveLength(2);
});

it("amc chat and amc told take a chat by the letters in front of it in the list", async () => {
  const mine = terminalChat(["Write the March invoice"]), theirs = terminalChat(["Another agent"], { agentId: "helper" });
  terminalChat(["One"], { sessionId: "twin-1" }); terminalChat(["Two"], { sessionId: "twin-2" });
  const typed = async (...words: string[]): Promise<unknown> => {
    chat.mockClear();
    const program = new Command().exitOverride();
    registerAgentCommands(program);
    await program.parseAsync(["chat", ...words], { from: "user" });
    return chat.mock.calls[0]?.[0];
  };
  expect(await typed("--session", mine.slice(0, 4), "Go on")).toMatchObject({ session: mine, question: "Go on" });
  expect(await typed("--fork-from", mine.slice(0, 4))).toMatchObject({ forkFrom: mine });
  expect(await typed("--agent", "helper", "--session", theirs.slice(0, 4))).toMatchObject({ session: theirs });
  expect(await typed("--session", "zzzz"), "the chat says that it does not know it").toMatchObject({ session: "zzzz" });
  await expect(typed("--session", "twin")).rejects.toThrow("Two chats begin with twin. Type more letters.");
  expect((await amc("told", mine.slice(0, 4))).out).toBe("AMC asked no AI for this question.");
  expect((await amc("told", "zzzz")).out).toContain("AMC does not find this chat.");
});

it("reads the list again while an answer is being written, and in the end says so in plain words", async () => {
  const mine = terminalChat(["Write the March invoice"]);
  record.grows = 2;
  expect((await amc("sessions", "list")).out).toContain("Write the March invoice");
  record.grows = 1;
  expect((await amc("session", "open", mine.slice(0, 4))).starts).toEqual([["chat", "--agent", "default", "--session", mine]]);
  for (const words of [["sessions", "list"], ["session", "open", mine]]) {
    record.grows = 99;
    expect(await amc(...words)).toMatchObject({ failed: true, starts: [], out: "Something was recorded while AMC read. Try this command again." });
  }
  record.grows = 99;
  expect((await amc("sessions", "list", "--chats", "--json")).out, "a program gets the exact reason").toContain("CHANGED: ");
});

it("puts a chat away, shows it on request, and brings it back", async () => {
  const id = terminalChat(["Write the March invoice"]); terminalChat(["Something else"]);
  expect((await amc("session", "project", id, "Finance")).out).toContain("belongs to “Finance”");
  expect((await amc("session", "project", id, "")).out).toContain("This chat has no project now");
  expect(await amc("session", "away", "invoice")).toMatchObject({ failed: false, out: `Put away: “Write the March invoice”. Its next message brings it back, or type: amc session back ${id.slice(0, 4)}` });
  const { out } = await amc("sessions", "list");
  expect(out).not.toContain("invoice");
  expect(out).toContain("Put away: 1. To see them, type: amc sessions list --away");
  expect((await amc("sessions", "list", "--away")).out).toMatch(/Write the March invoice .* put away/);
  expect(await amc("session", "back", id.slice(0, 4))).toMatchObject({ failed: false, out: "Back in the list: “Write the March invoice”" });
  expect((await amc("sessions", "list")).out).toContain("invoice");
});

it("puts away what nobody used for some days, but no pinned chat, and asks for one or the other", async () => {
  const me = account(COMPUTER_ACCOUNT), [invoice, tax] = [terminalChat(["Write the March invoice"]), terminalChat(["What the tax office wants"])], { taskId } = browserChat(me, ["How do I water tomatoes?", "And in winter?"]);
  markChats(me, { [tax]: { pinned: true } });
  expect((await amc("session", "away", "--older-than", "90d")).out).toBe("No chat in the list is older than 90 days.");
  vi.useFakeTimers({ now: Date.now() + 91 * 86_400_000, toFake: ["Date"] });
  try {
    expect(await amc("session", "away", "--older-than", "90d")).toMatchObject({ failed: false, out: "Put away: 2 chats. To see them, type: amc sessions list --away" });
    expect(chatMarks(me).marks).toEqual({ [tax]: { pinned: true }, [invoice]: { away: 1 }, [taskId]: { away: 2 } });
    for (const wrong of [["session", "away"], ["session", "away", "tax", "--older-than", "9"], ["session", "away", "--older-than", "a while"]]) expect(await amc(...wrong)).toMatchObject({ failed: true });
  } finally { vi.useRealTimers(); }
});

it("renames a chat of the browser also when the vault was locked, and shows control letters in a name as text", async () => {
  const me = account(COMPUTER_ACCOUNT); browserChat(me, ["How do I water\u001b[2J tomatoes?"]);
  expect((await amc("sessions", "list")).out).not.toContain("\u001b[2J");
  lockVault(at.folder);
  expect(await amc("session", "rename", "tomatoes", "Garden")).toMatchObject({ failed: false, out: "The chat is now called: “Garden”" });
  expect((await amc("sessions", "list")).out).toContain("Garden");
  expect(await amc("session", "rename", "Garden", "a\u001bb")).toMatchObject({ failed: true, out: expect.stringContaining("A name has 1 to 80 characters on one line.") });
});

it("goes on with a chat of the terminal, and with a copy of one from the browser or of a closed one", async () => {
  const me = account(COMPUTER_ACCOUNT), closed = terminalChat(["Old work"], { closed: true }), mine = terminalChat(["Write the March invoice"]);
  const web = browserChat(me, ["How do I water tomatoes?"]);
  expect((await amc("session", "open", "invoice")).starts).toEqual([["chat", "--agent", "default", "--session", mine]]);
  const copied = await amc("session", "open", web.sessionId);
  expect(copied.out).toContain("This chat was begun in the browser. Going on makes a copy of it here. The chat in the browser stays as it is.");
  expect(copied.starts).toEqual([["chat", "--agent", "default", "--fork-from", web.sessionId, "--as-begun", "--provider", "anthropic", "--model", "claude-opus-5-6"]]);
  expect(await amc("session", "open", "old work")).toMatchObject({ starts: [["chat", "--agent", "default", "--fork-from", closed, "--as-begun"]], out: expect.stringContaining("This chat is finished. Going on makes a copy of it here. The old chat stays as it is.") });
});

it("says why it cannot go on with a chat, and starts nothing", async () => {
  const me = account(COMPUTER_ACCOUNT), session = new SessionService(at.folder, openSessionEventStore(at.folder));
  session.open(identity); session.startTurn({ trigger: "user" }); session.recordUserMessage("Read the long file"); session.startStep();
  session.recordToolCall({ toolCallId: "read-1", toolName: "read", dispatch: "native", parentToken: null, args: "{}" });
  session.recordToolResult({ toolCallId: "read-1", outcome: "OK", exitCode: 0, timedOut: false, denied: false, content: "x".repeat(40_000) });
  // Of a very long result the copy has the short form, so it is no reason to refuse. An answer of Gemini is one.
  session.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Read.", stopReason: "end_turn", gemini: { version: 1, responseId: "one", partIndex: 0, partJson: '{"text":"Read."}', headerEventId: "header" } });
  session.endStep({ stopReason: "end_turn", usage: null }); session.endTurn({ reason: "complete" }); session.sealTurn(); session.releaseWithoutClosing();
  browserChat(me, ["Another"], { more: { sessionId: session.sessionId! } });
  const refused = await amc("session", "open", "long file");
  expect(refused).toMatchObject({ failed: true, starts: [], out: expect.stringMatching(/an answer of an AI whose chats AMC cannot copy.* Go on with it in the browser\.$/) });
  const live = new SessionService(at.folder, openSessionEventStore(at.folder)); live.open(identity); live.startTurn({ trigger: "user" }); live.recordUserMessage("Being written");
  live.startStep();
  live.recordAssistantBlock({ blockIndex: 0, blockKind: "text", content: "Finished.", stopReason: "end_turn" });
  live.endStep({ stopReason: "end_turn", usage: null });
  live.endTurn({ reason: "complete" }); live.sealTurn();
  try {
    answer = "";
    expect(await amc("session", "open", "being written")).toMatchObject({ failed: false, starts: [],
      out: "Being written\nThis chat is open in another window. Close it there, or go on in a copy of it here.\nNo chat was opened." });
    answer = "y";
    const copied = await amc("session", "open", "being written");
    expect(copied.starts).toEqual([["chat", "--agent", "default", "--fork-from", live.sessionId, "--as-begun"]]);
    const command = withContinuityChatOptions(new Command().exitOverride().option("--agent <id>").option("--fork-from <id>"));
    await command.parseAsync(copied.starts[0]!.slice(1), { from: "user" });
    expect(command.opts()).toMatchObject({ asBegun: true, forkFrom: live.sessionId });
  }
  finally { answer = ""; live.releaseWithoutClosing(); }
  expect(await amc("session", "open", "zzzz")).toMatchObject({ failed: true, out: "No chat begins with these letters or has this name. To see your chats, type: amc sessions list" });
});

it("tells an account that does not fit why chats are missing", async () => {
  browserChat(account("asha"), ["Asha's question"]);
  const { out } = await amc("sessions", "list");
  expect(out).toContain("The chats of the browser belong to another account.");
  expect(out).not.toContain("Asha's question");
});

it("answers an agent process with a refusal only", async () => {
  terminalChat(["Private"]);
  writeFileSync(join(at.folder, ".amc", "mode.json"), JSON.stringify({ mode: "agent" }));
  for (const args of [["sessions", "list"], ["sessions", "list", "Private", "--json"], ["session", "open", "Private"], ["session", "rename", "Private", "x"], ["session", "away", "Private"]]) {
    const { out, failed, starts } = await amc(...args);
    expect({ failed, starts }).toEqual({ failed: true, starts: [] });
    expect(out).toBe("Only a person can open this list.");
  }
});

it("finds the chats in which words were said, in the browser and in the terminal", async () => {
  const me = account(COMPUTER_ACCOUNT), { taskId } = browserChat(me, [{ asked: "What shall I plant?", answered: "Plant basil beside the tomatoes." }]), id = terminalChat(["Write the March invoice", "Add the tomatoes"]);
  const { out, failed } = await amc("session", "find", "the", "TOMATOES");
  expect(failed).toBe(false);
  expect(out).toMatch(new RegExp(`^ *${id.slice(0, 4)}  Write the March invoice .*\\n +Add the tomatoes\\n *${taskId.slice(0, 4)}  What shall I plant\\? .*\\n +Plant basil beside the tomatoes\\.\\nGo on with a chat: amc session open <number>$`));
  expect((await amc("session", "find", "holiday")).out).toBe("These words were not said in your chats. To look in the names, type: amc sessions list <words>");
  expect(await amc("session", "find", "x")).toMatchObject({ failed: true, out: expect.stringContaining("Type at least 2 letters.") });
  vi.stubEnv("CLAUDECODE", "1");
  expect(await amc("session", "find", "tomatoes")).toMatchObject({ failed: true, out: expect.stringContaining("Only a person can open this list.") });
});

it("deletes a chat of the terminal after a yes, and says what it cannot delete", async () => {
  const me = account(COMPUTER_ACCOUNT); browserChat(me, ["How do I water tomatoes?"]);
  terminalChat(["Write the March invoice"]);
  answer = "";
  const no = await amc("session", "delete", "invoice");
  expect(no).toMatchObject({ failed: false, out: expect.stringMatching(/^Delete “Write the March invoice”\? Its words go from this computer .*\nAMC deleted nothing\.$/) });
  answer = "yes";
  expect(await amc("session", "delete", "tomatoes")).toMatchObject({ failed: true, out: expect.stringContaining("begun in the browser and is not closed") });
  expect(await amc("session", "delete", "invoice")).toMatchObject({ failed: false, out: expect.stringMatching(/The chat is deleted\. AMC signed a note of it, without the words\.$/) });
  const { out } = await amc("sessions", "list");
  expect(out).toContain("How do I water tomatoes?");
  expect(out).not.toMatch(/invoice|were removed/);
}, 60_000);

it.each(["browser", "terminal"])("session rename explains where a %s name is kept in a shared folder", async kind => {
  const me = account(COMPUTER_ACCOUNT);
  account("another", ["OPERATOR"], false);
  if (kind === "browser") browserChat(me, ["Garden seeds"]);
  else terminalChat(["Garden seeds"]);
  const result = await amc("session", "rename", "Garden seeds", "Planting");
  expect(result.failed).toBe(false);
  expect(result.out).toContain("Planting");
  expect(result.out.includes("stand only in the terminal")).toBe(kind === "terminal");
});

it("the list labels each locked row and gives one explanation", async () => {
  const rows = await import("../src/session/chatRows.js");
  const { UNREADABLE } = await import("../src/studio/nativeTaskNames.js");
  terminalChat(["Seeds for May"]);
  terminalChat(["Water in June"]);
  const list = rows.listChats(at.folder, "default");
  const read = vi.spyOn(rows, "listChats").mockReturnValue({ ...list, notes: [rows.LOCKED], rows: list.rows.map(row => ({ ...row, name: UNREADABLE })) });
  try {
    const { out } = await amc("sessions", "list");
    expect(out).not.toMatch(/Seeds for May|Water in June/);
    expect(out.match(/The words of these chats are locked/g)).toHaveLength(1);
    expect(out.split("\n").filter(line => line.includes("locked") && !line.includes("passphrase"))).toHaveLength(2);
  } finally { read.mockRestore(); }
});
