import type { Interface } from "node:readline";
import { afterEach, expect, it, vi } from "vitest";
import { readEvery } from "../src/console/assets/chat/everyWords.js";
import { createChatEvery } from "../src/setup/nativeChatEvery.js";
import { assertNotPaused } from "../src/studio/nativeTaskPause.js";
import type { NativeTaskDescriptor } from "../src/studio/nativeTaskDescriptors.js";

afterEach(() => { vi.useRealTimers(); });

it("counts the first question and stops when a different chat opens", () => {
  vi.useFakeTimers();
  const every = createChatEvery({ line: "" } as Interface, vi.fn(), fn => fn());
  const read = readEvery("1m for 2m 2 times status");
  if (!("words" in read)) throw new Error("Expected a repetition");
  every.start(read);
  every.answered(true);
  vi.advanceTimersByTime(60_000);
  expect(every.due()).toBe("status");
  every.answered(true);
  expect(every.line()).toBeNull();
  every.start(read);
  every.answered(true);
  every.otherChat();
  vi.advanceTimersByTime(60_000);
  expect(every.due()).toBeNull();
});

it("ends a repetition as soon as the next question would be too late", () => {
  vi.useFakeTimers();
  const every = createChatEvery({ line: "" } as Interface, vi.fn(), fn => fn());
  every.start({ every: 60_000, length: 60_000, times: 3, words: "status" });
  every.answered(true);
  vi.advanceTimersByTime(60_000);
  expect(every.due()).toBe("status");
  every.answered(true);
  expect(every.line()).toBeNull();
});

it("reserves a paused chat for a message from its person", () => {
  const paused = { pausedByPerson: true } as NativeTaskDescriptor;
  expect(() => assertNotPaused(paused, true)).toThrow(/paused/);
  expect(() => assertNotPaused(paused, undefined)).not.toThrow();
  expect(() => assertNotPaused({} as NativeTaskDescriptor, true)).not.toThrow();
});

it("checks repetition limits before accepting a question", () => {
  for (const typed of ["0m check", "1m 501 times check", "1m for 8d check", "1m /help", "1m", "1m 1 times check"]) {
    expect(readEvery(typed)).toHaveProperty("no");
  }
});
