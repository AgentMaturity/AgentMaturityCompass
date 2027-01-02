/** The program that answers sends each step of the signed record to the terminal chat: once, in order, and only the new ones. */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { liveWords, startLiveSteps } from "../src/cli-agent-live-steps.js";
import { createChatDisplay } from "../src/setup/nativeChatDisplay.js";
import { SessionService } from "../src/session/sessionService.js";
import { createStepsKey, failedChecks, readStepLine, openSteps, stepLines, type StepFrame } from "../src/setup/nativeChatSteps.js";
import { todoTool } from "../src/tools/builtin/todoTool.js";
import type { EvidenceEvent } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";

const sessionId = "steps-of-a-chat";
/** The first press of the key for the steps. */
const lastSteps = (folder: string, id: string): readonly string[] => createStepsKey()(folder, id);
let workspace: string, writer: SessionService, sent: string[], stop: () => void;
beforeEach(() => {
  vi.stubEnv("AMC_VAULT_PASSPHRASE", "a-passphrase-of-this-test");
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-live-steps-")));
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  writer = new SessionService(workspace);
  writer.open({ sessionId, agentId: "default", harnessVersion: "fixture", compositionDigest: "fixture", policyDigest: "fixture" });
  writer.startTurn({ trigger: "user" }); writer.startStep();
  sent = []; stop = () => {};
});
afterEach(() => { stop(); writer.disposeWithoutClosing(); rmSync(workspace, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const step = (id: string, toolName: string, args: object, content: string, outcome: "OK" | "ERROR" | "DENIED" = "OK") => {
  writer.recordToolCall({ toolCallId: id, toolName, dispatch: "native", parentToken: null, args: JSON.stringify(args) });
  writer.recordToolResult({ toolCallId: id, outcome, exitCode: outcome === "ERROR" ? 1 : 0, timedOut: false, denied: outcome === "DENIED", content });
};
const watch = (rows: () => readonly EvidenceEvent[] = () => writer.readEvents()) => { stop = startLiveSteps({ sessionId, readEvents: rows }, workspace, line => { sent.push(line); }); };
/** The words of the AI begin, so every step before them has to go out now. */
const now = () => { liveWords(true); liveWords(false); };
const frames = (): StepFrame[] => sent.map(line => readStepLine(line.replace(/\n$/, ""))!);
const kinds = () => frames().map(one => one.kind);

test("only the steps of this answer go out, each once and in order, before the words of the AI", () => {
  step("old", "fs.read", { path: "old.txt" }, "an earlier answer");
  writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
  watch();
  expect(frames()).toEqual([{ kind: "chat", sessionId }]);
  writer.startTurn({ trigger: "user" }); writer.startStep();
  step("a", "fs.read", { path: "src/app.ts" }, "1\tone\n2\ttwo");
  writer.recordToolCall({ toolCallId: "b", toolName: "bash", dispatch: "native", parentToken: null, args: JSON.stringify({ command: "npm test" }) });
  now(); now();
  expect(frames().slice(1)).toMatchObject([{ kind: "begun", id: "a", tool: "fs.read", target: "src/app.ts" }, { kind: "ended", id: "a", at: 1, ending: "done", all: 2, lines: [] },
    { kind: "begun", id: "b", tool: "bash", target: "npm test" }]);
  // Nothing stands inside the words of the AI. The last step comes from the store, when the record is closed.
  liveWords(true);
  writer.recordToolResult({ toolCallId: "b", outcome: "ERROR", exitCode: 1, timedOut: false, denied: false, content: "2 tests failed" });
  expect(sent).toHaveLength(4);
  liveWords(false);
  stop();
  expect(frames().at(-1)).toMatchObject({ kind: "ended", id: "b", ending: "failed", said: "exit 1: 2 tests failed" });
  expect(sent).toHaveLength(5);
});

test("a change shows its lines, keys stay hidden and the chat shows thinking only on request", () => {
  watch();
  writer.recordAssistantBlock({ blockIndex: 0, blockKind: "thinking", stopReason: null, content: "secret thoughts" } as never);
  const key = `sk-ant-api03-${"x".repeat(90)}AA`;
  step("w", "fs.write", { path: "new.txt", content: `one\n${key}\n` }, "created new.txt");
  step("e", "fs.edit", { path: "a.txt", find: "x", replace: "y" }, `edited a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,30 +1,30 @@\n-x\n+y\n${Array.from({ length: 30 }, (_, at) => ` line ${at}`).join("\n")}\n[amc: an older read is stale]`);
  step("s", "bash", { command: `curl -H "x-api-key: ${key}" x` }, "ok");
  now();
  expect(sent.join("")).not.toContain(key);
  const shown: string[] = [];
  const display = createChatDisplay({ write: text => shown.push(text), writeError: text => shown.push(text), columns: () => 80, spinner: false });
  expect(frames().filter(frame => frame.kind === "thought")).toEqual([{ kind: "thought", text: "secret thoughts" }]);
  for (const line of sent) display.child(line);
  expect(shown.join("")).not.toContain("secret thoughts");
  expect(display.toggleThoughts()).toBe(true);
  expect(shown.join("")).toContain("secret thoughts");
  display.end();
  const [created, edited] = frames().filter(one => one.kind === "ended");
  expect(created).toMatchObject({ lines: ["+one", expect.stringMatching(/^\+\[REDACTED/)], all: 2 });
  expect(edited).toMatchObject({ all: 33, at: 2 });
  expect(edited!.kind === "ended" && edited!.lines.slice(0, 3)).toEqual(["@@ -1,30 +1,30 @@", "-x", "+y"]);
  expect(edited!.kind === "ended" && edited!.lines).toHaveLength(20);
});

test("the to-do list goes out with its words, and a list that changed again does not end the view", async () => {
  watch();
  const record = (_execution: unknown, meta: Record<string, unknown>) => { writer.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(meta), meta: { agentId: "default", ...meta } }); };
  const tool = todoTool({ sessionId, record: record as never });
  const write = async (content: string) => { await tool.body({ agentId: "default", workspace, toolName: "todo", arguments: { items: [{ id: "a", content, status: "in_progress" }] } } as never); };
  await write("Write the tests");
  now();
  expect(frames().at(-1)).toEqual({ kind: "list", name: "todo", items: [{ text: "Write the tests", status: "in_progress" }] });
  await write("Run the tests");
  writeFileSync(join(workspace, ".amc", "native-tools", sessionId, "todo.json"), "{}");
  step("a", "fs.read", { path: "src/app.ts" }, "text");
  now();
  expect(kinds().slice(-2)).toEqual(["begun", "ended"]);
});

test("a row that cannot be checked ends the view with one sentence, and nothing else", () => {
  let broken = false;
  watch(() => { const rows = [...writer.readEvents()]; return broken ? [...rows.slice(0, -1), { ...rows.at(-1)!, writer_sig: "ab".repeat(64) }] : rows; });
  step("a", "fs.read", { path: "a" }, "text");
  broken = true;
  now(); now(); stop();
  expect(kinds()).toEqual(["chat", "lost"]);
  expect(stepLines(frames().at(-1)!, 80).join(" ")).toMatch(/^AMC could not check the record while it was written, so it shows no steps\./);
});

test("/show opens one step of the last answer, the last one or all of them, from the record", () => {
  step("a", "fs.read", { path: "src/app.ts" }, "1\tone\n2\ttwo\u001b[2J");
  step("b", "bash", { command: "npm test" }, "all\ngood");
  expect(openSteps(workspace, sessionId, 1)).toEqual(["1. ✓ Read src/app.ts", "    1\tone", "    2\ttwo\\u001b[2J"]);
  expect(openSteps(workspace, sessionId, "last")).toEqual(["2. ✓ Ran npm test", "    all", "    good"]);
  expect(openSteps(workspace, sessionId, "all")).toHaveLength(6);
  expect(openSteps(workspace, sessionId, 7)).toEqual(["The last answer had 2 steps. Type a number from 1 to 2."]);
  writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn(); writer.startTurn({ trigger: "user" });
  expect(openSteps(workspace, sessionId, "last")).toEqual(["2. ✓ Ran npm test", "    all", "    good"]);
  expect(openSteps(workspace, sessionId, 7)).toEqual(["That answer had 2 steps. Type a number from 1 to 2."]);
});

test.each([21, 60])("the step key shows twenty of %i lines and names the rest", count => {
  const lines = Array.from({ length: count }, (_, i) => "line " + (i + 1));
  step("one", "bash", { command: "npm test" }, lines.join("\n"));
  const shown = lastSteps(workspace, sessionId);
  expect(shown[0]).toBe("Steps of the last answer:");
  expect(shown.slice(2, 22)).toEqual(lines.slice(0, 20).map(line => "    " + line));
  expect(shown.at(-1)).toContain(count === 21 ? "1 more line: /show 1" : "40 more lines: /show 1");
  expect(openSteps(workspace, sessionId, 1).slice(1)).toEqual(lines.map(line => "    " + line));
  writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn(); writer.startTurn({ trigger: "user" });
  expect(lastSteps(workspace, sessionId)[0]).toBe("The last answer has no steps. An earlier one has these:");
});

test("a folder check follows the AI step and opens by number", () => {
  step("one", "fs.read", { path: "notes" }, "one");
  writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-validation", phase: "finished",
    checks: [{ id: "lint", title: "Check spelling", status: "failed", callId: "spell", exitCode: 1, timedOut: false, reason: null, outputEventId: null }] } });
  const shown = openSteps(workspace, sessionId, 2);
  expect(shown[0]).toMatch(/^2\..*Check spelling.*exit 1/);
  expect(lastSteps(workspace, sessionId).slice(-shown.length)).toEqual(shown);
});

