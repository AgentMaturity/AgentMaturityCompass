/** `/mcp` in the terminal chat: see, try and switch the tool programs without leaving the chat. */
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../src/setup/nativeInteractiveCommandAudit.js", () => ({ runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
// Only AMC's own commands end at once. The tool programs really start.
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>(), quiet = (await import("./helpers/terminalChat.js")).silentAi(real) as typeof real;
  return { ...real, spawn: (command: string, args: string[], options: object) => (args.includes(resolve(process.argv[1]!)) ? quiet : real).spawn(command, args, options) };
});

import { mcpInUse } from "../src/mcp/mcpUse.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { mcp } from "../src/setup/chat-commands/mcp.js";
import type { ChatCommandView } from "../src/setup/chat-commands/command.js";
import { answerAtTerminal } from "./helpers/terminalAnswers.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { practiceService } from "./helpers/practiceService.js";
import { asTerminal, talk, type Talk } from "./helpers/terminalChat.js";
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
