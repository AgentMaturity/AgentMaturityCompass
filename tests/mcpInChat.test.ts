/** The tool programs that are on in a folder come along into each new chat of the terminal, without a word typed for it. */
import { join, resolve } from "node:path";
import { rmSync } from "node:fs";
import { Command } from "commander";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("../src/setup/nativeInteractiveCommandAudit.js", () => ({ runNativeInteractiveCommand: async (_input: unknown, run: () => Promise<unknown>) => run() }));
vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
// Only AMC's own commands end at once. The tool programs really start when they are added.
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>(), quiet = (await import("./helpers/terminalChat.js")).silentAi(real) as typeof real;
  return { ...real, spawn: (command: string, args: string[], options: object) => (args.includes(resolve(process.argv[1]!)) ? quiet : real).spawn(command, args, options) };
});

import { registerAgentCommands } from "../src/cli-agent-commands.js";
import { chatWithoutMcp } from "../src/mcp/mcpForChat.js";
import { runtimeFirewallPolicyPath } from "../src/runtime/firewall.js";
import { loadChatSettings } from "../src/setup/nativeChatInput.js";
import { runNativeInteractiveSession, type NativeChatOptions } from "../src/setup/nativeInteractiveSession.js";
import { SessionService } from "../src/session/sessionService.js";
import { initWorkspace } from "../src/workspace.js";
import { mcpFolders } from "./helpers/mcpFolder.js";
import { asTerminal, flagIn, talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let f: ReturnType<typeof mcpFolders>, folder: string;
beforeEach(async () => {
  f = mcpFolders(); folder = f.folder("chat"); trustFolderForTest(folder);
  await f.add(folder, "notes"); await f.add(folder, "db");
});
afterEach(() => { f.end(); });
const PLAIN = { provider: "ollama", model: "a-model", tools: undefined, approvalMode: undefined } as unknown as Partial<NativeChatOptions>;
const chat = (lines: readonly string[], more: Partial<NativeChatOptions> = {}, project = folder) => talk(runNativeInteractiveSession, { project, home: f.home }, lines, { ...PLAIN, ...more });
const file = (id: string) => join(f.home, "mcp", `${id}.json`);
const servers = (argv: readonly string[]) => argv.flatMap((part, at) => part === "--mcp-config" ? [argv[at + 1]] : []);

test("a plain chat starts with them, keeps them, and goes on with exactly these", async () => {
  const first = await chat(["one", "two"]);
  expect(first.problems).toEqual([]);
  expect(first.runs.map(servers)).toEqual([[file("db"), file("notes")], [file("db"), file("notes")]]);
  expect(flagIn(first, "--approval-mode")).toEqual(["default", "default"]);
  expect(first.said).toContain("Tool programs in this chat: db, notes.");
  const session = flagIn(first, "--session")[1]!;
  expect(loadChatSettings(folder, session, f.home)?.servers?.map(({ name }) => name)).toEqual(["user:db", "user:notes"]);
  // The line to go on does not name them, because the chat knows them.
  expect(first.said).not.toMatch(/Go on in this folder:[^\n]*--mcp-config/);

  const writer = new SessionService(folder);
  writer.open({ sessionId: session, agentId: "default", harnessVersion: "fixture", compositionDigest: "chat", policyDigest: "chat" });
  writer.startTurn({ trigger: "user" });
  writer.recordUserMessage("two");
  writer.endTurn({ reason: "complete" }); writer.sealTurn(); writer.releaseWithoutClosing();
  await f.amc(folder, "off", "db");
  const on = await chat(["on", "/plan", "plan"], { session });
  expect([on.runs.map(servers), flagIn(on, "--session")]).toEqual([[[file("db"), file("notes")], [file("db"), file("notes")]], [session, session]]);
  // A new chat takes today's list, or none, or first of all the ones that are named for it.
  expect((await chat(["new"])).runs.map(servers)).toEqual([[file("notes")]]);
  expect((await chat(["one"], { mcp: false })).runs.map(servers)).toEqual([[]]);
  expect((await chat(["one"], { mcp: ["db"], approvalMode: "default" })).runs.map(servers)).toEqual([[file("db"), file("notes")]]);
}, 120_000);

test("the typed switch reaches the chat, and beside a named server it is refused in either order", () => {
  const typed = (...argv: string[]) => {
    const program = new Command(); registerAgentCommands(program);
    const command = program.commands.find(entry => entry.name() === "agent-loop")!.commands.find(entry => entry.name() === "chat")!;
    command.exitOverride().configureOutput({ writeErr: () => undefined }).parseOptions(argv);
    return command.opts<{ mcp?: string[] | false }>().mcp;
  };
  expect([typed(), typed("--no-mcp"), typed("--mcp", "db", "--mcp", "notes")]).toEqual([undefined, false, ["db", "notes"]]);
  for (const argv of [["--no-mcp", "--mcp", "db"], ["--mcp", "db", "--no-mcp"]]) expect(() => typed(...argv)).toThrow("--mcp and --no-mcp cannot be combined.");
});

test("a chat whose server is gone goes on in a copy", async () => {
  const first = await chat(["one", "two"]), session = flagIn(first, "--session")[1]!;
  rmSync(file("db"));
  const on = await chat(["on"], { session });
  expect(on.runs.map(argv => [argv[argv.indexOf("--fork-from") + 1], argv.includes("--session"), servers(argv)])).toEqual([[session, false, [file("notes")]]]);
  expect(on.said).toContain("This chat began with other tool programs, so it goes on in a copy.");
}, 120_000);

test("a chat that cannot take them starts without them and says why in one line", async () => {
  const cases: readonly (readonly [Partial<NativeChatOptions>, string])[] = [
    [{ approvalMode: "plan" }, "Tool programs stay out while the AI only plans."],
    [{ tools: "none" }, "Tool programs stay out of a chat without the tools of this folder."],
    [{ tools: "workspace" }, "Tool programs stay out of a chat that asks nobody. Start it with --approval-mode default"]
  ];
  for (const [more, why] of cases) {
    const said = await chat(["one"], more);
    expect(said.problems, why).toEqual([]);
    expect(said.runs.map(servers), why).toEqual([[]]);
    expect(said.said.split(why), why).toHaveLength(2);
  }
  expect(chatWithoutMcp({ tools: "workspace", toolsTyped: false, fixedTools: true, onlyPlans: false, asks: true })).toBe("This preset has its own list of tools, so tool programs stay out.");
  // Without the working rules a chat has no tools here. In a folder where nothing is on, nobody hears of tool programs.
  rmSync(runtimeFirewallPolicyPath(folder));
  const unready = await chat(["one"]);
  expect([unready.problems, unready.runs.map(servers)]).toEqual([[], [[]]]);
  expect(unready.said).toContain("Tool programs need a folder that is set up: amc init --coding");
  const bare = f.temp("bare"); initWorkspace({ workspacePath: bare, agentId: "default", trustBoundaryMode: "isolated" }); trustFolderForTest(bare);
  expect((await chat(["one"], {}, bare)).said).not.toContain("Tool programs");
}, 120_000);

test("a needed one that is not allowed any more ends the start before the first question", async () => {
  await f.amc(folder, "on", "db", "--must");
  rmSync(file("db"));
  const { runs, problems } = await chat(["one"]);
  expect(runs).toEqual([]);
  expect(problems).toEqual([expect.stringContaining("you said that the chat needs it. Go on without it: amc mcp off user:db"), "failed"]);
}, 120_000);
