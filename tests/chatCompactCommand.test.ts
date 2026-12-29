/** `/compact` in the terminal chat: the short form, the yes of the person, and the new chat that begins with it. Real records, no AI. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { handoffDraftPrompt } from "../src/session/handoffDraft.js";
import { paramsFor } from "../src/cli-agent-options.js";
import { readNativeSessionEvents } from "../src/session/readNativeSessionEvents.js";
import * as chatBox from "../src/setup/nativeChatBox.js";
import { runNativeInteractiveSession } from "../src/setup/nativeInteractiveSession.js";
import { initWorkspace } from "../src/workspace.js";
import { withUnsupportedHistory } from "./helpers/refuseChatCopy.js";
import { seedChat } from "./helpers/recordedChat.js";
import { amcEnds, amcPrints, asTerminal, flagIn, talk, type Talk } from "./helpers/terminalChat.js";
import { trustFolderForTest } from "./helpers/trustFolder.js";

asTerminal();
let root = "", at = { project: "", home: "" };
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  root = mkdtempSync(join(tmpdir(), "amc-chat-commands-"));
  at = { project: join(realpathSync(root), "project"), home: join(realpathSync(root), "home") };
  vi.stubEnv("AMC_HOME", at.home);
  initWorkspace({ workspacePath: at.project, trustBoundaryMode: "isolated" });
  trustFolderForTest(at.project);
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const long = `Keep the numbers. ${"The invoice says 12. ".repeat(400)}`;
const seed = (more: Parameters<typeof seedChat>[4] = {}, answer = long) => seedChat(at.project, "old", "The March invoice", answer, more);
const file = (name: string) => join(at.project, name);
const isDraft = (argv: readonly string[]) => argv.includes("--fork-from");
/** What the person types in this chat. The question for a short form stands apart from the questions of the person. */
async function chat(session: string, ...lines: string[]): Promise<Talk & { readonly draft: readonly string[] | undefined; readonly asked: string }> {
  const talked = await talk(runNativeInteractiveSession, at, lines, { provider: "anthropic", model: "claude-opus-5", session }), first = talked.runs.findIndex(isDraft);
  return { ...talked, runs: talked.runs.filter(argv => !isDraft(argv)), draft: talked.runs[first], asked: talked.questions[first] ?? "" };
}
/** The AI writes this short form, in a recorded chat of its own. */
function aiWrites(text: string): void {
  let drafts = 0;
  amcPrints(argv => {
    if (!isDraft(argv)) return undefined;
    const sessionId = `draft-${randomUUID()}-${drafts += 1}`;
    seedChat(at.project, sessionId, handoffDraftPrompt(), text);
    return JSON.stringify({ sessionId });
  });
}

test("the chat asks the chosen local Ollama how much it holds and uses that size for each question", async () => {
  const baseUrl = "http://127.0.0.1:51247", model = "desk";
  const asked = vi.fn(async () => Response.json({ model_info: { "general.architecture": "desk", "desk.context_length": 8192 } }));
  vi.stubGlobal("fetch", asked);
  const result = await talk(runNativeInteractiveSession, at, ["One", "Two"], { provider: "ollama", model, baseUrl });
  expect(asked).toHaveBeenCalledWith(baseUrl + "/api/show", expect.objectContaining({ body: JSON.stringify({ model }), redirect: "error" }));
  expect(flagIn(result, "--context-window")).toEqual(["8192", "8192"]);
  expect(flagIn(result, "--base-url")).toEqual([baseUrl, baseUrl]);
});

