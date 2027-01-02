import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FakeDocument, type FakeElement } from "../fakeDom.js";

/** The choices of a person on the pages (src/console/assets/choices.js), and how api.js brings them from and to the account. */
type Kept = Map<string, string>;
let kept: Kept, root: FakeElement, theme: ReturnType<typeof vi.fn>;

const storage = (map: Kept) => ({ getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => { map.set(key, value); }, removeItem: (key: string) => { map.delete(key); } });
/** The scripts as a page loads them: the copy is read once for each page. */
const page = async () => { vi.resetModules(); return import("../../../src/console/assets/choices.js"); };
const marks = () => ({ ...Object.fromEntries(root.attributes), ...root.dataset });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("addEventListener", vi.fn());
  kept = new Map();
  theme = vi.fn();
  const doc = new FakeDocument();
  root = doc.createElement("html");
  Object.assign(doc.body.dataset, { look: "new", page: "settings" });
  vi.stubGlobal("document", Object.assign(doc, { documentElement: root }));
  vi.stubGlobal("window", { dispatchEvent: vi.fn(), addEventListener: () => undefined, location: { pathname: "/console/settings", search: "" } });
  vi.stubGlobal("localStorage", storage(kept));
  vi.stubGlobal("amcUseTheme", theme);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a choice counts on this page at once, stays for the next page, and null goes back to what AMC came with", async () => {
  const one = await page();
  expect([one.chosen("chat.effort"), one.chosenHere()]).toEqual([undefined, {}]);
  one.useChoices({ "chat.effort": "high", "look.depth": "pro", "look.glass": false, "look.motion": false, "look.theme": "light" });
  expect(one.chosen("chat.effort")).toBe("high");
  expect(Object.fromEntries(kept)).toEqual({ "amc-depth": "pro", "amc-glass": "off", "amc-motion": "off", "amc-theme": "light", "amc-settings": '{"chat.effort":"high"}' });

  const next = await page();
  expect(next.chosenHere()).toEqual({ "chat.effort": "high", "look.depth": "pro", "look.glass": false, "look.motion": false, "look.theme": "light" });
  next.useChoices({ "chat.effort": null, "look.glass": null, "look.motion": true });
  expect(next.chosenHere()).toEqual({ "look.depth": "pro", "look.motion": true, "look.theme": "light" });
  expect(Object.fromEntries(kept)).toEqual({ "amc-depth": "pro", "amc-motion": "on", "amc-theme": "light" });
  expect(() => { (next.chosenHere() as Record<string, unknown>)["look.depth"] = "simple"; }).toThrow(TypeError);
});

test("the look of the page follows, also for a setting that has no code of its own", async () => {
  const { useChoices } = await page();
  useChoices({ "look.depth": "pro", "look.glass": false, "look.motion": false, "look.theme": "dark", "look.text": "large", "look.line-space": 1.6, "chat.effort": "low" });
  expect(marks()).toEqual({ depth: "pro", "data-solid": "", "data-calm": "", "data-look-text": "large", "data-look-line-space": "1.6" });
  useChoices({ "look.depth": null, "look.glass": true, "look.motion": null, "look.theme": null, "look.text": null, "look.line-space": null });
  expect(marks()).toEqual({ depth: "simple" });
  expect(theme.mock.calls).toEqual([["dark"], ["auto"]]);
});

test("the choices of the account take the place of the copy, and one that is not there any more goes", async () => {
  kept.set("amc-glass", "off").set("amc-depth", "pro").set("amc-settings", '{"look.text":"large","keys.send":"enter"}');
  const { adoptChoices, chosenHere } = await page();
  adoptChoices({ "look.text": "small", "chat.effort": "max" });
  expect(chosenHere()).toEqual({ "look.text": "small", "chat.effort": "max" });
  expect(marks()).toEqual({ depth: "simple", "data-look-text": "small" });
  expect(Object.fromEntries(kept)).toEqual({ "amc-settings": '{"look.text":"small","chat.effort":"max"}' });
});

test.each(["{oops", "[1,2]", "null", "3", '"words"'])("what another program wrote counts as nothing: %s", async (words) => {
  kept.set("amc-settings", words).set("amc-depth", "pro");
  const { chosenHere, useChoices } = await page();
  expect(chosenHere()).toEqual({ "look.depth": "pro" });
  useChoices({ "chat.effort": "low" });
  expect(kept.get("amc-settings")).toBe('{"chat.effort":"low"}');
});

test("without a place to keep them the choices hold for this page", async () => {
  const no = () => { throw new DOMException("blocked", "SecurityError"); };
  vi.stubGlobal("localStorage", { getItem: no, setItem: no, removeItem: no });
  const { chosen, chosenHere, useChoices } = await page();
  expect(chosenHere()).toEqual({});
  useChoices({ "chat.effort": "low", "look.glass": false });
  expect([chosen("chat.effort"), marks()]).toEqual(["low", { "data-solid": "" }]);
});

/* ---- who keeps them: this browser, or the account ---- */

