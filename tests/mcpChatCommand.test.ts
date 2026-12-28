/** `/mcp` in the terminal chat: see, try and switch the tool programs without leaving the chat. */
import { canonicalize } from "../src/utils/json.js";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../src/setup/nativeInteractiveCommandAudit.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/setup/nativeInteractiveCommandAudit.js")>(), runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
// Only AMC's own commands end at once. The tool programs really start.
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>(), quiet = (await import("./helpers/terminalChat.js")).silentAi(real) as typeof real;
  return { ...real, spawn: (command: string, args: string[], options: object) => (args.includes(resolve(process.argv[1]!)) ? quiet : real).spawn(command, args, options) };
});

import { seedChat } from "./helpers/recordedChat.js";
import { chatExtras } from "../src/setup/nativeChatExtras.js";
import { mcpInUse } from "../src/mcp/mcpUse.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { mcp } from "../src/setup/chat-commands/mcp.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { answerAtTerminal } from "./helpers/terminalAnswers.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { practiceService } from "./helpers/practiceService.js";
import { amcPrints, asTerminal, talk, type Talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let f: ReturnType<typeof mcpFolders>, folder: string;
beforeEach(async () => {
  f = mcpFolders(); folder = f.folder("command"); trustFolderForTest(folder);
  await f.add(folder, "notes"); await f.add(folder, "db");
});
afterEach(() => { f.end(); });
const chat = (lines: readonly string[], more: Partial<NativeChatOptions> = {}, project = folder) =>
  talk(runNativeInteractiveSession, { project, home: f.home }, lines, { provider: "ollama", model: "a-model", tools: undefined, approvalMode: undefined, ...more } as unknown as Partial<NativeChatOptions>);
const names = (argv: readonly string[]) => argv.flatMap((part, at) => part === "--mcp-config" ? [argv[at + 1]!.split("/").at(-1)!.replace(".json", "")] : []);
/** Which programs each question brought, and whether it went on in the same chat or in a copy of which one. */
const went = ({ runs }: Talk) => runs.map(argv => [names(argv).join(" "), ...["--session", "--fork-from"].flatMap(flag => argv.includes(flag) ? [flag, argv[argv.indexOf(flag) + 1]] : [])]);
const COPY = "Your next question goes on in a copy of this chat";

test("a person sees them, switches one off and on again, and each time the chat goes on in a copy", async () => {
  const said = await chat(["/mcp", "one", "/mcp off notes", "/mcp", "two", "three", "/mcp on notes", "/mcp on notes", "four"]);
  expect(said.problems).toEqual([]);
  expect(said.said).toContain("db · only for you · in this chat · 1 tool notes · only for you · in this chat · 1 tool");
  expect(said.said).toContain("notes is off in this folder. Your yes to its tools stays. On again: /mcp on notes");
  expect(said.said).toContain("notes · only for you · not in this chat · 1 tool · /mcp on notes");
  expect(said.said.split(COPY)).toHaveLength(3);
  expect(said.said).toContain("It is in this chat already.");
  const [first, second] = went(said).map(([, , session]) => session).filter(Boolean);
  expect(went(said)).toEqual([["db notes"], ["db", "--fork-from", first], ["db", "--session", second], ["db notes", "--fork-from", second]]);
  expect(mcpInUse(folder, f.home)).toEqual({ "user:db": "on", "user:notes": "on" });
  expect(f.rows(folder).rows.map(({ status }) => status).slice(-2)).toEqual(["switched-off", "switched-on"]);
}, 120_000);

test("before the first answer there is nothing to copy, and /fork cancel gives a chat its tool programs back", async () => {
  seedChat(folder, "session-1", "one", "OK", { provider: "ollama", model: "a-model" });
  const early = await chat(["/mcp off db", "one", "/mcp off notes", "/fork cancel", "two"]);
  expect(early.problems).toEqual([]);
  const [first, second] = went(early);
  expect([first, second]).toEqual([["notes"], ["notes", "--session", second![2]]]);
  expect(early.said.split(COPY)).toHaveLength(2);
  expect(mcpInUse(folder, f.home)).toEqual({});
}, 120_000);

test("a try starts the program and says what is wrong in the words of a chat", async () => {
  writeFileSync(join(folder, "db.broken"), "");
  const said = await chat(["/mcp test notes", "/mcp test db", "/mcp details"]);
  expect(said.problems).toEqual([]);
  expect(said.said).toMatch(/notes works · 1 tool · \d/);
  expect(said.said).toContain("db did not start: Error: the file with the notes is gone");
  expect(said.said).toContain("No MCP mount receipt has been received");
}, 120_000);

test("no yes is given in a chat, a wrong name shows the right ones, and nothing changes", async () => {
  await f.amc(folder, "add", "new", "--yes", "--", "node", "program.cjs", "new");
  writeFileSync(join(folder, "tools.json"), JSON.stringify(["add_note", "delete_note"]));
  const other = f.folder("other"); trustFolderForTest(other);
  const said = await chat(["/mcp", "/mcp on notes", "/mcp login notes", "/mcp off nots", "/mcp of notes", "/mcp test", "/mcp test toString", "one"], {}, other);
  const yes = "Allowing tools changes the rules of this folder. Leave the chat, then: amc mcp review notes";
  expect(said.said).toContain("notes · only for you · not allowed in this folder yet. Leave the chat, then: amc mcp review notes");
  expect(said.problems).toEqual([expect.stringContaining(yes), "notes is a program on this computer. It has no sign-in in AMC.",
    "No tool program has the name nots. There are: db, new, notes.", expect.stringContaining("Type /mcp, or"), expect.stringContaining("Type /mcp, or"),
    "No tool program has the name toString. There are: db, new, notes."]);
  expect([went(said), mcpInUse(other, f.home)]).toEqual([[[""]], {}]);
  // One that changed since the yes says so when somebody tries it.
  expect((await chat(["/mcp test notes"])).said).toContain("notes changed since your yes: added delete_note. Look again. Allowing tools");
}, 120_000);

test("one that was named for the chat stays, and one whose file is gone can still be switched off", async () => {
  const named = await chat(["/mcp", "/mcp off db", "one"], { mcp: ["db"], approvalMode: "default" });
  expect(named.said).toContain("db · only for you · in this chat, because it was named when the chat began");
  expect(named.said).toContain("db was named when this chat began, so it stays in this chat.");
  expect(went(named)).toEqual([["db notes"]]);
  rmSync(join(f.home, "mcp", "notes.json"));
  const off = await chat(["/mcp off notes"]);
  expect(off.problems).toEqual([]);
  expect(off.said).toContain("notes is off in this folder. It was not in this chat.");
  expect(mcpInUse(folder, f.home)).toEqual({});
}, 120_000);

test("a sign-in starts in the chat: the address, the way back, and Enter stops the wait", async () => {
  const service = await practiceService(), said: string[] = [];
  try {
    const say = f.said.getMockImplementation()!;
    const open = (words: string) => { const address = /^http:\/\/127\.0\.0\.1:\d+\/authorize\S*$/m.exec(words)?.[0]; if (address) void fetch(address).then(answer => answer.text()); };
    f.said.mockImplementation((...words: unknown[]) => { say(...words); open(words.join(" ")); });
    answerAtTerminal(["yes", "yes"]);
    expect((await f.amc(folder, "add", "pages", service.address)).code).toBe(0);
    await f.amc(folder, "logout", "pages");
    let stops = false;
    const view = { workspace: folder, servers: { home: f.home, now: [], named: [] }, say: (line: string) => { said.push(line); }, error: (line: string) => { said.push(line); },
      log: (line: string) => { said.push(line); if (!stops) open(line); },
      question: (_: string, signal?: AbortSignal) => new Promise<string | null>(answer => { if (stops) answer(""); else signal?.addEventListener("abort", () => { answer(null); }); }) } as unknown as ChatCommandView;
    await mcp.run("test pages", view);
    expect(said.at(-1)).toBe("pages wants a sign-in: /mcp login pages");
    await mcp.run("login pages", view);
    expect(said.at(-1)).toBe(`You are signed in to pages (${new URL(service.address).host}). Its tools are the ones you allowed.`);
    stops = true;
    await mcp.run("login pages", view);
    expect(said.at(-1)).toContain("You are not signed in.");
  } finally { await service.close(); }
}, 120_000);

test("switching a personal program on everywhere explains how to add it to this chat", async () => {
  expect((await f.amc(folder, "off", "notes", "--everywhere")).code).toBe(0);
  const result = await chat(["/mcp", "/mcp on user:notes --everywhere", "one", "/mcp on notes", "two"]);
  expect(result.problems).toEqual([]);
  expect(result.said).toContain("off in all folders · /mcp on notes --everywhere");
  expect(result.said).toContain("notes is no longer off in all folders. It is on where it was on before. For this chat: /mcp on notes");
  expect(result.runs.map(names)).toEqual([["db"], ["db", "notes"]]);
}, 120_000);

test("a named program switched off during a chat gives a command that works in that chat", async () => {
  const file = join(f.home, "state/mcp-use/this-computer.json");
  seedChat(folder, "invoice", "Invoice", "Done");
  seedChat(folder, "first", "one", "OK");
  let switched = false;
  amcPrints(argv => {
    if (argv.includes("run") && !switched) {
      switched = true;
      writeFileSync(file, canonicalize({ type: "amc.mcp-use", version: 1, folders: {}, nowhere: ["user:notes"] }));
      return JSON.stringify({ sessionId: "first", driverStatus: "idle", assistantText: ["OK"], endings: [{ reason: "complete" }], validation: { status: "not-requested" } });
    }
    return undefined;
  });
  const more = { mcp: ["notes"], approvalMode: "default", provider: "anthropic", model: "claude-opus-5" } as const;
  const result = await chat(["one", "/model claude-sonnet-4-6", "/effort high", "/resume invoice", "/clear"], { ...more, mcp: [...more.mcp] });
  expect(result.runs).toHaveLength(1);
  expect(result.problems.filter(line => line.includes("/mcp on user:notes --everywhere")), JSON.stringify(result.problems)).toHaveLength(4);
  expect(result.questions).toEqual(["one"]);
  const next = await chat(["three"], { ...more, mcp: [...more.mcp] });
  expect(next.runs).toHaveLength(0);
  expect(next.problems.join(" ")).toContain("amc mcp on user:notes --everywhere");
}, 120_000);

test.each(["off", "unreadable"])("requests, pages and completion start no program while the list says %s", async state => {
  const error = vi.fn(), extras = chatExtras({ workspace: folder, home: f.home, servers: () => ["user:notes"],
    names: () => [], helpers: () => [], say: vi.fn(), error, question: async () => "" });
  if (state === "off") expect((await f.amc(folder, "off", "notes", "--everywhere")).code).toBe(0);
  else writeFileSync(join(f.home, "state/mcp-use/this-computer.json"), "{");
  const log = f.log(folder);
  for (const typed of ["/notes:request", "read @notes:guide"]) {
    expect(await extras.take(typed)).toBeNull();
    expect(error).toHaveBeenLastCalledWith(expect.stringMatching(state === "off" ? /notes is off in all folders.*Nothing was sent/ : /cannot read.*Nothing was sent/));
  }
  const completion = await new Promise(resolve => extras.complete("/notes:", (_, hits) => resolve(hits)));
  expect(completion).toEqual([[], "/notes:"]);
  expect(f.log(folder)).toEqual(log);
}, 120_000);

import * as copies from "../src/toolhub/folderCopy.js";
import * as place from "../src/toolhub/copyPlaces.js";
import * as resultOfCopy from "../src/toolhub/copyResult.js";
import * as chosenCopy from "../src/cli/copyOption.js";
import * as scope from "../src/studio/chatCopyFolder.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { changeSettings } from "../src/settings/settingsStore.js";
import { THIS_COMPUTER } from "../src/you/personalFile.js";
import { initToolsConfig, loadToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { startingToolsConfig } from "../src/setup/startingRules.js";
import { saveChatSettings, type ChatSettings } from "../src/setup/nativeChatInput.js";

function allowCopy(listFromGit = false) {
  clearAgentMarkersForTest();
  const { tools } = startingToolsConfig();
  const programs = loadToolsConfig(folder).tools.allowedTools.filter(tool =>
    tool.context?.kind === "mcp" || (tool.name === "tool_search" && !tools.allowedTools.some(other => other.name === tool.name)));
  initToolsConfig(folder, { tools: { ...tools, allowedTools: [...tools.allowedTools, ...programs] } });
  trustFolderForTest(folder);
  changeSettings(THIS_COMPUTER, { "chat.helpers": true }, { workspace: folder });
  vi.spyOn(scope, "whyNotInCopy").mockReturnValue(null);
  vi.spyOn(copies, "whyNoCopy").mockReturnValue(null);
  vi.spyOn(copies, "copyStands").mockReturnValue(true);
  if (listFromGit) return;
  vi.spyOn(copies, "listCopies").mockResolvedValue([{ name: "notes-copy", branch: "notes-branch", head: "a".repeat(40) }]);
  vi.spyOn(place, "copyTop").mockReturnValue(folder);
  vi.spyOn(chosenCopy, "copyOfChat").mockImplementation((_, id) => id === "invoice" ? undefined : "notes-copy");
  vi.spyOn(resultOfCopy, "onlyInCopy").mockResolvedValue({ open: [], leftOut: [], taken: [], since: [], removeMark: "read" });
  vi.spyOn(resultOfCopy, "removeCopy").mockImplementation(async (_, __, yes) => await yes() ? { branch: "notes-branch", record: "removed" } : null);
}

test("a typed --delegate keeps the chat out of a folder copy", async () => {
  allowCopy();
  try {
    const result = await chat(["/worktree notes-copy"], { tools: "workspace", delegate: true });
    expect(result.problems.join(" ")).toContain("This chat was started with helpers");
    expect(copies.listCopies).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

test.each(["remove", "resume"])("a new chat keeps its copy until %s brings back the folder's helpers and programs", async way => {
  allowCopy();
  try {
    if (way === "resume") {
      seedChat(folder, "invoice", "Invoice", "Done");
      const { mcpForChat } = await import("../src/mcp/mcpForChat.js");
      const { kept } = mcpForChat({ workspace: folder, credentialsHome: f.home, without: null, began: undefined,
        typed: { paths: [], pins: undefined }, approvalClass: "WRITE_HIGH" });
      expect(kept.map(row => row.name)).toEqual(["user:db", "user:notes"]);
      saveChatSettings(folder, "invoice", { tools: "workspace", provider: "ollama", model: "a-model", helpers: "3 5", servers: kept } as ChatSettings, f.home);
    }
    const back = way === "remove" ? ["/worktree remove", "remove"] : ["/resume invoice"];
    const result = await chat(["/worktree notes-copy", "First", "/new", "Second", ...back, "Third"], { tools: "workspace", approvalMode: "default" });
    expect(result.problems).toEqual([]);
    expect(result.questions).toEqual(["First", "Second", "Third"]);
    for (const args of result.runs.slice(0, 2)) {
      expect(args[args.indexOf("--copy") + 1]).toBe("notes-copy");
      expect(args).not.toContain("--delegate");
      expect(names(args)).toEqual([]);
    }
    const next = result.runs[2]!;
    expect(next).not.toContain("--copy");
    expect(next).toContain("--delegate");
    expect(next).toContain("--delegate-scope=READ_ONLY");
    expect(names(next), result.said).toEqual(["db", "notes"]);
  } finally { vi.restoreAllMocks(); }
}, 120_000);

test("a chat whose steps Ollama cannot copy keeps its programs until /clear", async () => {
  seedChat(folder, "session-1", "one", "OK", { provider: "anthropic", result: "done" });
  const result = await chat(["one", "/mcp off db", "two", "/clear", "three"]);
  expect(result.problems).toEqual([]);
  expect(result.said).toContain("This chat keeps its tool programs. To change them, AMC goes on in a copy");
  expect(result.runs.map(names)).toEqual([["db", "notes"], ["db", "notes"], ["notes"]]);
  expect(result.runs[1]).toContain("--session");
  expect(result.runs[1]).not.toContain("--fork-from");
}, 120_000);

test("/worktree lists only copies still in the folder and keeps the chat when the person cancels", async () => {
  const fenced = await import("../src/toolhub/fencedGit.js");
  allowCopy(true);
  try {
    const entry = (name: string) => `worktree ${place.copyTop(folder, name)}\nHEAD ${"a".repeat(40)}\nbranch refs/heads/amc/${name}`;
    for (const name of ["notes10", "notes2"]) mkdirSync(place.copyTop(folder, name), { recursive: true });
    const list = vi.fn<(...args: string[]) => Promise<import("../src/toolhub/fencedGit.js").GitAnswer>>().mockResolvedValue({ code: 0, text: ["notes10", "missing", "notes2"].map(entry).join("\n\n"), problem: "", cut: false });
    vi.spyOn(fenced, "gitIn").mockResolvedValue(list);
    const result = await chat(["/worktree", "", "Stay here"], { tools: "workspace", approvalMode: "default" });
    expect(result.problems).toEqual([]);
    expect(list).toHaveBeenCalledWith("worktree", "list", "--porcelain");
    expect(result.said).toContain("2. notes2, on the branch amc/notes2");
    expect(result.said).toContain("3. notes10, on the branch amc/notes10");
    expect(result.said).not.toContain("amc/missing");
    expect(result.said).toContain("The chat goes on as before.");
    expect(result.runs).toHaveLength(1);
    expect(result.runs[0]).not.toContain("--copy");
    expect(result.runs[0]).toContain("--delegate");
    expect(names(result.runs[0]!)).toEqual(["db", "notes"]);
  } finally { vi.restoreAllMocks(); }
});