test.each([false, true])("a short form uses the same amount of memory as the open chat (protected %s)", async protectedRecord => {
  if (protectedRecord) await (await import("./helpers/recordedChat.js")).protectChatRecords(at.project);
  const provider = "ollama", model = "desk";
  vi.stubGlobal("fetch", async () => Response.json({}));
  seed({ provider, model }); aiWrites("Pay 12.");
  const result = await talk(runNativeInteractiveSession, at, ["/compact", "n", "Next"], {
    provider, model, session: "old", contextWindow: "8192"
  });
  expect(result.runs[0]).toContain("--fork-from");
  expect(result.said).toContain("Pay 12.");
  const sizes = flagIn(result, "--context-window").map(contextWindow => paramsFor(provider, 128, { model, contextWindow }).options);
  expect(sizes).toEqual(Array(2).fill({ num_ctx: 8192, num_predict: 128 }));
});

test("after a yes the next question begins a new chat with the short form, and the old one stays as it was", async () => {
  seed(); aiWrites("## Goal\nPay **12**.");
  const before = readNativeSessionEvents(at.project, "old");
  const talked = await chat("old", "/compact keep the numbers", "y", "Go on", "/resume invoice", "Back");
  expect(talked.said).toContain("Pay 12.");
  expect(flagIn(talked, "--continue-from")).toEqual(["old", undefined]);
  expect(flagIn(talked, "--note")).toEqual([file(".amc/handoff/old.md"), undefined]);
  expect(flagIn(talked, "--session")).toEqual([undefined, "old"]);
  expect(talked.draft).toEqual(expect.arrayContaining(["--fork-from", "old", "--fork-words", "--provider", "anthropic", "--model", "claude-opus-5"]));
  // The words of the person travel on the input of the program, never on its command line.
  expect(talked.draft!.join(" ")).not.toContain("numbers");
  expect(talked.asked).toContain("to stay in the note: keep the numbers");
  expect(readNativeSessionEvents(at.project, "old")).toEqual(before);
}, 60_000);

test("n leaves the chat as it is and keeps the file, e reads the changed file again, and no file is written over", async () => {
  seed(); aiWrites("Pay 12.");
  const talked = await chat("old", "/compact", "n", "Go on", "/compact", "e", "", "y", "/compact again", "Next");
  expect(talked.said).toContain("Nothing was changed. The short form stays in .amc/handoff/old.md, and /compact @.amc/handoff/old.md takes it later.");
  expect(talked.said.split("Pay 12.")).toHaveLength(4);
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--session", "old"]));
  expect(talked.runs[1]).toEqual(expect.arrayContaining(["--continue-from", "old", "--note", file(".amc/handoff/old-2.md")]));
  expect(talked.problems[0]).toBe("This chat goes on in a copy with your next question. Ask it first.");
  expect(readFileSync(file(".amc/handoff/old.md"), "utf8")).toBe("Pay 12.\n");
}, 60_000);

test("a file of the person or an earlier short form counts at once; a missing, empty or protected one does not", async () => {
  seed({ result: "x".repeat(40_000) }); mkdirSync(file(".amc/handoff"), { mode: 0o700 });
  writeFileSync(file("short.md"), "Pay 12."); writeFileSync(file("empty.md"), ""); writeFileSync(file(".env"), "A=1"); writeFileSync(file(".amc/handoff/old.md"), "Pay 13.");
  const talked = await chat("old", "/compact @gone.md", "/compact @empty.md", "/compact @.env", "/compact @.amc/handoff/../ledger.md", "/compact @short.md", "Go on");
  expect(talked.problems).toHaveLength(3);
  for (const line of talked.problems) expect(line).toContain("Nothing was changed.");
  expect(talked.said).toContain("This file is empty. Nothing was changed.");
  expect(talked.runs[0]).toEqual(expect.arrayContaining(["--continue-from", "old", "--note", file("short.md")]));
  expect((await chat("old", "/compact @.amc/handoff/old.md", "Go on")).runs[0]).toEqual(expect.arrayContaining(["--note", file(".amc/handoff/old.md")]));
}, 60_000);

