/** `/compact` in the terminal chat: the short form, the yes of the person, and the new chat that begins with it. Real records, no AI. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("node:readline", async original => (await import("./helpers/terminalChat.js")).typedLines(await original()));
vi.mock("node:child_process", async original => (await import("./helpers/terminalChat.js")).silentAi(await original()));

import { handoffDraftPrompt } from "../src/session/handoffDraft.js";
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
afterEach(() => { rmSync(root, { recursive: true, force: true }); vi.unstubAllEnvs(); });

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

test("/compact parts shows each part on one line and asks for ids before recording the receipt", async () => {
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
    return "Shortened two parts.\n";
  });
  const { prompts, lines, problems } = await chat("old", "/compact parts", "one,two", "note.md", "shorter");
  expect(problems).toEqual([]);
  const start = lines.findIndex(line => line.includes("The parts of this chat"));
  expect(start).toBeGreaterThanOrEqual(0);
  expect(lines.slice(start + 1, start + 6).map(line => line.trim().replace(/ +/g, " "))).toEqual([
    "Answer 1 KB one", "Result of a step not kept any more two", "Picture 42 bytes pic\\u001b[2J",
    "Shortened two parts.", "Compaction recorded. /verify checks the record."
  ]);
  expect(prompts.some(line => line.startsWith("Ids of the parts to shorten, next to each other and in this order"))).toBe(true);
  expect(saved.slice(saved.indexOf("compact"))).toEqual(["compact", "old", "--origins", "one,two", "--summary-file", file("note.md"), "--reason", "shorter", "--expect-head", "head"]);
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
    "Your message 17 bytes " + plan.entries[0]!.originEventId, "Note from AMC 14 bytes " + plan.entries[1]!.originEventId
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
  expect(said).toMatch(/Message to the AI +14 bytes +part1/);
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
  expect(lines.find(line => line.endsWith(ids[0]!))).toMatch(/Your message +7 bytes/);
});
