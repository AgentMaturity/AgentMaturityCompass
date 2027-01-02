import type { Interface } from "node:readline";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HOW, lasts, readEvery } from "../src/console/assets/chat/everyWords.js";
import { createChatQuestions } from "../src/setup/nativeChatQuestion.js";
import { createChatEvery } from "../src/setup/nativeChatEvery.js";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

test.each([
  ["1m check", 60000, 28800000, 50], ["24h for 7d 500 times check", 86400000, 604800000, 500],
  ["1D for 1d 2x check", 86400000, 86400000, 2], ["10m for 2h 20 times check", 600000, 7200000, 20]
] as const)("reads /every %s", (typed, every, length, times) => {
  expect(readEvery(typed)).toEqual({ every, length, times, words: "check" });
});

test.each([
  ["0m check", "1 minute"], ["25h check", "24 hours"], ["30s check", "1 minute"], ["1m for 8d check", "7 days"],
  ["1m for 0m check", "7 days"], ["1m 1x check", "2 and 500"], ["1m 501 times check", "2 and 500"],
  ["10m for 5m check", "before the second"], ["1m /clear", "Only a question"], ["10m", HOW], ["later", HOW]
])("explains the limit for /every %s", (typed, why) => {
  expect(readEvery(typed)).toEqual({ no: expect.stringContaining(why) });
});

test("shows the repetition, names its interval and recognises each stop word", () => {
  expect(readEvery(" ")).toEqual({ show: true });
  for (const word of ["end", "STOP", "off"]) expect(readEvery(word)).toEqual({ off: true });
  expect([60000, 120000, 3600000, 172800000].map(lasts)).toEqual(["minute", "2 minutes", "hour", "2 days"]);
});

function fixture() {
  const terminal = { line: "" }, say = vi.fn(), run = createChatEvery(terminal as Interface, say, show => show());
  const start = () => run.start({ every: 60000, times: 3, length: 180000, words: "Check" });
  return { terminal, say, run, start };
}

test("leaving a chat ends its question exactly once", () => {
  const { run, start, say } = fixture();
  run.otherChat();
  expect(say).not.toHaveBeenCalled();
  start(); run.otherChat(); run.otherChat();
  vi.advanceTimersByTime(60000);
  expect([run.line(), run.due(), run.stop()]).toEqual([null, null, false]);
  expect(say.mock.calls).toEqual([["This is another chat, so AMC does not ask again."]]);
});

test("after sleep it asks once, waits another interval and finishes at the inclusive deadline", () => {
  const { run, start, say } = fixture();
  start(); run.answered(true);
  expect(run.line()).toContain("2 more times");
  vi.advanceTimersByTime(120000);
  expect(run.due()).toBe("Check");
  run.answered(true);
  expect(run.line()).toContain("once more");
  expect(run.due()).toBeNull();
  vi.advanceTimersByTime(60000);
  expect(run.due()).toBe("Check");
  run.answered(true);
  expect(say.mock.calls).toEqual([["That was the last time, so AMC does not ask again."]]);
  expect(run.due()).toBeNull();
});

test("ends an unanswered, interrupted or expired repetition", () => {
  const { run, start, say } = fixture();
  start(); expect(run.due()).toBeNull();
  start(); run.answered(false);
  start(); run.answered(true); vi.advanceTimersByTime(180001); expect(run.due()).toBeNull();
  expect(say.mock.calls.map(([line]) => line)).toEqual([
    "The last question did not get an answer, so AMC does not ask again.",
    "The last answer was not complete, so AMC does not ask again.",
    "The time is over, so AMC does not ask again."
  ]);
});

test("waits for an empty terminal and detaches the bell after Esc", () => {
  const { run, start, terminal, say } = fixture();
  const listeners = process.stdin.listenerCount("keypress");
  start(); run.answered(true);
  const bell = run.bell();
  terminal.line = "writing";
  try {
    vi.advanceTimersByTime(60000);
    process.stdin.emit("keypress", "", { name: "escape" });
    expect(bell.signal.aborted).toBe(false);
    terminal.line = "";
    vi.advanceTimersByTime(3000);
    expect(bell.signal.aborted).toBe(true);
  } finally { bell.shut(); }
  const next = run.bell();
  try { process.stdin.emit("keypress", "", { name: "escape" }); } finally { next.shut(); }
  expect(run.line()).toBeNull();
  expect(say.mock.calls).toEqual([["AMC does not ask again."]]);
  expect(process.stdin.listenerCount("keypress")).toBe(listeners);
});

test("a due question ends the empty input prompt without stashing the person's words", async () => {
  const { terminal, run, start } = fixture();
  const stash = vi.fn(() => vi.fn());
  const line = Object.assign(terminal, { question: vi.fn() });
  const questions = createChatQuestions({ terminal: line as unknown as Interface, display: { hold: vi.fn(), clear: vi.fn() },
    box: () => ({ stash, listen: vi.fn() }), notice: () => null, closed: () => false, forMessage: () => true });
  start(); run.answered(true);
  const bell = run.bell();
  try {
    const next = questions.question("Your words", bell.signal);
    expect(questions.waits()).toBe(true);
    vi.advanceTimersByTime(60_000);
    expect(await next).toBeNull();
    expect(questions.waits()).toBe(false);
    expect(run.due()).toBe("Check");
    expect(stash).not.toHaveBeenCalled();
  } finally { bell.shut(); }
});

test("dropping an approval restores the draft and gives no answer", async () => {
  const terminal = { question: vi.fn(), write: vi.fn() };
  const listen = vi.fn(), restore = vi.fn(), hold = vi.fn();
  const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const questions = createChatQuestions({ terminal: terminal as unknown as Interface, display: { hold, clear: vi.fn() },
    box: () => ({ stash: () => restore, listen }), notice: () => null, closed: () => false, forMessage: () => false });
  try {
    const answer = questions.answer("Allow?", new AbortController().signal, ["y", "n"]);
    expect(questions.waits()).toBe(true);
    expect(await questions.question("Next")).toBeNull();
    questions.drop();
    expect(await answer).toBeNull();
    expect(terminal.question).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledTimes(2);
    expect(hold).toHaveBeenLastCalledWith(false, "answer");
    expect(questions.waits()).toBe(false);
  } finally { output.mockRestore(); }
});