test("a chat that is short, that cannot be copied, or whose AI does not answer stays as it is", async () => {
  seed({}, "Pay 12.");
  expect((await chat("old", "/compact")).said).toContain("There is not much to shorten yet.");
  seedChat(at.project, "whole", "Read it", "Done", { result: "x".repeat(40_000) });
  const copy = await chat("whole", "/compact");
  expect(copy.draft).toEqual(expect.arrayContaining(["--fork-from", "whole"]));
  expect(copy.problems).toEqual(["AMC has no short form of this chat. Nothing was changed. Write it yourself and use /compact @file.md."]);
  const whole = await withUnsupportedHistory(() => chat("whole", "/compact"));
  expect(whole.draft).toBeUndefined();
  expect(whole.problems).toEqual(["AMC cannot write the short form of this chat yet: the chat cannot be copied. Write it yourself and use /compact @file.md."]);
  seedChat(at.project, "long", "Read it", long, { thought: "Hm" });
  amcEnds(argv => isDraft(argv) ? 1 : 0);
  const silent = await chat("long", "/compact", "Go on");
  expect(silent.problems).toEqual(["AMC has no short form of this chat. Nothing was changed. Write it yourself and use /compact @file.md."]);
  expect(silent.runs[0]).toEqual(expect.arrayContaining(["--session", "long"]));
  expect(existsSync(file(".amc/handoff"))).toBe(false);
}, 60_000);

test("a short form that is longer than the chat does not count, and leaving after a yes names the file", async () => {
  seed(); aiWrites("x".repeat(20_000));
  expect((await chat("old", "/compact")).said).toContain("The short form is longer than the chat. Nothing was changed.");
  aiWrites("Pay 12.");
  expect((await chat("old", "/compact", "y")).said).toContain("No question went out after the short form. It stays in");
}, 60_000);

test("/compact parts shows each part on one line and takes consecutive numbers before recording the receipt", async () => {
  seed();
  const entries = [
    { role: "assistant", bytes: 1200, originEventId: "one" },
    { kind: "tool_result", bytes: null, originEventId: "two" },
    { kind: "image", bytes: 42, originEventId: "pic\u001b[2J" }
  ];
  let saved: readonly string[] = [];
  amcPrints(args => {
    if (args.includes("--list")) return JSON.stringify({ ok: true, headEventHash: "head", entries });
    if (!args.includes("compact")) return undefined;
    saved = args;
    return JSON.stringify({ ok: true, replacedBytes: 1200, replacementBytes: 5 });
  });
  writeFileSync(file("note.md"), "Short");
  const { prompts, lines, problems } = await chat("old", "/compact parts", "one,two", "1,3", "1 – 2", "note.md", "shorter");
  expect(problems).toEqual([]);
  const start = lines.findIndex(line => line.includes("The parts of this chat"));
  expect(start).not.toBe(-1);
  expect(lines.slice(start + 1, start + 4).map(line => line.trim().replace(/ +/g, " "))).toEqual([
    "1 Answer 1 KB", "2 Result of a step not kept any more", "3 Picture 42 bytes"
  ]);
  expect(lines.join(" ")).not.toContain("pic\u001b");
  expect(lines.filter(line => line.includes("stand next to each other"))).toHaveLength(2);
  expect(lines.join(" ")).toContain("These parts had 1 KB, and your short form has 5 bytes. The AI reads it from your next question on. /verify checks the record.");
  expect(prompts.filter(line => line.startsWith("Which parts?"))).toHaveLength(3);
  expect(saved.slice(saved.indexOf("compact"))).toEqual(["compact", "old", "--origins", "one,two", "--summary-file", "-", "--reason", "shorter", "--expect-head", "head", "--json"]);
});

test.each([false, true])("/compact parts identifies both the person's words and the note in the record (protected %s)", async protectedRecord => {
  if (protectedRecord) await (await import("./helpers/recordedChat.js")).protectChatRecords(at.project);
  seed({ contextNote: "Read the guide" }, "OK");
  const { inspectSessionCompaction } = await import("../src/session/sessionCompactionWorkflow.js");
  const plan = inspectSessionCompaction(at.project, "old");
  amcPrints(args => args.includes("--list") ? JSON.stringify(plan) : undefined);
  const { lines, problems } = await chat("old", "/compact parts", "");
  expect(problems).toEqual([]);
  const labels = lines.filter(line => line.includes("Your message") || line.includes("Note from AMC"));
  expect(labels.map(line => line.trim().replace(/ +/g, " "))).toEqual([
    "1 Your message 17 bytes The March invoice", "2 Note from AMC 14 bytes Read the guide"
  ]);
});

