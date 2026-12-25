import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nativeTaskPollRetryDelay, validateNativeTaskPoll } from "../src/console/assets/nativeTasks.js";

beforeEach(() => { vi.stubGlobal("document", { getElementById: () => null, documentElement: { dataset: {} } }); });
afterEach(() => vi.unstubAllGlobals());

const task = { taskId: "task_12345678", sessionId: "session-page-id", agentId: "default", revision: 1, state: "released", provider: "stub",
  nextCursor: 2, firstCursor: 1, droppedEvents: 0, canResume: false, resumeBlockedReason: null, archived: false,
  history: { status: "authenticated", backend: "sqlite", headEventHash: "a".repeat(64), eventCount: 11, message: "Authenticated fixture" },
  validation: { status: "not-requested", turn: null, checks: [] }, validationOutputs: [], approvals: [], approvalError: null, verification: "not-verified" };
const event = (cursor: number) => ({ cursor, kind: "assistant", text: `Committed ${cursor}`, evidence: "committed" });
function response() {
  return { task, events: [event(2), event(4)], truncated: false, page: { format: "amc-session-event-page-v1", sessionId: task.sessionId,
    agentId: "default", committed: true, backend: "sqlite", headEventHash: "a".repeat(64), storeHeadEventHash: "b".repeat(64),
    headSeq: 10, firstSeq: 0, nextSeq: 5, nextCursor: "opaque-next-page", resumeCursor: "opaque-reconnect", sealed: false } };
}

test("browser accepts sparse projected updates within a contiguous verified source page", () => {
  const value = validateNativeTaskPoll(response(), task, -1);
  expect(value.events.map(event => event.cursor)).toEqual([2, 4]);
  expect(value.page?.nextSeq).toBe(5);
});

test("browser refuses forged page identity, bounds, omitted recovery cursor and unexplained truncation before displaying any prefix", () => {
  for (const fields of [{ sessionId: "different" }, { agentId: "other" }, { committed: false }, { firstSeq: 1 }, { nextSeq: 4 },
    { nextSeq: 12 }, { nextCursor: "" }, { resumeCursor: "" }, { headEventHash: "draft" }]) {
    const value = response(); Object.assign(value.page, fields);
    expect(() => validateNativeTaskPoll(value, task, -1), JSON.stringify(fields)).toThrow();
  }
  expect(() => validateNativeTaskPoll({ ...response(), truncated: true }, task, -1)).toThrow();
  expect(() => validateNativeTaskPoll({ ...response(), events: [event(2), event(6)] }, task, -1)).toThrow();
});

test("browser admits only authenticated current-record list snapshots alongside verified history", () => {
  const plan = { kind: "todo", revision: 1, recordSha256: "c".repeat(64), text: "[pending] Inspect", evidence: "committed", scope: "current-record" };
  const withPlan = { ...response(), task: { ...task, plans: [plan] } };
  expect(validateNativeTaskPoll(withPlan, task, -1).task.plans).toEqual([plan]);
  for (const change of [{ evidence: "provisional" }, { scope: "durable-history" }, { recordSha256: "draft" }, { revision: 0 }, { text: {} }, { kind: "authority" }]) {
    expect(() => validateNativeTaskPoll({ ...withPlan, task: { ...task, plans: [{ ...plan, ...change }] } }, task, -1)).toThrow();
  }
});

test("a transient evidence conflict while a turn is written is retried with bounded backoff before updates pause (H1)", () => {
  const busy = { status: 409, code: "NATIVE_EVIDENCE_UNAVAILABLE" };
  const delays = [0, 1, 2, 3, 4].map(failures => nativeTaskPollRetryDelay(busy, failures));
  expect(delays.slice(0, 4).every(delay => typeof delay === "number" && delay > 0)).toBe(true);
  expect(delays[1]!).toBeGreaterThan(delays[0]!);
  expect(delays[4]).toBeNull();
  expect(nativeTaskPollRetryDelay({ status: 409, code: "NATIVE_CURSOR_AHEAD" }, 0)).toBeNull();
  expect(nativeTaskPollRetryDelay({ status: 400, code: "NATIVE_CURSOR_INVALID" }, 0)).toBeNull();
  expect(nativeTaskPollRetryDelay(new Error("Unsupported task event response."), 0)).toBeNull();
});

