import { afterEach, expect, test, vi } from "vitest";

const prefs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../../src/console/assets/choices.js", () => ({ chosen: (key: string) => prefs.get(key) }));
vi.mock("../../../src/console/assets/api.js", () => ({ installConsoleWorker: vi.fn(), withBase: (path: string) => path }));
vi.mock("../../../src/console/assets/look/parts/account.js", () => ({ macApp: () => false }));
vi.mock("../../../src/console/assets/look/noted.js", () => ({
  readNoted: async () => [{ id: "work", revision: 1, busy: true, at: Date.now() - 12 * 60000 }],
  stepsSoFar: async () => "3 steps"
}));

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); prefs.clear(); });

test("the person chooses which notices arrive, when, and whether they have a name and sound", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 6, 6, 10));
  const events = new EventTarget(), kept = new Map<string, string>(), sent = vi.fn();
  vi.stubGlobal("document", { title: "Chat", readyState: "loading", hidden: true, addEventListener: vi.fn() });
  vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key), setItem: (key: string, value: string) => kept.set(key, value), removeItem: (key: string) => kept.delete(key) });
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("BroadcastChannel", class extends EventTarget { close() {} });
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("navigator", { locks: { request: async (_: string, ...args: unknown[]) => (args.at(-1) as () => unknown)() },
    serviceWorker: { addEventListener: vi.fn(), getRegistration: async () => ({ active: { postMessage: sent } }) } });
  const { startNotices } = await import("../../../src/console/assets/look/notices.js");
  startNotices({ userId: "one", thisComputer: true });
  const ready = async (revision: number, needs = false) => {
    events.dispatchEvent(new CustomEvent("amc-answer-ready", { detail: { id: "one", ok: true, revision, needs, name: "My chat" } }));
    await vi.advanceTimersByTimeAsync(1);
  };
  prefs.set("messages.answer-ready", "never").set("messages.needs-me", false);
  await ready(1);
  await ready(2, true);
  expect(sent).not.toHaveBeenCalled();
  prefs.set("messages.answer-ready", "always");
  await ready(3);
  expect(sent.mock.calls[0]?.[0]).toMatchObject({ notice: { text: "Your answer is ready.", silent: true, always: true } });
  prefs.set("messages.needs-me", true).set("messages.show-names", true).set("messages.sound", true);
  await ready(4, true);
  expect(sent.mock.calls[1]?.[0]).toMatchObject({ notice: { text: "An AI asks you something: My chat.", silent: false } });
  prefs.set("messages.progress", "10m");
  await vi.advanceTimersByTimeAsync(30000);
  expect(sent.mock.calls[2]?.[0]).toMatchObject({ notice: { tag: "work", text: expect.stringContaining("12 minutes, 3 steps") } });
  prefs.set("messages.quiet", "09:00-11:00");
  await ready(5);
  expect(sent).toHaveBeenCalledTimes(3);
  expect(kept.get("amc-news-held")).toBe("1");
  events.dispatchEvent(new Event("pagehide"));
});