test("/show opens the failed check before a later passing one and the short report keeps its last twenty lines", () => {
  step("one", "fs.read", { path: "notes" }, "one");
  const lines = Array.from({ length: 25 }, (_, i) => "issue " + (i + 1));
  const output = writer.recordProjectedEvidence({ eventType: "audit", payload: lines.join("\n"), meta: {
    kind: "native-validation", phase: "check-result", checkId: "spell", callId: "spelling", status: "failed", exitCode: 1
  } });
  writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-validation", phase: "finished", checks: [
    { id: "spell", title: "Check spelling", status: "failed", callId: "spelling", exitCode: 1, timedOut: false, reason: null, outputEventId: output.eventId },
    { id: "format", title: "Check layout", status: "passed", callId: "layout", exitCode: 0, timedOut: false, reason: null, outputEventId: null }
  ] } });
  const full = openSteps(workspace, sessionId, "last");
  expect(full).toEqual(openSteps(workspace, sessionId, 2));
  expect(full[0]).toContain("Check spelling");
  expect(full.slice(1)).toEqual(lines.map(line => "    " + line));
  expect(openSteps(workspace, sessionId, 3)[0]).toContain("Check layout");
  const summary = failedChecks(workspace, sessionId);
  expect(summary[0]).toMatch(/Check spelling.*failed/);
  expect(summary.slice(1)).toEqual(["    Its last 20 lines:", ...lines.slice(-20).map(line => "    " + line)]);
});

