/** How the terminal chat draws the steps of the AI while it works. */
import chalk from "chalk";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { nativeFailureGuidance } from "../src/agent/nativeFailureGuidance.js";
import { KEYS_CLOSED_FINDING } from "../src/ledger/sessionVerification.js";
import { NEVER_CLOSED_FINDING, startRefusalNextAction } from "../src/session/startRefusal.js";
import { checkEnd } from "../src/setup/nativeChatCheckEnd.js";
import { nothingWasSent, refusedInWords } from "../src/setup/nativeChatCopies.js";
import { createChatDisplay } from "../src/setup/nativeChatDisplay.js";
import { colourChange, LIVE_STEP, stepLines, type EndedStep, type StepFrame } from "../src/setup/nativeChatSteps.js";
import { at, ownFolder } from "./helpers/keptChats.js";
import { seedChat } from "./helpers/recordedChat.js";

let level: typeof chalk.level;
beforeEach(() => { level = chalk.level; chalk.level = 0; });
afterEach(() => { chalk.level = level; });

const line = (frame: StepFrame | object) => `${LIVE_STEP}${JSON.stringify(frame)}\n`;
const ended = (more: Partial<EndedStep> = {}): EndedStep => ({ kind: "ended", id: "a", tool: "bash", target: "npm test", at: 3, ending: "done", said: "12 passed", lines: [], all: 1, ...more });
const show = (more: Partial<EndedStep>, columns = 80) => stepLines(ended(more), columns);
const HEADER = "\n\x1eLive reply · session s-1 · provisional until recorded settlement\n";
const END = "\n\x1e[Live preview ended; read the recorded result for the outcome.]\n";

test("one line for each step says what happened, in words, and where the rest is", () => {
  expect(show({})).toEqual(["  ✓ Ran npm test · 12 passed"]);
  expect(show({ all: 35 })).toEqual(["  ✓ Ran npm test · 12 passed · 34 more lines: /show 3"]);
  expect(show({ tool: "fs.read", target: "src/app.ts", said: "", all: 48 })).toEqual(["  ✓ Read src/app.ts · 48 lines: /show 3"]);
  expect(show({ ending: "failed", said: "exit 1: 2 failed" })).toEqual(["  ✗ Ran npm test · failed: exit 1: 2 failed"]);
  expect(show({ ending: "refused-by-person", said: "exit 1: denied", all: 4 })).toEqual(["  ✗ Did not run npm test · you said no"]);
  expect(show({ ending: "refused", said: "a rule says no" })).toEqual(["  ✗ Did not run npm test · refused: a rule says no"]);
  expect(show({ ending: "simulated", said: "the rules only try" })).toEqual(["  ○ Did not run npm test · only simulated: the rules only try"]);
  expect(show({ ending: "unknown", said: "", all: 0 })).toEqual(["  ? Ran npm test · AMC does not know how it ended"]);
  expect(show({ tool: "github_search", target: "" })[0]).toBe("  ✓ Used github_search · 12 passed");
  expect(show({}, 24)).toEqual(["  ✓ Ran npm test · 12", "    passed"]);
  expect(show({ target: "a\u001b[2Jb\u202e" })[0]).toBe("  ✓ Ran a\\u001b[2Jb\\u202e · 12 passed");
});

test("a change shows its lines, cut at the width of the window, with colours or without", () => {
  const change = { tool: "fs.edit", target: "a.ts", said: "", lines: ["@@ -1 +1 @@", "-old", `+${"n".repeat(90)}`, " \u001b[2J"], all: 38 };
  const lines = show(change, 40);
  expect(lines).toEqual(["  ✓ Changed a.ts", "    @@ -1 +1 @@", "    -old", `    +${"n".repeat(33)}…`, "     \\u001b[2J", "    34 more lines: /show 3"]);
  chalk.level = 1;
  expect([colourChange("+new"), colourChange("-old"), colourChange(" same")]).toEqual(["\u001b[32m+new\u001b[39m", "\u001b[31m-old\u001b[39m", " same"]);
});

test("the to-do list shows what is open", () => {
  const list = (statuses: string[]): StepFrame => ({ kind: "list", name: "todo", items: statuses.map((status, at) => ({ text: `Point ${at}`, status })) });
  expect(stepLines(list(["completed", "in_progress", "pending"]), 80)).toEqual(["  To do · 1 done", "    ▸ Point 1", "    ○ Point 2"]);
  expect(stepLines(list(["completed", "completed"]), 80)).toEqual(["  To do · all 2 done"]);
  expect(show({ tool: "todo", target: "", said: "x" })).toEqual([]);
});