type Values = Record<string, unknown>;
/** AMC, as far as these pages ask it. `settings`: what the sign-in brings. */
async function signedIn(me: { settings?: Values | null }, answer: (values: Values) => Response = () => Response.json({ ok: true, data: { settings: [] } })) {
  const { chosenHere } = await page(), api = await import("../../../src/console/assets/api.js"), sent: Values[] = [];
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    if (path === "/auth/me") return Response.json({ userId: "u1", username: "lena", roles: ["OWNER"], nativeCsrfToken: "one", ...me });
    expect([path, init.method]).toEqual(["/api/v1/settings", "PATCH"]);
    const { values } = JSON.parse(String(init.body)) as { values: Values };
    sent.push(values);
    return answer(values);
  });
  await api.whoami();
  return { ...api, chosenHere, sent };
}
/** What AMC answers when it keeps `values`: only settings for the pages, and the default is not a change. */
const keeps = (values: Values) => Response.json({ ok: true, data: { settings: Object.entries({ "look.depth": "simple", "chat.effort": "auto", ...values })
  .map(([id, value]) => ({ id, value, page: id.startsWith("look."), from: id in values ? "you" : "default" })) } });

test("without an account this browser keeps the choices, and AMC is not asked", async () => {
  kept.set("amc-depth", "pro");
  const { chosenHere, keepChoices, sent } = await signedIn({});
  expect(await keepChoices({ "chat.effort": "high" })).toBeNull();
  expect(chosenHere()).toEqual({ "look.depth": "pro", "chat.effort": "high" });
  expect(sent).toEqual([]);
});

test("an account without a change leaves the choices of the browser alone and takes them along with the first one", async () => {
  kept.set("amc-depth", "pro").set("amc-settings", '{"chat.effort":"low"}');
  let account: Values = {};
  const { chosenHere, getCurrentUser, keepChoices, sent } = await signedIn({ settings: null }, values => {
    account = { ...account, ...values };
    return keeps(account);
  });
  expect(chosenHere()).toEqual({ "look.depth": "pro", "chat.effort": "low" });
  await keepChoices({ "chat.effort": "high" });
  expect(getCurrentUser()).toHaveProperty("settings", { "look.depth": "pro" }); // from now on the account says what counts
  await keepChoices({ "look.glass": false });
  expect(sent).toEqual([{ "look.depth": "pro", "chat.effort": "low" }, { "chat.effort": "high" }, { "look.glass": false }]);
  expect(getCurrentUser()).toHaveProperty("settings", { "look.depth": "pro", "look.glass": false });
});

test("the choices of an account count in every browser, also over what this one had", async () => {
  kept.set("amc-depth", "pro").set("amc-glass", "off");
  const { chosenHere, keepChoices, sent } = await signedIn({ settings: { "look.text": "large" } }, keeps);
  expect([chosenHere(), marks()]).toEqual([{ "look.text": "large" }, { depth: "simple", "data-look-text": "large" }]);
  await keepChoices({ "look.depth": "pro" });
  expect(sent).toEqual([{ "look.depth": "pro" }]);
});

test("a change that AMC refuses goes back on the page and in the browser", async () => {
  kept.set("amc-depth", "pro");
  const { chosenHere, getCurrentUser, keepChoices } = await signedIn({ settings: null }, () => Response.json({ ok: false, error: "Another AMC window is saving your settings. Try again.", code: "BUSY" }, { status: 503 }));
  await expect(keepChoices({ "look.depth": "simple", "look.glass": false })).rejects.toMatchObject({ status: 503, code: "BUSY" });
  expect([chosenHere(), marks()]).toEqual([{ "look.depth": "pro" }, { depth: "pro" }]);
  expect(Object.fromEntries(kept)).toEqual({ "amc-depth": "pro" });
  expect(getCurrentUser()).toHaveProperty("settings", null);
});

test("the type, colours, dates and spacing reach the page and a reset clears every mark", async () => {
  const { useChoices } = await page();
  const choices = { "look.text-size": "125", "look.accent": "blue", "look.letters": "serif", "look.own-letters": "Georgia",
    "look.date-order": "day", "look.clock": "24h", "look.line-width": "wide", "look.density": "tight" };
  const resize = vi.fn(), font = vi.fn();
  vi.stubGlobal("amcUseSize", resize);
  vi.stubGlobal("amcUseLetters", font);
  useChoices(choices);
  useChoices({ "look.contrast": "always" });
  expect(marks()).toEqual({ "data-look-contrast": "always", "data-look-text-size": "125", "data-look-accent": "blue", "data-look-letters": "serif", "data-look-own-letters": "Georgia",
    "data-look-date-order": "day", "data-look-clock": "24h", "data-look-line-width": "wide", "data-look-density": "tight" });
  useChoices({ "look.contrast": null });
  useChoices(Object.fromEntries(Object.keys(choices).map(key => [key, null])));
  expect(marks()).toEqual({});
  expect(resize).toHaveBeenCalledTimes(4);
  expect(font).toHaveBeenCalledTimes(2);
});

test("the account controls the name and initials without leaving them in this browser", async () => {
  const { useChoices, chosenHere } = await page();
  const { shownAs } = await import("../../../src/console/assets/look/kit.js");
  const settings = { "account.shown-name": "Sam Fox", "account.letters": "S", "account.colour": "blue" };
  useChoices(settings);
  expect(shownAs({ settings })).toEqual({ name: "Sam Fox", letters: "S", colour: "blue" });
  expect(chosenHere()).toEqual({});
  expect(kept.size).toBe(0);
});

test("the date order and clock on the page change the same local moment", async () => {
  const { stamp } = await import("../../../src/console/assets/look/dates.js");
  const at = new Date(2026, 11, 5, 18, 7);
  Object.assign(root.dataset, { lookDateOrder: "year", lookClock: "24h" });
  expect(stamp(at)).toBe("2026-12-05, 18:07");
  Object.assign(root.dataset, { lookDateOrder: "month", lookClock: "12h" });
  expect(stamp(at)).toBe("Dec 5, 2026, 6:07\u00a0PM");
});