test("the question box offers /compact and recalls the person's question without the note or the request for a short form", async () => {
  seed({ contextNote: "Read the guide" }, "OK");
  seedChat(at.project, "draft", handoffDraftPrompt(), "Short form");
  const create = chatBox.createChatBox;
  const openedWith = vi.fn();
  const keyboard = vi.spyOn(chatBox, "createChatBox").mockImplementationOnce(options => {
    const box = create(options);
    return { ...box, open(words) {
      const opened = box.open(words);
      openedWith(options.completes("/compac"), options.completes("/compact"), options.earlier());
      return opened;
    } };
  });
  try {
    const result = await chat("old", "/exit");
    expect(openedWith).toHaveBeenCalledExactlyOnceWith(true, false, ["The March invoice"]);
    expect(result.problems).toEqual([]);
    expect(result.runs).toEqual([]);
  } finally { keyboard.mockRestore(); }
});

test("/compact parts still lists a message when the record cannot be opened", async () => {
  amcPrints(args => args.includes("--list") ? JSON.stringify({ ok: true, headEventHash: "head", entries: [
    { role: "user", bytes: 14, originEventId: "part1", sourceEventId: "part1" }
  ] }) : undefined);
  const { said, problems } = await talk(runNativeInteractiveSession, at, ["One", "/compact parts", ""], { provider: "anthropic", model: "claude-opus-5" });
  expect(problems).toEqual([]);
  expect(said).toMatch(/1 +Message to the AI +14 bytes/);
});

test("/compact parts attributes the short form of a range starting with an AMC note to the person", async () => {
  seed({ contextNote: "Numbers in the invoice" });
  const { inspectSessionCompaction, compactReleasedSession } = await import("../src/session/sessionCompactionWorkflow.js");
  const before = inspectSessionCompaction(at.project, "old");
  const ids = before.entries.slice(1).map(entry => entry.originEventId);
  compactReleasedSession({ workspace: at.project, sessionId: "old", expectedHeadHash: before.headEventHash, originEventIds: ids,
    mode: "summarize", summaryRole: "user", replacement: "Pay 12.", reason: "Keep the amount" });
  const plan = inspectSessionCompaction(at.project, "old");
  amcPrints(args => args.includes("--list") ? JSON.stringify(plan) : undefined);
  const { lines, problems } = await chat("old", "/compact parts", "");
  expect(problems).toEqual([]);
  expect(lines.find(line => /2 +Your message/.test(line))).toMatch(/Your message +7 bytes/);
});

import { linkSync, symlinkSync } from "node:fs";

test("/compact parts takes an AMC draft after explaining each unsuitable file", async () => {
  seed();
  mkdirSync(file(".amc/handoff"), { recursive: true });
  writeFileSync(file(".amc/handoff/mine.md"), "Keep it.");
  writeFileSync(file("empty"), "   ");
  writeFileSync(file(".env"), "secret");
  writeFileSync(file("large"), "x".repeat(1_000_001));
  writeFileSync(file("bytes"), "Otherwise readable");
  writeFileSync(join(root, "outside"), "out");
  symlinkSync(join(root, "outside"), file("other"));
  symlinkSync(file(".env"), file("closed"));
  linkSync(file("bytes"), file("hard"));
  writeFileSync(file("bad-text"), Buffer.from([255]));
  amcPrints(args => args.includes("--list") ? JSON.stringify({ ok: true, headEventHash: "head", entries: [{ originEventId: "one" }, { originEventId: "two" }] })
    : args.includes("--origins") ? JSON.stringify({ ok: true, replacedBytes: 50, replacementBytes: 8 }) : undefined);
  const { said, problems } = await chat("old", "/compact parts", "1 2", "missing", "other", "closed", "empty", "large", "hard", "bad-text", ".amc/handoff/mine.md", "Keep it");
  expect(problems).toEqual([]);
  for (const text of ["There is no file at", "This file lies outside this folder.", "This file can hold keys", "This file is empty.", "your short form has 8 bytes"]) expect(said).toContain(text);
  expect(said.match(/A short form is plain text of up to 1 MB/g)).toHaveLength(3);
});

