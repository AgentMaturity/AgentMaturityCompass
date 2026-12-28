import { afterEach, expect, test, vi } from "vitest";
import { here } from "../../../src/console/assets/preferences/parts/here.js";
import { newerActs, startNewer } from "../../../src/console/assets/look/newer.js";

const request = vi.hoisted(() => vi.fn());
vi.mock("../../../src/console/assets/api.js", async original => ({
  ...await original<object>(), apiGet: async () => ({ version: "1.0.0" }), apiNativeRequest: request
}));
vi.mock("../../../src/console/assets/choices.js", async original => ({ ...await original<object>(), chosen: () => "weekly" }));
vi.mock("../../../src/console/assets/hpKit.js", async original => ({ ...await original<object>(), readApi: async () => ({}) }));
const person = { userId: "one", roles: ["OWNER"] };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); request.mockReset(); });

test("Settings opens after the local wait even while the weekly version check has no answer", async () => {
  vi.useFakeTimers();
  request.mockReturnValue(new Promise(() => {}));
  const opened = here.load(person);
  await vi.advanceTimersByTimeAsync(1500);
  expect(await opened).toEqual({ version: "1.0.0", config: {} });
  expect(request).toHaveBeenCalledOnce();
});

test("Close hides just the release that was on screen", async () => {
  const line = vi.fn(), saved = new Map<string, string>();
  vi.stubGlobal("document", { body: { dataset: { page: "home" } }, getElementById: () => null, querySelector: () => ({ insertAdjacentHTML: line }) });
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key), setItem: (key: string, value: string) => saved.set(key, value) });
  request.mockResolvedValue({ newer: true, newest: "2.0.0", here: "1.0.0" });
  await startNewer(person);
  newerActs["amc-newer-close"]("2.0.0");
  await startNewer(person);
  expect(line).toHaveBeenCalledOnce();
  request.mockResolvedValue({ newer: true, newest: "2.0.1", here: "1.0.0" });
  await startNewer(person);
  expect(line).toHaveBeenCalledTimes(2);
  expect(line.mock.lastCall?.[1]).toContain("2.0.1");
});
