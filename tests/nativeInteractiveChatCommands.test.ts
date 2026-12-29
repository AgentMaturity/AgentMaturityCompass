/** A command of the terminal chat in a file of its own (src/setup/chat-commands): it gets its words, may ask the AI, and says what went wrong. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));
// The answers of this file come from a stand-in, so nobody went back in a record.
vi.mock("../src/setup/nativeChatCopies.js", async original => ({ ...await original<typeof import("../src/setup/nativeChatCopies.js")>(), endsEarlier: () => null }));
const seen = vi.hoisted(() => [] as { readonly words: string; readonly model: string | null; readonly tools: string; readonly sessionId: string | null }[]);
const switches = vi.hoisted(() => [] as (readonly string[])[]);
vi.mock("../src/setup/chat-commands/index.js", async original => {
  const real = await original<typeof import("../src/setup/chat-commands/index.js")>();
  const { CHAT_COMMANDS } = real;
  const mine: typeof CHAT_COMMANDS = [
    { name: "explain", description: "Asks the AI to explain something.", run: async (words, { model, tools, sessionId }) => {
      seen.push({ words, model, tools, sessionId });
      return words === "" ? undefined : `Explain ${words} in one line.`;
    } },
    { name: "twice", also: ["double"], description: "Asks two things.", run: async (words, chat) => {
      switches.push(chat.switches());
      await chat.send(`First ${words}`, ["--max-tokens", "7"]);
      chat.later("Later");
      return `Then ${words}`;
    } },
    { name: "choose", description: "Asks for one of two.", run: async (_, { pick, say }) => { say(`Taken: ${await pick("Which one?", [{ name: "A\u001b[2J", value: 1 }, { name: "B", value: 2 }])}`); } },
    { name: "lock-for-test", description: "Close the vault", run: async (_, { workspace }) => {
      const { lockVault } = await import("../src/vault/vault.js");
      lockVault(workspace);
    } },
    { name: "breaks", description: "Fails.", changes: true, run: async () => { throw new Error("This folder has no such thing."); } }
  ];
  return { ...real, CHAT_COMMANDS: [...CHAT_COMMANDS, ...mine] };
});

import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { readLine } from "../src/setup/chat-commands/find.js";
import { helpLines } from "../src/setup/chat-commands/help.js";
import { CHAT_COMMANDS } from "../src/setup/chat-commands/index.js";
import { openLedger } from "../src/ledger/ledger.js";
import { seedChat } from "./helpers/recordedChat.js";
import { initWorkspace } from "../src/workspace.js";
import { amcPrints, asTerminal, duringAnswer, earlyPrograms, flagIn, talk } from "./helpers/terminalChat.js";
import { clearAgentMarkersForTest } from "./helpers/agentMarkers.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let at: { readonly project: string; readonly home: string };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-chat-commands-")));
  at = { project: join(root, "project"), home: join(root, "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
  seen.length = 0; switches.length = 0;
});
afterEach(() => { rmSync(join(at.project, ".."), { recursive: true, force: true }); vi.unstubAllEnvs(); });
const chat = (...lines: string[]) => talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5" });

test("a command gets the words behind its name, and the text it gives back is the next question", async () => {
  const { questions, problems } = await chat("/explain  a signed record ", "/explain", "Thanks");
  expect(questions).toEqual(["Explain a signed record in one line.", "Thanks"]);
  expect(seen).toEqual([{ words: "a signed record", model: "claude-opus-5", tools: "none", sessionId: null }, { words: "", model: "claude-opus-5", tools: "none", sessionId: "session-1" }]);
  expect(problems).toEqual([]);
}, 60_000);

test("a command that fails says why, and the chat goes on", async () => {
  const { questions, problems } = await chat("/breaks", "Still here?");
  expect(problems).toEqual(["This folder has no such thing.", "failed"]);
  expect(questions).toEqual(["Still here?"]);
}, 60_000);

test("/help shows a short list in groups, /help all every one, and each line fits 60 letters without a long dash", async () => {
  const own = CHAT_COMMANDS.filter(one => !["explain", "twice", "choose", "lock-for-test", "breaks"].includes(one.name));
  const names = (all: boolean) => helpLines(own, all).flatMap(line => /^  \/(\S+)/.exec(line)?.[1] ?? []);
  expect(names(false)).toEqual(["every", "clear", "fork", "resume", "rename", "exit", "model", "style", "mode", "research", "remember", "instructions", "trust", "diff", "rewind", "worktree", "add-dir",
    "help", "status", "copy", "browser", "export", "recap", "verify",
    "amc", "score", "shield", "enforce", "vault", "watch", "comply", "fleet", "passport", "a4", "mcp", "skills", "rules"]);
  expect(names(true).sort()).toEqual(own.map(one => one.name).sort());
  const short = helpLines(own, false), full = helpLines(own, true);
  for (const lines of [short, full]) {
    expect(lines.slice(lines.indexOf("Your chats") + 1, lines.indexOf("The AI"))).toContainEqual(expect.stringMatching(/^  \/every /));
    for (const line of lines) {
      expect(line.length, line).toBeLessThanOrEqual(60);
      expect(line).not.toMatch(/[—–]/);
    }
  }
  const hooks = own.find(one => one.name === "hooks")!;
  const hookLine = full.findIndex(line => line.startsWith("  /hooks "));
  const [first, second] = full.slice(hookLine);
  expect([first, !second?.startsWith("  /") && second].filter(Boolean).join(" ").replace(/\s+/g, " ").trim()).toBe("/hooks " + hooks.description);
  const aliases = full.slice(full.findIndex(line => line.startsWith("Other names:"))).join(" ");
  expect(aliases).toMatch(/^Other names: .*\/loop is \/every.*\/new is \/clear.*\/quit is \/exit/);
  const { said, problems } = await chat("?", "/help all");
  expect(problems).toEqual([]);
  expect(said).toContain("/help all shows every command.");
  expect(said).toContain("/withdraw [id]");
  expect(said).toContain("/explain");
}, 60_000);

test("a command answers to its other names, and a wrong name gets the nearest one", async () => {
  const { said, problems, questions } = await chat("/usage", "/resmue", "/EXIT", "/zzzzzz", " /help", "/Users/me/notes is a path", "/quit", "Never asked");
  expect(said).toContain("No answer came since you opened this chat");
  expect(problems).toEqual(["AMC has no command /resmue. Did you mean /resume?", "AMC has no command /EXIT. Did you mean /exit?",
    "AMC has no command /zzzzzz. /help all shows every command.", "Write the / of a command as the first character. /help shows the commands."]);
  expect(questions).toEqual(["/Users/me/notes is a path"]);
}, 60_000);

test.each(["/inspect", "/verify", "/fork", "/compact", "/bookmark", "/withdraw"])("%s waits for the first question", async line => {
  const { problems, runs } = await chat(line);
  expect(problems).toEqual(["There is no chat yet. Ask something first."]);
  expect(runs).toEqual([]);
}, 60_000);

test("a command can ask the AI with switches of its own, leave a question for later and write the next one", async () => {
  const talked = await chat("/double x", "/choose", "2", "/choose", "", "/choose", "9");
  expect(talked.questions).toEqual(["First x", "Then x", "Later"]);
  expect(talked.runs.map(argv => argv.join(" ").includes("--max-tokens 7"))).toEqual([true, false, false]);
  expect(switches[0]).toEqual(expect.arrayContaining(["--model", "claude-opus-5", "--tools", "none"]));
  expect(talked.said).toContain("Taken: 2");
  expect(talked.said).toContain("Taken: null");
  expect(talked.said).toContain("1. A\\u001b[2J");
  expect(talked.problems).toEqual(["This number is not in the list.", "failed"]);
}, 60_000);

test("/fork, /model and /new decide where the next question goes", async () => {
  const talked = await chat("One", "/branch", "/fork cancel", "Two", "/fork", "Three", "/model claude-sonnet-5", "Four", "/new", "Five");
  expect(flagIn(talked, "--session")).toEqual([undefined, "session-1", undefined, undefined, undefined]);
  expect(flagIn(talked, "--fork-from")).toEqual([undefined, undefined, "session-1", "session-3", undefined]);
  expect(flagIn(talked, "--model")).toEqual(["claude-opus-5", "claude-opus-5", "claude-opus-5", "claude-sonnet-5", "claude-sonnet-5"]);
}, 60_000);

test("the program for the next question waits with its switches, another choice stops it, and none is left at the end", async () => {
  const early = earlyPrograms();
  const talked = await chat("One", "/status", "Two", "/model claude-sonnet-5", "Three");
  expect(talked.questions).toEqual(["One", "Two", "Three"]);
  // Before One, before Two (once, also after /status), with the AI from before, with the new AI, and before /exit.
  expect(early.map(program => program.asked)).toEqual([true, true, false, true, false]);
  expect(early.map(program => program.killed)).toEqual([false, false, true, false, true]);
  expect(early.map(program => program.argv[program.argv.indexOf("--model") + 1])).toEqual(["claude-opus-5", "claude-opus-5", "claude-opus-5", "claude-sonnet-5", "claude-sonnet-5"]);
  expect(talked.runs).toHaveLength(3);
}, 60_000);

test("/inspect and /verify show the colours of AMC and no other control sign", async () => {
  amcPrints(argv => argv.includes("show") || argv.includes("verify") ? "\u001b[32mgood\u001b[39m\u001b[2J" : undefined);
  const { said, problems } = await chat("One", "/inspect", "/verify all");
  expect(said.split("\u001b[32mgood\u001b[39m\\u001b[2J")).toHaveLength(3);
  expect(problems).toEqual([]);
}, 60_000);

test("/compact shows the plan, takes three answers and records them; a plan that AMC refuses is said", async () => {
  writeFileSync(join(at.project, "short.txt"), "What was said, in one line.");
  const entries = ["a", "b"].map(id => ({ originEventId: id, role: "user", kind: "text", bytes: 4000 }));
  const asked: string[][] = [];
  amcPrints(argv => { if (argv.includes("compact")) asked.push([...argv]);
    return argv.includes("--list") ? JSON.stringify({ ok: true, headEventHash: "head-1", entries }) : argv.includes("compact") ? JSON.stringify({ ok: true, replacedBytes: 8000, replacementBytes: 27 }) : undefined; });
  const { said, problems } = await chat("One", "/compact parts", "2-9", "1-2", "gone.txt", "short.txt", "too long", "/compact parts", "");
  expect(said).toContain("Type numbers from 1 to 2 that stand next to each other, such as 3-6.");
  expect(said).toContain("There is no file at ");
  expect(said).toContain("The AI reads it from your next question on.");
  expect(asked.find(argv => argv.includes("--origins"))?.join(" ")).toContain("--origins a,b --summary-file - --reason too long --expect-head head-1");
  expect(problems).toEqual([]);
  amcPrints(argv => argv.includes("--list") ? "not a plan" : undefined);
  expect((await chat("One", "/compact parts")).problems).toEqual(["AMC cannot read the parts of this chat. Nothing was changed."]);
}, 60_000);

test("/extensions, /load, /unload, /sessions, /mcp, /plan, /status and /steer answer without a question to the AI", async () => {
  const { said, problems, questions } = await chat("/extensions", "/load missing.yaml", "/unload", "/unload gone", "/sessions", "/resume", "/mcp", "/plan", "/status all", "/steer");
  expect(questions).toEqual([]);
  expect(said).toContain("This chat has no add-on.");
  expect(said).toContain("No add-on is loaded in this chat.");
  expect(said).toContain("There is no earlier chat in this folder.");
  expect(said).toContain("Limits per question:");
  expect(problems).toHaveLength(3);
  expect(problems[1]).toContain("Plan mode narrows the workspace tools");
  expect(problems[2]).toContain("The AI is not working now.");
}, 60_000);

test("a first question that does not fit blames AMC's own words, and a later one the chat", async () => {
  const turns: number[] = [];
  amcPrints(argv => {
    if (!argv.includes("run")) return undefined;
    turns.push(turns.length + 1);
    return JSON.stringify({ sessionId: "session-1", driverStatus: "idle", assistantText: [], endings: turns.map(turn => ({ reason: "error", turn })),
      diagnostics: turns.map(turn => ({ turn, step: 1, guidance: { code: "CONTEXT_WINDOW_EXCEEDED" } })), validation: { status: "not-requested" } });
  });
  const { lines } = await chat("One", "Two");
  expect(lines.filter(line => /too little|too long/.test(line))).toEqual([expect.stringContaining("AMC's own words"), expect.stringContaining("/compact makes it shorter")]);
}, 60_000);

test("a line is words, a command or refused", () => {
  const kind = (line: string) => { const read = readLine(line, CHAT_COMMANDS); return read.kind === "command" ? [read.command?.name, read.words] : read.kind; };
  expect(kind("/resume  March invoice ")).toEqual(["resume", "March invoice"]);
  expect(kind("/new")).toEqual(["clear", ""]);
  expect(kind("?")).toEqual(["help", ""]);
  expect(kind("/ns:skill two\nlines")).toEqual([undefined, "two\nlines"]);
  expect(kind("What is /help?")).toBe("message");
  expect(kind("/usr/bin/env fails")).toBe("message");
  expect(kind("/\u001b[2J")).toBe("refused");
});
test("a ready task with nothing to look at says so and asks the AI nothing", async () => {
  const { questions, problems } = await chat("/review", "/init", "Thanks");
  expect(problems).toEqual(["Nothing changed in this chat yet. For all open changes of a Git folder, write git behind the name of the task."]);
  expect(questions).toEqual(["/init", "Thanks"]);
}, 60_000);

test.each(["/rewind", "/commit", "/diff", "amc session changes"])("%s shows control characters and line breaks in file names as text", async command => {
  const changes = await import("../src/session/sessionRewindChanges.js");
  const commits = await import("../src/toolhub/commitChange.js");
  const rewinds = await import("../src/session/sessionRewind.js");
  clearAgentMarkersForTest();
  const path = "note\u001b[2J\nsecond.txt";
  const file = { path, answers: [1], kind: "changed" as const, added: 1, removed: 0, text: null, why: null, cut: false, edits: false };
  vi.spyOn(changes, "sessionChanges").mockReturnValue({ files: [file], answer: 1, answers: 1, sessionId: "session-1", otherSteps: 0, copyOf: null });
  vi.spyOn(commits, "commitPlan").mockResolvedValue({ files: [{ ...file, closed: false, mine: true, mark: "fixture", filtered: false }], more: false, problem: null, hooks: false, who: null, first: "", end: "" });
  vi.spyOn(changes, "chatHistory").mockReturnValue([]);
  vi.spyOn(changes, "answerOf").mockReturnValue({ answer: 1, answers: 1 });
  vi.spyOn(changes, "filesOfAnswer").mockReturnValue([{ path, later: [] }]);
  vi.spyOn(rewinds, "planSessionRewind").mockReturnValue({ files: [{ path, action: "already" }], conflicts: [], uncoveredCalls: 0 } as unknown as ReturnType<typeof rewinds.planSessionRewind>);
  try {
    if (command === "amc session changes") {
      const { Command } = await import("commander");
      const { registerSessionChangesCommand } = await import("../src/cli-session-changes-command.js");
      const session = new Command().exitOverride(), output = vi.spyOn(console, "log").mockImplementation(() => {});
      registerSessionChangesCommand(session);
      await session.parseAsync(["changes", "session-1"], { from: "user" });
      expect(output.mock.calls.flat().join(" ")).toContain("note\\u001b[2J\\nsecond.txt");
      expect(output.mock.calls.flat().join(" ")).not.toContain(path);
      return;
    }
    const { said, problems } = await chat("Write a note", command, "cancel");
    expect(problems).toEqual([]);
    expect(said).toContain("note\\u001b[2J\\nsecond.txt");
    expect(said).not.toContain(path);
  } finally { vi.restoreAllMocks(); }
});

test("Enter at the OpenAI key prompt leaves the command to save it and starts no chat", async () => {
  const credentials = await import("../src/cli-credentials-commands.js");
  const prompt = vi.spyOn(credentials, "readSecretFromStdinOrPrompt").mockResolvedValue("");
  try {
    const result = await talk(runNativeInteractiveSession, at, [], { provider: "openai", model: "gpt-5", env: {} });
    expect(prompt).toHaveBeenCalledExactlyOnceWith("OPENAI_API_KEY", "Your key:");
    expect(result.runs).toEqual([]);
    expect(result.problems).toEqual(["failed"]);
    expect(result.said.match(/amc credentials set OPENAI_API_KEY/g)).toHaveLength(1);
    expect(result.said).toContain("AMC has no key for OpenAI yet. Add it once at a terminal:");
    expect(result.said).not.toMatch(/After addressing|MISSING_CREDENTIAL|Credential reference|--project-dir/);
  } finally { prompt.mockRestore(); }
});

test.each([
  ["soon", 30, "switches claude-opus-5 off on"],
  ["later", 90, null],
  ["past", -1, "switched claude-opus-5 off on"],
  ["without a day", null, "will switch claude-opus-5 off."]
] as const)("the terminal describes a model ending %s", async (_when, days, words) => {
  const { keepEnds } = await import("../src/llm/companyModels.js");
  const ends = days === null ? true : new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  keepEnds("anthropic", [{ id: "claude-opus-5", ends }]);
  const result = await chat("/exit");
  const notices = result.lines.filter(line => line.includes("/model takes another AI."));
  if (words === null) expect(notices).toEqual([]);
  else expect(notices).toEqual([expect.stringContaining(words)]);
});

test("only /recap more sends a question when the person asks for a recap and a receipt", async () => {
  seedChat(at.project, "session-1", "Review the plan", "Done.");
  const { questions, said, problems } = await chat("Review the plan", "/recap", "/receipt", "/recap more");
  expect(problems).toEqual([]);
  expect(said).toContain('you asked "Review the plan".');
  expect(said).toContain("The AI used no tools in this chat");
  expect(questions).toEqual(["Review the plan", "What happened here? In at most five short lines: what I wanted, what is done, and what is still open."]);
}, 60_000);

test("/recap directs the person to check a changed record and keeps the question private", async () => {
  seedChat(at.project, "session-1", "Private question", "Done.");
  const ledger = openLedger(at.project);
  try {
    for (const name of ["protect_evidence_immutable", "no_update_evidence"]) ledger.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
    expect(ledger.db.prepare("UPDATE evidence_events SET writer_sig = 'changed' WHERE session_id = 'session-1' AND event_type = 'user/message'").run().changes).toBe(1);
  } finally { ledger.close(); }
  const { problems, said, questions } = await chat("First", "/recap");
  expect(problems.join(" ")).toContain("amc session check");
  expect(said).not.toContain("Private question");
  expect(questions).toEqual(["First"]);
}, 60_000);

import { mkdirSync } from "node:fs";
import * as rulesCli from "../src/rules/rulesCli.js";
import { openFoldersNow } from "../src/toolhub/openFolders.js";

test("/add-dir tells a chat without tools how to read files", async () => {
  expect((await chat("/add-dir ../notes")).problems.join(" ")).toContain("amc chat --tools workspace");
});

test.each([false, true])("/add-dir reads a quoted folder and needs a person to sign it (%s)", async present => {
  clearAgentMarkersForTest();
  const { applyStarterProfile } = await import("../src/setup/starterProfiles.js");
  applyStarterProfile(at.project, "coding", { username: "owner", password: "a-password-of-this-test" });
  trustFolderForTest(at.project);
  const path = join(at.project, "..", "my notes");
  mkdirSync(path);
  const vault = await import("../src/vault/vault.js");
  const pass = vi.spyOn(await import("../src/setup/nativeChatVault.js"), "chatVaultPassphrase").mockResolvedValue("a-passphrase-of-this-test");
  const opened = vi.spyOn(vault, "unlockVault");
  const check = vi.spyOn(rulesCli, "personRefusal").mockReturnValue(present ? null : "Signing needs a person.");
  try {
    const result = await talk(runNativeInteractiveSession, at, ["/lock-for-test", '/add-dir "../my notes"', ...(present ? ["yes"] : []), "/add-dir"],
      { provider: "anthropic", model: "claude-opus-5", tools: "workspace" });
    expect(result.problems, result.said).toEqual([]);
    expect(opened, result.said).toHaveBeenCalledWith(at.project, "a-passphrase-of-this-test");
    expect(result.said, result.problems.join(" ")).toContain(present ? "The folder is open." : "Signing needs a person.");
    expect(openFoldersNow(at.project, "default")).toEqual(present ? [path] : []);
    expect(result.questions).toEqual([]);
  } finally { check.mockRestore(); pass.mockRestore(); opened.mockRestore(); }
});

test("/keys shows the steps key beside the keys for thoughts and earlier questions", async () => {
  const { said, problems } = await chat("/keys");
  expect(problems).toEqual([]);
  expect(said).toMatch(/steps\s+Ctrl\+O\s+Show the steps of the last answer/i);
  expect(said).toMatch(/thinking\s+Ctrl\+T\s+Show or hide what the AI thinks/i);
  expect(said).toMatch(/search\s+Ctrl\+R\s+Search your earlier questions/i);
});

test("when the vault cannot reopen the terminal says why once and still runs the typed line", async () => {
  const vault = await import("../src/vault/vault.js");
  const pass = vi.spyOn(await import("../src/setup/nativeChatVault.js"), "chatVaultPassphrase").mockResolvedValue("a-passphrase-of-this-test");
  const unlock = vi.spyOn(vault, "unlockVault").mockImplementationOnce(() => { throw new Error("The vault could not open."); });
  try {
    const result = await chat("/lock-for-test", "/explain");
    expect(result.problems.filter(line => line === "The vault could not open.")).toHaveLength(1);
    expect(seen.map(entry => entry.words)).toEqual([""]);
  } finally { unlock.mockRestore(); pass.mockRestore(); }
});

test("/commit signs the intention and the result when the vault closed after an answer", async () => {
  const git = await import("../src/toolhub/personCommit.js"), vault = await import("../src/vault/vault.js");
  clearAgentMarkersForTest();
  seedChat(at.project, "session-1", "Write a note", "Done");
  vi.spyOn(await import("../src/setup/nativeChatVault.js"), "chatVaultPassphrase").mockResolvedValue("a-passphrase-of-this-test");
  const opened = vi.spyOn(vault, "unlockVault");
  const file = { path: "a\nline.txt", mark: "a1", kind: "new" as const, closed: false, filtered: false };
  vi.spyOn(git, "commitList").mockResolvedValue({ files: [file], more: false, hooks: false, problem: null, who: { name: "Pat", address: "pat@example.test" } });
  const make = vi.spyOn(git, "makeCommit").mockResolvedValue("f".repeat(40));
  try {
    const result = await chat("Write a note", "/lock-for-test", "/commit Add the note", "all", "commit");
    expect(result.problems, result.said).toEqual([]);
    expect(opened).toHaveBeenCalledWith(at.project, "a-passphrase-of-this-test");
    expect(result.said).toContain("a\\nline.txt");
    expect(result.said).not.toContain(file.path);
    expect(result.said).toContain("Commit ffffffffff is made.");
    expect(make).toHaveBeenCalledOnce();
    expect(make.mock.calls[0]![2].files).toEqual([{ path: file.path, mark: file.mark }]);
    const ledger = openLedger(at.project);
    try {
      const rows = ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as { auditType?: string });
      expect(rows.flatMap(row => row.auditType?.startsWith("COMMIT_") ? [row.auditType] : [])).toEqual(["COMMIT_INTENDED", "COMMIT_BY_PERSON"]);
    } finally { ledger.close(); }
  } finally { vi.restoreAllMocks(); }
});

test("/rewind names each matching file on one line when two folders share a name", async () => {
  const changes = await import("../src/session/sessionRewindChanges.js");
  clearAgentMarkersForTest();
  vi.spyOn(changes, "chatHistory").mockReturnValue([]);
  vi.spyOn(changes, "answerOf").mockReturnValue({ answer: 1, answers: 1 });
  const paths = ["a\nb/note.txt", "c\nd/note.txt"];
  vi.spyOn(changes, "filesOfAnswer").mockReturnValue(paths.map(path => ({ path, later: [] })));
  try {
    const result = await chat("Write a note", "/rewind 1 note.txt");
    const error = result.problems.join(" ");
    expect(error).toContain("More than one file has this name");
    for (const path of paths) {
      expect(error).toContain(path.replace("\n", "\\n"));
      expect(error).not.toContain(path);
    }
  } finally { vi.restoreAllMocks(); }
});

test("the first question of /every counts as a message sent by the person", async () => {
  const result = await chat("/every 10m 2 times Check the report", "/every off");
  expect(result.problems).toEqual([]);
  expect(result.questions).toEqual(["Check the report"]);
  const ledger = openLedger(at.project, { readonly: true });
  try {
    const rows = ledger.getAllEvents().map(row => JSON.parse(row.meta_json) as { auditType?: string });
    expect(rows.map(row => row.auditType)).not.toContain("CHAT_MESSAGE_WENT_BY_ITSELF");
  } finally { ledger.close(); }
});

test("a new chat shows its history, last steps and /allowed from the keyboard without asking the AI", async () => {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("SCREEN_READER", "");
  const readline = await import("node:readline");
  const { createInterface } = await vi.importActual<typeof readline>("node:readline");
  const { PassThrough } = await import("node:stream");
  const input = new PassThrough(), output = new PassThrough();
  const terminal = createInterface({ input, output, terminal: true });
  const open = vi.spyOn(readline, "createInterface").mockReturnValueOnce(terminal);
  const ask = terminal.question.bind(terminal);
  // Ctrl+R shows earlier questions, Ctrl+O shows steps and Tab completes /allowed.
  const keys = ["\x12\x0f/allow\t\r", "/exit\r"];
  const questions = vi.spyOn(terminal, "question").mockImplementation((prompt, options, answer) => {
    ask(prompt, options, answer);
    setImmediate(() => { input.write(keys.shift() ?? "/exit\r"); });
  });
  try {
    const result = await chat();
    expect(result.problems).toEqual([]);
    expect(result.said).toContain("There are no earlier questions yet.");
    expect(result.said).toContain("There is no answer yet. Ask something first.");
    expect(result.said).toContain("Nothing runs without a question in this chat.");
    expect(result.questions).toEqual([]);
  } finally {
    questions.mockRestore();
    open.mockRestore();
    terminal.close();
    input.destroy();
    output.destroy();
  }
});

test.each(["EXIT", "QUIT"])("a capitalized %s ends the session without sending another question", async word => {
  const { questions, said } = await chat("One", word, "Two");
  expect(questions).toEqual(["One"]);
  expect(said).toContain("To send this word to the AI, write it in a sentence.");
});

test("the last lines show how to continue a chat begun with helpers on", async () => {
  clearAgentMarkersForTest();
  const { startingToolsConfig, switchToolsOn } = await import("../src/setup/startingRules.js");
  const { initToolsConfig } = await import("../src/toolhub/toolhubValidators.js");
  initToolsConfig(at.project, startingToolsConfig());
  switchToolsOn(at.project);
  seedChat(at.project, "session-1", "One", "OK");
  const { said, problems, questions } = await talk(runNativeInteractiveSession, at, ["One"], {
    provider: "anthropic", model: "claude-opus-5", tools: "workspace", set: ["chat.helpers=on"],
    credentialsHome: undefined, credentialsFile: undefined
  });
  expect(problems, said).toEqual([]);
  expect(questions).toEqual(["One"]);
  expect(said).toContain("Go on in this folder: amc chat --continue");
  expect(said).not.toContain("--set chat.helpers=on");
});

test.each(["EXIT", "QUIT"])("%s waits for the answer when the AI is working", async word => {
  duringAnswer(word);
  const { questions, said, problems } = await chat("One", "Two");
  expect(problems).toEqual([]);
  expect(questions).toEqual(["One"]);
  expect(said).toContain("/exit cannot run while the AI works.");
  expect(said).toContain("“" + word + "” alone leaves the chat.");
});

async function keyboardChat(type: (terminal: import("node:readline").Interface, press: (keys: string) => void, turn: number) => void) {
  vi.stubEnv("TERM", "xterm-256color");
  vi.stubEnv("SCREEN_READER", undefined);
  const { PassThrough } = await import("node:stream");
  const input = new PassThrough(), output = new PassThrough();
  const real = await vi.importActual<typeof import("node:readline")>("node:readline");
  const terminal = real.createInterface({ input, output, terminal: true });
  const line = vi.spyOn(await import("node:readline"), "createInterface").mockReturnValueOnce(terminal);
  const boxes = await import("../src/setup/nativeChatBox.js"), createBox = boxes.createChatBox;
  let turn = 0;
  const keyboard = vi.spyOn(boxes, "createChatBox").mockImplementationOnce(options => {
    const box = createBox(options);
    return { ...box, open(words) {
      const opened = box.open(words);
      queueMicrotask(() => type(terminal, keys => { input.write(keys); }, turn++));
      return opened;
    } };
  });
  try {
    return await chat();
  } finally {
    keyboard.mockRestore();
    line.mockRestore();
    terminal.close();
    input.destroy();
    output.destroy();
  }
}

test("the steps key and a completed command leave only the pasted question to send", async () => {
  const drafts: string[] = [];
  const result = await keyboardChat((terminal, press, turn) => {
    if (turn) { press("/exit\r"); return; }
    press("\x0f\x14/hel\t");
    drafts.push(terminal.line.trimEnd());
    press("\x15\x1b[200~Hi\x07\x1b[201~\r");
  });
  expect(result.problems).toEqual([]);
  expect(result.said).toContain("There is no answer yet. Ask something first.");
  expect(result.said).toContain("What the AI thinks shows from now on");
  expect(drafts).toEqual(["/help"]);
  expect(result.said).toContain("1 control sign was left out of the pasted text.");
  expect(result.questions).toEqual(["Hi"]);
});

test("Ctrl+C returns a waiting question to the box and leaves a waiting command unsent", async () => {
  const drafts: string[] = [];
  const result = await keyboardChat((terminal, press, turn) => {
    if (turn) {
      drafts.push(terminal.line);
      press("\x15/exit\r");
      return;
    }
    amcPrints(args => {
      if (!args.includes("run") || drafts.length) return undefined;
      press("Later\t\x1b[A");
      drafts.push(terminal.line);
      press("\t/twice next\r\x03");
      return undefined;
    });
    press("First\r");
  });
  expect(result.questions).toEqual(["First"]);
  expect(drafts).toEqual(["Later", "Later"]);
  expect(result.problems).toEqual(["Stopping. A decision that is already recorded stays as it is."]);
  expect(result.said).toContain("1 message was not sent:   /twice next");
  expect(switches).toEqual([]);
});