test("steps stand between the words of the AI, in any chunking, and are no part of its answer", () => {
  const stream = [line({ kind: "chat", sessionId: "s-1" }), HEADER, "First words.", END, line({ kind: "begun", id: "a", tool: "bash", target: "npm test" }), line(ended()), HEADER, "Last words.", END].join("");
  for (const size of [1, 5, stream.length]) {
    const out: string[] = [], err: string[] = [];
    const view = createChatDisplay({ write: text => out.push(text), writeError: text => err.push(text), columns: () => 80, spinner: false });
    for (let at = 0; at < stream.length; at += size) view.child(stream.slice(at, at + size));
    view.end();
    expect(out.join("")).toBe("First words.\n  ✓ Ran npm test · 12 passed\nLast words.\n");
    expect(err).toEqual([]);
    expect(view.liveText()).toBe("First words.\nLast words.");
    expect([...view.steps()]).toEqual(["a"]);
    expect(view.record()).toBe("s-1");
    view.beginTurn();
    expect([view.steps().size, view.record()]).toEqual([0, null]);
  }
});

test("the turning line says what happens, waits for a question, and never fills more than one line", () => {
  const out: string[] = [];
  const view = createChatDisplay({ write: text => out.push(text), writeError: () => {}, columns: () => 40, spinner: true });
  view.busy("Working");
  view.hold(true, "question"); out.length = 0;
  view.child(line({ kind: "begun", id: "a", tool: "bash", target: "npm run a-very-long-name-of-a-script" }) + line({ kind: "begun", id: "b", tool: "fs.read", target: "b" }));
  expect(out).toEqual([]);
  // The person types while the question goes away: the text waits on.
  view.hold(true); view.hold(false, "question");
  expect(out).toEqual([]);
  view.hold(false);
  expect(out.at(-1)).toContain("Reads b · ");
  view.child(line(ended({ id: "b", tool: "fs.read", target: "b" })));
  expect(out.at(-1)).toContain("Runs npm run a-…");
  expect(out.at(-1)).toContain("Esc stops");
  view.child(line(ended()));
  expect(out.at(-1)).not.toContain("Runs");
  view.clear();
});

test("a line that is no step stays what it is, and a broken view names no record", () => {
  const out: string[] = [], err: string[] = [];
  const view = createChatDisplay({ write: text => out.push(text), writeError: text => err.push(text), columns: () => 80, spinner: false });
  view.child(`${line({ kind: "chat", sessionId: "s-1" })}${LIVE_STEP}not json\n${line({ kind: "lost" })}`);
  expect(err.join("")).toBe("\\u001estep not json\n");
  expect(out.join("")).toContain("so it shows no steps");
  expect(view.record()).toBeNull();
});

function refusalLines(lines: string[]) {
  const said: string[] = [], write = (text: string): void => { said.push(text); };
  const view = createChatDisplay({ write, writeError: write, columns: () => 180, spinner: false });
  view.beginTurn();
  for (const line of lines) view.child(line + "\n");
  view.end();
  return { said: said.join(""), failure: view.failure() };
}

