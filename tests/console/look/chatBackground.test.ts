import { afterEach, expect, test, vi } from "vitest";
import { apiNativeRequest } from "../../../src/console/assets/api.js";
import { backgroundActs, backgroundPlace, followBackground } from "../../../src/console/assets/chat/background.js";

vi.mock("../../../src/console/assets/api.js", () => ({ apiNativeRequest: vi.fn() }));
vi.mock("../../../src/console/assets/chat/flow.js", () => ({ now: ({ chat }: { chat: object }) => chat }));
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