test("Chat keeps the composer first, setup folded and the exact text file preview available", async () => {
  const { taskSetup, fileReview, folderOptions } = await import("../src/console/assets/chat/setup.js");
  const { bar } = await import("../src/console/assets/chat/bar.js");
  const can = { providers: [{ id: "stub", model: "fixed" }], scope: { tools: [] }, boundary: "Signed rules",
    limits: { maxPromptBytes: 16384, maxSteps: 256, steps: 64, maxTokens: 2048 } };
  const ai = { provider: "stub", model: null };
  const view = { can, ai, agent: "clinic", typed: "Hello", files: [], work: true };
  const form = String(bar(view, true));
  expect(form).toContain('id="c-in"');
  expect(form.indexOf('id="nativeTaskSubmit"')).toBeGreaterThan(form.indexOf('id="c-in"'));
  const setup = String(taskSetup(view));
  expect(setup).toContain('value="clinic"');
  expect(setup).toContain('id="nativeTaskProvider"');
  const rules = String(folderOptions({ ...view, task: null }));
  for (const text of ["Signed rules", "Check the work with"]) expect(rules).toContain(text);
  expect(rules).not.toContain("Maximum output tokens");
  const preview = String(fileReview({ ...view, chat: null, settings: {}, files: [{ name: "memo.txt", text: "Notes", bytes: 5 }] }));
  for (const text of ["Up to 20 text files.", "nativeTaskDraftBytes", "nativeTaskSubmittedText", "Notes", "Hello"]) expect(preview).toContain(text);
  expect(setup + rules + preview).not.toMatch(/<details[^>]*\\sopen/);
});

test("the first-run layout puts the prompt and Run task directly under the provider and keeps every caveat in closed disclosures", async () => {
  const { nativeTasksShell } = await import("../src/console/assets/nativeTasksView.js");
  const html = nativeTasksShell("default");
  const at = (text: string) => { const index = html.indexOf(text); expect(index, text).toBeGreaterThan(-1); return index; };
  expect(at('id="nativeTaskProvider"')).toBeLessThan(at('id="nativeTaskPrompt"'));
  expect(at('id="nativeTaskPrompt"')).toBeLessThan(at('id="nativeTaskSubmit"'));
  expect(at('id="nativeTaskSubmit"')).toBeLessThan(at('id="nativeTaskAttachmentsDisclosure"'));
  expect(at('id="nativeTaskSubmit"')).toBeLessThan(at('id="nativeTaskValidationSetup"'));
  // The truthfulness wording is kept, only folded away: each caveat sits inside a <details> that is closed by default.
  for (const caveat of ["Submission order: task text and text-file context first", "Up to 20 text files.", 'id="nativeTaskDraftBytes"',
    'id="nativeTaskBoundary"', 'id="nativeTaskLimits"', 'id="nativeTaskValidationSetup"']) {
    const before = html.slice(0, at(caveat));
    expect(before.lastIndexOf("<details"), caveat).toBeGreaterThan(before.lastIndexOf("</details>"));
  }
  expect(html).not.toMatch(/<details[^>]*\sopen/);
});

test("a permanent status-read failure reads as one plain line with the next step", async () => {
  const { NATIVE_TASK_READ_FAILED, NATIVE_TASK_SAMPLE_PROMPT } = await import("../src/console/assets/nativeTasks.js");
  expect(NATIVE_TASK_READ_FAILED).toBe("AMC could not check this task's record, so it cannot show a result. Try again with Refresh status, or run amc doctor in a terminal.");
  expect(NATIVE_TASK_SAMPLE_PROMPT.length).toBeGreaterThan(0);
  for (const text of [NATIVE_TASK_READ_FAILED, NATIVE_TASK_SAMPLE_PROMPT]) expect(text).not.toMatch(/certif|compliant|guarantee/i);
});

test("a signed-in demo viewer is told why public checks are unavailable, not asked to sign in", async () => {
  const { inspectNativeTaskValidation } = await import("../src/studio/nativeTaskValidation.js");
  const message = inspectNativeTaskValidation(undefined, true).message;
  expect(message).not.toMatch(/sign in/i);
  expect(message).toMatch(/demo tasks run with no tools/);
});

test("a message with too many words says what fits, and what works better in a folder or for a chat that goes on alone", async () => {
  const { pack } = await import("../src/console/assets/chat/ask.js");
  const state = { can: { providers: [{ id: "stub" }], limits: { maxPromptBytes: 262_144 } }, chat: null, folder: null, settings: {} };
  const ai = { provider: "stub", model: null }, note = (name: string, size: number) => ({ name, text: "a".repeat(size), bytes: size });
  expect(pack(state, "Read this.", [note("log.txt", 200_000)], ai).body?.prompt).toContain("a".repeat(200_000));
  const two = [note("a.txt", 200_000), note("b.txt", 148_150)];
  expect(pack(state, "Read this.", two, ai)).toEqual({ no: "This message has 340 KB of words. Up to 256 KB fit. Send the rest in a second message." });
  expect(pack({ ...state, folder: "digest" }, "Read this.", two, ai)).toEqual({ no: "This message has 340 KB of words. Up to 256 KB fit. "
    + "Put the text as a file into the folder of this chat and name it here. The AI then reads it in parts." });
  expect(pack({ ...state, settings: { detached: true } }, "a".repeat(17_000), [], ai)).toEqual({ no:
    "This message has 17 KB of words. Up to 16 KB fit when AMC keeps working after you leave. Send the rest in a second message." });
  expect(pack(state, "Read", Array.from({ length: 21 }, (_, index) => note(`${index}.txt`, 1)), ai)).toEqual({ no: "Up to 20 files fit into one message. Take some out." });
});
