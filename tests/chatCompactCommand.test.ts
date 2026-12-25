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
