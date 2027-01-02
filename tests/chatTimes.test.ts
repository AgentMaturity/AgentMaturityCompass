/** How long the program behind a chat and one answer may run, and the words for it. */
import { afterEach, expect, test, vi } from "vitest";
import * as profile from "../src/leases/regulatedProfile.js";
import { answerStopWords, chatTimes, LONGEST_TIMES, timeWords } from "../src/studio/chatTimes.js";
import { lifetimeStopWords } from "../src/studio/nativeTaskGuidance.js";

const MINUTE = 60_000;
afterEach(() => { vi.restoreAllMocks(); });

test("a program runs for three hours and an answer for one, unless a signed plan allows a shorter pass", () => {
  const under = (minutes: number | null, verified = true) => {
    vi.spyOn(profile, "regulatedLeaseProfile").mockReturnValue({ regulated: true, maxLeaseTtlMs: minutes === null ? null : minutes * MINUTE, verified });
    const { lifetimeMs, turnTimeoutMs } = chatTimes("/a/workspace");
    return [lifetimeMs / MINUTE, turnTimeoutMs / MINUTE];
  };
  expect([under(null), under(null, false), under(480), under(180)]).toEqual([[180, 60], [180, 60], [180, 60], [180, 60]]);
  expect([under(120), under(60), under(1)]).toEqual([[120, 40], [60, 20], [1, 1 / 3]]);
});

test("the sentences name the time that counted", () => {
  expect([180, 120, 90, 60, 1, 1 / 3].map(minutes => timeWords(minutes * MINUTE))).toEqual(["3 hours", "2 hours", "90 minutes", "60 minutes", "1 minute", "1 minute"]);
  expect(answerStopWords(LONGEST_TIMES)).toBe("The answer worked for 60 minutes, so AMC stopped it. What was written stays. Send a message to go on.");
  expect(lifetimeStopWords({ lifetimeMs: 45 * MINUTE, turnTimeoutMs: 15 * MINUTE })({ withdrawn: [] }))
    .toBe("AMC ends the program behind a chat after 45 minutes, so the answer that was being written was stopped. No approval request was left pending. Send a message to go on. The action is asked for again.");
});
