import { afterEach, expect, test, vi } from "vitest";
import { every, everyLine, stopEvery } from "../../../src/console/assets/chat/every.js";

const ask = vi.hoisted(() => vi.fn());
vi.mock("../../../src/console/assets/chat/ask.js", () => ({ ask, clean: (words: string) => words.trim() }));
vi.mock("../../../src/console/assets/chat/bar.js", () => ({ field: vi.fn(), keepDraft: vi.fn(), write: vi.fn() }));
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: () => ({ busy: false }) }));
vi.mock("../../../src/console/assets/chat/setup.js", () => ({ RESTS: "rest", setupProblem: () => "" }));
vi.mock("../../../src/console/assets/chat/turns.js", () => ({ moment: String }));
vi.mock("../../../src/console/assets/chat/waiting.js", () => ({ waitsIn: () => false }));

afterEach(() => { stopEvery(); vi.useRealTimers(); vi.unstubAllGlobals(); ask.mockReset(); });

test("the page stops when the next question would fall after the deadline", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => null });
  ask.mockResolvedValue(true);
  const state = { open: "one", ai: {}, files: [], chat: { task: {} } };
  const api = { state, set: vi.fn(), draw: vi.fn(), toast: vi.fn(), say: vi.fn() };
  await every(api, "/every 1m for 1m 3 times status");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ask.mock.calls.map(call => call[5])).toEqual([false, true]);
  expect(everyLine(state)).toBeFalsy();
  expect(vi.getTimerCount()).toBe(0);
});

test("a late answer belongs to the repetition that sent it", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { querySelector: () => null });
  let finish!: (value: boolean) => void;
  const first = new Promise<boolean>(resolve => { finish = resolve; });
  ask.mockReturnValueOnce(first).mockResolvedValue(true);
  const state = { open: "one", ai: {}, files: [], chat: { task: {} } };
  const api = { state, set: vi.fn(), draw: vi.fn(), toast: vi.fn(), say: vi.fn() };
  const pending = every(api, "/every 1m status");
  stopEvery();
  state.open = "two";
  await every(api, "/every 2m status");
  finish(false);
  await pending;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(ask.mock.calls.map(call => call[5])).toEqual([false, false, true]);
});
