import { afterEach, expect, test, vi } from "vitest";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { backgroundActs, backgroundPlace, followBackground } from "../../../src/console/assets/chat/background.js";

vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/chat/flow.js", async original => ({ ...await original<object>(), now: ({ chat }: { chat: object }) => chat }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); vi.useRealTimers(); });
const command = { id: "example", command: "report <today>", state: "runs", startedAt: Date.now(), output: "<report>" };
function page(taskId: string) {
  vi.useFakeTimers();
  const place = { contains: () => false, querySelectorAll: () => [], querySelector: () => null, innerHTML: "" };
  vi.stubGlobal("document", { getElementById: () => place });
  const api = { me: {}, toast: vi.fn(), state: { chat: { task: { taskId, state: "running" } } } };
  return { place, api };
}

test("a late Stop reply stays with the chat where it was requested", async () => {
  const { api, place } = page("first");
  let finish!: (result: { commands: object[] }) => void;
  const stop = new Promise<{ commands: object[] }>(resolve => { finish = resolve; });
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ commands: [command] }).mockReturnValueOnce(stop)
    .mockResolvedValueOnce({ commands: [{ ...command, command: "second" }] });
  followBackground(api);
  await Promise.resolve();
  expect(place.innerHTML).toContain("report &lt;today&gt;");
  backgroundActs["background-open"](command.id, undefined, api);
  expect(place.innerHTML).toContain("&lt;report&gt;");
  const pending = backgroundActs["background-stop"](command.id, undefined, api);
  api.state.chat = { task: { taskId: "second", state: "running" } };
  followBackground(api);
  await Promise.resolve();
  expect(place.innerHTML).toContain("second");
  finish({ commands: [{ ...command, state: "ended", ended: "stopped" }] });
  await pending;
  expect(place.innerHTML).toContain("second");
  expect(api.toast).not.toHaveBeenCalled();
});

test("the list clears when the chat has no more commands", async () => {
  const { api, place } = page("third");
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ commands: [command] }).mockResolvedValueOnce({ commands: [] });
  followBackground(api);
  await Promise.resolve();
  expect(place.innerHTML).toContain("report");
  followBackground(api);
  await Promise.resolve();
  expect(place.innerHTML).toBe("");
  expect(String(backgroundPlace({ task: api.state.chat.task, turns: [{ steps: [{ text: "job_start" }] }] }))).not.toContain("report");
});

test.each([
  ["done", 25, false, true], ["failed", 25, false, true], ["stopped", 25, false, false],
  ["done", 19, false, false], ["failed", 20, false, false], ["done", 25, true, false]
] as const)("news for a command that %s at %i while writing is %s", async (ended, endedAt, busy, news) => {
  const { api, place } = page("news");
  const dispatch = vi.fn();
  vi.stubGlobal("dispatchEvent", dispatch);
  Object.assign(api.state.chat, { turns: [{ at: 20 }], busy });
  Object.assign(api.state.chat.task, { updatedAt: 30 });
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ commands: [command] })
    .mockResolvedValueOnce({ commands: [{ ...command, state: "ended", ended, endedAt }] });
  followBackground(api);
  await vi.advanceTimersByTimeAsync(3000);
  expect(place.innerHTML.includes("Let the AI look at it")).toBe(news);
  expect(dispatch).toHaveBeenCalledTimes(Number(news));
  if (news) expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    type: "amc-answer-ready", detail: { command: ended, ok: ended === "done", revision: command.id }
  });
});

test("a hidden page reads background commands once in thirty seconds across redraws", async () => {
  const { api } = page("hidden");
  Object.assign(document, { hidden: true });
  vi.mocked(apiNativeRequest).mockResolvedValue({ commands: [command] });
  followBackground(api);
  await vi.advanceTimersByTimeAsync(15_000);
  followBackground(api);
  await vi.advanceTimersByTimeAsync(14_999);
  expect(apiNativeRequest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(apiNativeRequest).toHaveBeenCalledTimes(2);
});

test.each(["done", "failed", "stopped"])("the notice names how a background command ended (%s)", async ended => {
  const { api, place } = page("ending-" + ended), dispatch = vi.fn();
  vi.stubGlobal("dispatchEvent", dispatch);
  Object.assign(document, { querySelector: () => null });
  Object.assign(api.state.chat, { turns: [{ at: 1 }], busy: false });
  vi.mocked(apiNativeRequest).mockResolvedValueOnce({ commands: [command] })
    .mockResolvedValueOnce({ commands: [{ ...command, state: "ended", ended, endedAt: 2 }],
      ...(ended === "stopped" && { gaveWay: [command.command] }) });
  followBackground(api);
  await vi.advanceTimersByTimeAsync(3000);
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ type: "amc-answer-ready", detail: { command: ended, ok: ended === "done", revision: command.id } });
  expect(place.innerHTML.includes("AMC ended this chat for another one")).toBe(ended === "stopped");
});
