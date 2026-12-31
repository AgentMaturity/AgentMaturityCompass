import { afterEach, expect, test, vi } from "vitest";
import * as api from "../../src/console/assets/api.js";
import * as choices from "../../src/console/assets/choices.js";
import * as frame from "../../src/console/assets/look/frame.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

test("Settings shows the monthly spending while a local program is still answering", async () => {
  const events = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  vi.stubGlobal("document", { ...events, documentElement: { dataset: {} } });
  vi.stubGlobal("window", events);
  vi.stubGlobal("addEventListener", events.addEventListener);
  vi.stubGlobal("removeEventListener", events.removeEventListener);
  vi.stubGlobal("MutationObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("location", new URL("http://localhost/console/settings#ai"));
  const me = { roles: ["OPERATOR"], nativeCsrfToken: "visit", settings: {} };
  const chosen = choices.chosen;
  vi.spyOn(choices, "chosen").mockImplementation(id => id === "limit.month-usd" ? 1 : chosen(id));
  const start = vi.spyOn(frame, "start").mockResolvedValue(undefined);
  let answer!: (value: object) => void;
  const programs = new Promise(resolve => { answer = resolve; });
  const read = vi.spyOn(api, "apiNativeRequest").mockImplementation(async path => {
    if (path === "/api/v1/settings") return { settings: [], groups: [{ id: "ai", title: "AIs and thinking" }] };
    if (path === "/api/v1/native-tasks/options") return { providers: [{ id: "lmstudio", local: true }] };
    return programs;
  });
  vi.spyOn(api, "apiGet").mockImplementation(async path => path === "/api/v1/settings/month"
    ? { data: { month: { usd: 3.5, since: Date.now() } } } : {});
  await import("../../src/console/assets/preferences.js");
  const { load, mount, render } = start.mock.calls[0]![0] as unknown as {
    load: (api: object) => Promise<object>;
    render: (state: object) => unknown;
    mount: (main: object, api: object) => () => void;
  };
  const state = await load({ me });
  expect(read).toHaveBeenCalledTimes(1);
  expect(String(render(state))).toContain('id="set-find"');
  const draw = (patch: object) => Object.assign(state, patch);
  const leave = mount({ ...events, querySelector: () => null }, { state, me, set: draw, draw });
  try {
    await vi.waitFor(() => expect(String(render(state))).toContain("3.50 dollars"));
    expect(String(render(state))).toContain("of 1 dollar.");
    expect(read).toHaveBeenCalledWith("/api/v1/a4/connections/keys", expect.objectContaining({ body: { action: "programs" } }));
    expect(String(render(state))).toContain("Looking over your set-up");
    answer({ programs: [{ provider: "lmstudio", models: [{ id: "local" }] }] });
    await vi.waitFor(() => expect(String(render(state))).toContain("Nothing needs you."));
  } finally { leave(); }
});