function checkRun(payload: string): void {
  const { eventId } = writer.recordProjectedEvidence({ eventType: "stdout", payload, meta: { kind: "native-validation", phase: "output" } });
  const failed = { id: "tests", title: "Project tests", status: "failed", exitCode: 1, reason: "nonzero-exit", timedOut: false, callId: "a", outputEventId: eventId };
  writer.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { kind: "native-validation", phase: "finished", checks: [
    failed, { ...failed, id: "lint", title: "Lint", callId: "b", status: "passed", exitCode: 0, reason: null, outputEventId: null }
  ] } });
}

test("/show opens the failed check ahead of a later pass and hides a key", () => {
  const key = `sk-ant-api03-${"x".repeat(90)}AA`;
  checkRun(`missing file\n${key}`);
  const shown = openSteps(workspace, sessionId, "last").join("\n");
  expect(shown).toContain("Project tests");
  expect(shown).toContain("missing file");
  expect(shown).not.toContain(key);
  expect(shown).not.toContain("Lint");
  expect(openSteps(workspace, sessionId, "all").join("\n")).toContain("Lint");
});

test("the goal shows the last twenty output lines of the latest failed run with keys hidden", () => {
  checkRun("first run");
  const key = `sk-ant-api03-${"x".repeat(90)}AA`;
  checkRun([...Array.from({ length: 21 }, (_, i) => `row ${i}`), key].join("\n"));
  const lines = failedChecks(workspace, sessionId);
  expect(lines).toHaveLength(22);
  expect(lines[1]).toContain("Its last 20 lines:");
  expect(lines.slice(2, -1)).toEqual(Array.from({ length: 19 }, (_, i) => `    row ${i + 2}`));
  expect(lines.join("\n")).not.toContain("first run");
  expect(lines.join("\n")).not.toContain(key);
});

import { changedUnchecked } from "../src/setup/nativeChatCheckEnd.js";
import { callTarget } from "../src/setup/nativeInteractiveResults.js";

test("the steps key shows only new steps until the next answer", () => {
  const key = createStepsKey();
  step("one", "fs.read", { path: "one" }, "first");
  expect(key(workspace, sessionId)).toContain("    first");
  expect(key(workspace, sessionId)).toEqual(["The steps stand above. /show all writes them again."]);
  step("two", "fs.read", { path: "two" }, "second");
  expect(key(workspace, sessionId)).toEqual(["2. ✓ Read two", "    second"]);
  writer.endStep({ stopReason: "end_turn", usage: null }); writer.endTurn({ reason: "complete" }); writer.sealTurn();
  writer.startTurn({ trigger: "user" }); writer.startStep();
  step("three", "fs.read", { path: "one" }, "first");
  expect(key(workspace, sessionId)).toEqual(["Steps of the last answer:", "1. ✓ Read one", "    first"]);
});

test.each(["read", "write", "missing"])("the unchecked change notice follows the record for %s", kind => {
  step("one", "fs.read", { path: "one" }, "first");
  if (kind === "write") step("two", "fs.write", { path: "two" }, "saved");
  const summary = { sessionId, turnChecks: [{ turn: 1, status: "changed-unchecked", verifyOnStop: "no-checks", reason: "no-check" }] };
  expect(changedUnchecked(kind === "missing" ? join(workspace, "absent") : workspace, summary as unknown as Parameters<typeof changedUnchecked>[1], 1)).toBe(kind !== "read");
});

test.each([[{ file: "note" }, "desk/note"], [{ search: "total" }, "total in desk"], [{}, "/reports/desk"]] as const)(
  "an outside folder step identifies its target for %s", (extra, target) => {
    step("outside", "folder_read", { folder: "/reports/desk", ...extra }, "done");
    expect(callTarget(workspace, writer.readEvents().find(row => row.event_type === "tool/call"))).toBe(target);
  });