test("a refused start explains the record check once and keeps raw findings off the screen", () => {
  const shown = refusalLines(["Session start refused. AMC_EVIDENCE_INTEGRITY: cannot verify",
    "  Next: " + nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY").nextAction, "  First failure: private detail"]);
  expect(shown).toEqual({ said: "", failure: "RECORD_BROKEN" });
  expect(refusedInWords(".", null, shown.failure, false)).toBe("The record of this folder does not check out. AMC sends nothing to an AI until that is solved. To see what is wrong and what you can do, type /exit and then: amc session check");
});

test.each([KEYS_CLOSED_FINDING, NEVER_CLOSED_FINDING, "Session s has a legacy seal after the session seal format cutover."])(
  "a refused start keeps the specific advice for %s", finding => {
    const next = startRefusalNextAction(finding)!;
    expect(next).toBeTruthy();
    const shown = refusalLines(["Session start refused. AMC_EVIDENCE_INTEGRITY: " + finding, "  Next: " + next]);
    expect(shown.failure).toBeNull();
    expect(shown.said).toContain(finding);
    expect(shown.said.replace(/\s+/g, " ")).toContain(next);
  });

test("a chat that just broke off waits one minute before another try", () => {
  const shown = refusalLines(["UNRECOVERED: session s: session is not stale yet"]);
  expect(shown.said).toBe("");
  expect(refusedInWords(".", null, shown.failure, false)).toBe("This chat broke off a moment ago, and its program may still be at work. AMC waits one minute. Nothing was sent to an AI. Ask again then.");
});

test("the result comes before the signed rule that allowed the command", () => {
  expect(show({ rule: "Local checks" })).toEqual(["  ✓ Ran npm test · 12 passed · by the rule: Local checks"]);
  expect(show({ ending: "refused", said: "No" }).join(" ")).not.toContain("by the rule");
});

describe("when a chat cannot go on", () => {
  ownFolder();

  test.each([
    ["LIVE_WRITER", "This chat is still open somewhere else"],
    ["SEALED", "This chat is finished."],
    ["CONFIGURATION_MISMATCH", "This chat was begun with other settings"]
  ])("the terminal offers a copy once for %s", (code, why) => {
    const chat = seedChat(at.folder, "first", "Price?", "Four.", { end: code === "LIVE_WRITER" ? "active" : code === "SEALED" ? "sealed" : "released" });
    try {
      const shown = refusalLines([`${code}: details of the program`]);
      expect(shown).toEqual({ said: "", failure: code });
      expect(nothingWasSent(at.folder, 0, "first", shown.failure)).toBe(true);
      const words = refusedInWords(at.folder, "first", shown.failure, false);
      expect(words).toContain(why);
      expect(words).toContain("Nothing was sent to an AI.");
      const inCopy = refusedInWords(at.folder, "first", shown.failure, true);
      expect(inCopy).not.toContain("/fork");
      expect(words).toBe(`${inCopy} /fork goes on in a copy of it.`);
    } finally { if (code === "LIVE_WRITER") chat.disposeWithoutClosing(); }
  });

  test("a missing record leaves delivery open and offers a new chat", () => {
    const shown = refusalLines(["MISSING: chat not found"]);
    expect(shown).toEqual({ said: "", failure: "MISSING" });
    const words = refusedInWords(at.folder, "gone", shown.failure, false);
    expect(words).toContain("nobody can tell whether the AI got this question");
    expect(words).toContain("/new starts a new chat.");
    expect(words).not.toContain("/fork");
  });

  test("a new request in a continued chat counts for that chat alone", () => {
    const first = seedChat(at.folder, "first", "Price?", "Four.", { end: "active" });
    try {
      const since = Date.now() + 1000;
      vi.spyOn(Date, "now").mockReturnValue(since);
      first.startTurn({ trigger: "user" });
      first.startStep();
      first.recordUserMessage("And for two?");
      expect(nothingWasSent(at.folder, since, "first")).toBe(true);
      first.recordRequestHeader({ providerId: "anthropic", model: "claude-opus-5", params: {}, encoderId: "anthropic-messages", encoderVersion: 1,
        systemPromptEventId: "prompt", toolSchema: null, projectionCutoffEventId: "cutoff", projectionDigest: "projection", sourceEventIds: [], requestBytes: "bytes" });
      expect(nothingWasSent(at.folder, since, "first")).toBe(false);
      expect(nothingWasSent(at.folder, since, "another")).toBe(true);
    } finally { first.disposeWithoutClosing(); }
  });
});

test.each([1, 6])("the last line says when background work stopped after the answer (exit %i)", code => {
  const ending = { turn: 2, reason: "complete" } as const;
  const row = { turn: 2, status: "changed-unchecked", verifyOnStop: "on", reason: "background-work-running", eventId: "check",
    changes: 1, lastChangeEventId: "edit", checkEventId: null } as const;
  const { lines } = checkEnd({ sessionId: "working", driverStatus: "idle", assistantText: ["Done."], endings: [ending],
    turnChecks: [{ ...row, turn: 1, status: "changed-and-checked-fail" }, row] }, ending, { code, truncated: false, cancelRequested: false });
  expect(lines[0]).toContain("background work (a job, a terminal or a child agent) was still running");
  expect(lines.slice(1)).toEqual(code === 6 ? [] : ["What still ran in the background was stopped when this answer was done."]);
});

test("a check that could not finish names only the unfinished check under the answer", () => {
  const ending = { turn: 1, reason: "complete" } as const;
  const check = { id: "test", title: "Project tests", callId: null, exitCode: null, timedOut: false, reason: null, outputEventId: null };
  const { lines } = checkEnd({ sessionId: "working", driverStatus: "idle", assistantText: ["Done."], endings: [ending],
    validation: { turn: 1, status: "unavailable", checks: [
      { ...check, id: "style", title: "Style", status: "passed", exitCode: 0 },
      { ...check, status: "unavailable" }
    ] } }, ending, { code: 1, truncated: false, cancelRequested: false });
  expect(lines).toEqual(["This check did not come to its end: Project tests. Nothing in this record shows that the answer is right."]);
});