import { Command } from "commander";
import { closeSync, openSync } from "node:fs";
import * as files from "../src/utils/fs.js";
import { registerSessionCompactionCommands } from "../src/cli-session-compaction-commands.js";
import { inspectSessionCompaction } from "../src/session/sessionCompactionWorkflow.js";

test.each([
  ["text", Buffer.from("Pay 12."), null],
  ["empty", Buffer.alloc(0), /explicit summary text/],
  ["too large", Buffer.alloc(1_000_001, 65), /one-million-byte limit/],
  ["invalid UTF-8", Buffer.from([255]), /encoded data|utf-8/i]
] as const)("amc session compact reads %s from standard input", async (_, bytes, refusal) => {
  seed();
  const before = inspectSessionCompaction(at.project, "old"), program = new Command().exitOverride();
  registerSessionCompactionCommands(program);
  writeFileSync(file("stdin"), bytes);
  const fd = openSync(file("stdin"), "r"), read = files.readBoundedBytes, exit = process.exitCode;
  const input = vi.spyOn(files, "readBoundedBytes").mockImplementation((source, limit) => read(source === 0 ? fd : source, limit));
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const here = vi.spyOn(process, "cwd").mockReturnValue(at.project);
  try {
    await program.parseAsync(["compact", "old", "--origins", before.entries.map(entry => entry.originEventId).join(","),
      "--summary-file", "-", "--expect-head", before.headEventHash, "--summary-role", "user", "--reason", "Keep amount", "--json"], { from: "user" });
    expect(input).toHaveBeenCalledWith(0, 1_000_000);
    const receipt = JSON.parse(String(output.mock.calls.at(-1)![0])) as { ok: boolean; error?: string };
    const after = inspectSessionCompaction(at.project, "old");
    if (refusal) {
      expect(receipt).toEqual(expect.objectContaining({ ok: false, error: expect.stringMatching(refusal) }));
      expect(after.headEventHash).toBe(before.headEventHash);
    } else {
      expect(receipt).toMatchObject({ ok: true, replacementBytes: bytes.length });
      expect(after.entries).toMatchObject([{ role: "user", bytes: bytes.length }]);
    }
  } finally { process.exitCode = exit; here.mockRestore(); output.mockRestore(); input.mockRestore(); closeSync(fd); }
});

async function compact(...args: string[]): Promise<{ output: string; error: string; code: string | number | undefined }> {
  const program = new Command().exitOverride(), before = process.exitCode;
  registerSessionCompactionCommands(program);
  const here = vi.spyOn(process, "cwd").mockReturnValue(at.project);
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    process.exitCode = 0;
    await program.parseAsync(["compact", "old", ...args], { from: "user" });
    return { output: out.mock.calls.flat().join("\n"), error: err.mock.calls.flat().join("\n"), code: process.exitCode };
  } finally { here.mockRestore(); out.mockRestore(); err.mockRestore(); process.exitCode = before; }
}

test("amc session compact lists the signed head and the origin and size of each message", async () => {
  seed();
  const before = inspectSessionCompaction(at.project, "old");
  const listed = await compact("--list");
  expect(listed.code).toBe(0);
  expect(listed.output).toContain(`Expected head: ${before.headEventHash}`);
  expect(listed.output).toContain("State: open");
  for (const item of before.entries) expect(listed.output).toContain(`${item.originEventId}  ${item.role}/${item.kind}  ${item.bytes} bytes`);
  expect(inspectSessionCompaction(at.project, "old").headEventHash).toBe(before.headEventHash);
});

test("amc session compact reads a short form from a file and names the receipt", async () => {
  seed();
  const before = inspectSessionCompaction(at.project, "old");
  writeFileSync(file("summary.txt"), "Pay 12.");
  const result = await compact("--origins", before.entries.map(entry => entry.originEventId).join(", "),
    "--summary-file", file("summary.txt"), "--expect-head", before.headEventHash, "--reason", "Keep amount");
  expect(result.error).toBe("");
  expect(result.output).toContain("to 7 payload bytes");
  expect(result.output).toContain("Original evidence retained; writer released. Receipt:");
  expect(inspectSessionCompaction(at.project, "old").entries).toMatchObject([{ bytes: 7 }]);
});

test.each([
  [["--list", "--drop"], "--list cannot be combined with edit options"],
  [["--drop", "--replace"], "Choose either --drop or --replace"],
  [["--drop", "--summary-file", "-"], "--drop excludes --summary-file"],
  [[], "A summary requires --summary-file"],
  [["--summary-file", "-", "--summary-role", "tool"], "--summary-role must be user or assistant"]
] as const)("amc session compact leaves history intact for incompatible options %j", async (args, message) => {
  seed();
  const before = inspectSessionCompaction(at.project, "old");
  const result = await compact("--origins", before.entries[0]!.originEventId, "--expect-head", before.headEventHash, "--reason", "Keep amount", ...args);
  expect(result).toMatchObject({ code: 1, error: message });
  expect(inspectSessionCompaction(at.project, "old").headEventHash).toBe(before.headEventHash);
});

test.each(["@file", "parts"])("/compact %s asks the guard before using a short form", async mode => {
  const runtime = await import("../src/extensions/nativeHookRuntime.js");
  const guard = vi.fn(() => "Keep this file away.");
  const hooks = vi.spyOn(runtime, "workspaceNativeHooks").mockReturnValue({
    active: true, handles: event => event === "PreToolUse", reports: () => [], observe: async () => [], prepare: async () => {}, guard
  });
  try {
    seed({ result: "x".repeat(40_000) });
    writeFileSync(file("private-note.md"), "This sentence stays here.");
    const compacted = vi.fn();
    amcPrints(args => {
      if (args.includes("--origins")) compacted();
      return args.includes("--list") ? JSON.stringify({ ok: true, headEventHash: "head", entries: [{ originEventId: "one" }] }) : undefined;
    });
    const result = mode === "parts" ? await chat("old", "/compact parts", "1", "private-note.md", "") : await chat("old", "/compact @private-note.md");
    expect(guard).toHaveBeenCalledWith(expect.objectContaining({ name: "fs.read", arguments: { path: "private-note.md" } }));
    expect(result.problems.join(" ") + result.said).toContain("Your hook keeps this file away from the AI.");
    expect(result.said).not.toContain("This sentence stays here.");
    expect(result.runs).toEqual([]);
    expect(compacted).not.toHaveBeenCalled();
  } finally { hooks.mockRestore(); }
});

test("/compact parts shows how a person's message and a note begin in a copy", async () => {
  seedChat(at.project, "parent", "First", "Done");
  seed({ parent: "parent", contextNote: "Read the guide" }, "OK");
  const { inspectSessionCompaction } = await import("../src/session/sessionCompactionWorkflow.js");
  const plan = inspectSessionCompaction(at.project, "old");
  amcPrints(args => args.includes("--list") ? JSON.stringify(plan) : undefined);
  const { lines, problems } = await chat("old", "/compact parts", "");
  expect(problems).toEqual([]);
  expect(lines).toEqual(expect.arrayContaining([
    expect.stringMatching(/1 +Your message +17 bytes +The March invoice/),
    expect.stringMatching(/2 +Note from AMC +14 bytes +Read the guide/)
  ]));
});
