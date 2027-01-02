/** The tool programs on the Connections page: each state in words, and the steps with the hands of a person. */
import { describe, expect, test } from "vitest";
import { view } from "../../../src/console/assets/connections/view.js";
import { acts } from "../../../src/console/assets/connections/actions.js";
import { removeBox } from "../../../src/console/assets/connections/servers.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { answer } from "./connectionsStandIn.js";

const sha256 = "b".repeat(64);
const notes = { id: "notes", scope: "user", transport: "stdio", state: "reviewed", use: "on", tools: ["add_note", "delete_note"], kinds: ["WRITE_LOW", "WRITE_HIGH"],
  timing: { callMs: 30000, allMs: 60000, loading: "by-itself" }, tokens: 120,
  sha256, path: "/home/mcp/notes.json", runs: "/usr/bin/node /home/notes.js", keys: ["NOTES_KEY"], reviewed: true, signatureValid: null };
const calendar = { ...notes, id: "calendar", scope: "project", transport: "streamable-http", use: "off", runs: "https://calendar.example/mcp", keys: [], tools: ["list"], kinds: ["READ_ONLY"] };
const base = { view: "servers", direct: true, me: { userId: "a", roles: ["OWNER"] }, can: { providers: [], demo: false }, stop: { kills: [] }, mcp: { servers: [notes, calendar], problems: [] as unknown[] } };
const page = (more: object = {}) => String(view({ ...base, ...more }));
const one = (server: object, more: object = {}) => page({ open: "user:notes", mcp: { servers: [{ ...notes, ...server }], problems: [] }, ...more });
const check = (text: string) => {
  expect(text.match(/<h1\b/g)).toHaveLength(1);
  expect(text.match(/class="btn go\b/g)).toHaveLength(1);
  expect(text).not.toMatch(/undefined|null|NaN|\[object|<script/);
  for (const [, name] of text.matchAll(/data-act="([^"]+)"/g)) if (!name!.startsWith("amc-")) expect(Object.hasOwn(acts, name!), name).toBe(true);
  return text;
};

test("the list shows every tool program with its state and a switch", () => {
  const list = check(page());
  expect(list).toContain("Also called MCP servers.");
  expect(list).toContain("On. Each new chat in this folder starts it.");
  expect(list).toContain("Off. Your yes to its tools stays.");
  expect(list).toContain('href="./integrations?view=servers&amp;name=user%3Anotes"');
  expect(list.match(/role="switch"/g)).toHaveLength(2);
  expect(check(page({ mcp: { servers: [], problems: [] } }))).toContain("None yet.");
  expect(check(page({ mcp: { servers: [], problems: [{ id: "shop", scope: "user", reasonCode: "INVALID" }] } }))).toContain("AMC could not read the settings of shop. It does not start.");
});

test.each([
  [{}, {}, "On. Each new chat in this folder starts it."], [{ use: "must" }, {}, "On. A chat does not start without it."],
  [{ state: "not-here" }, {}, "Not allowed here yet. Look at its tools first."], [{ state: "changed" }, {}, "Changed since your yes. Look at its tools again."],
  [{ state: "not-trusted" }, {}, "This computer does not trust this folder yet"],
  [{}, { tried: { "user:notes": { state: "works", tools: 2, ms: 410 } } }, "Works. Two tools, 0.4 seconds."],
  [{}, { tried: { "user:notes": { state: "failed", why: "<script>gone</script>" } } }, "&lt;script&gt;gone"],
  [{ transport: "streamable-http" }, { tried: { "user:notes": { state: "sign-in" } } }, "Wants a sign-in."]
])("one tool program %#", (server, more, words) => {
  const text = check(one(server, more));
  expect(text).toContain(words);
  expect(text).toContain("Small changes");
  expect(text.includes('data-act="serverTry"')).toBe(!("state" in server));
});

test("a changed program says so on its button, and what it did stands there in words", () => {
  expect(check(one({ state: "changed" }))).toContain("Look at what changed");
  expect(check(one({}, { tried: { "user:notes": { state: "changed" } } }))).toContain("Look at what changed");
  expect(check(one({}))).toContain("Look at its tools");
  const uses = { "user:notes": { days: 30, tools: [{ name: "<b>add</b>", says: "Used twice. Somebody said no once." }], notes: ["One chat went on without it, because it did not start."] } };
  const text = check(one({}, { uses }));
  for (const words of ["What it did", "The last 30 days in this folder", "&lt;b&gt;add&lt;/b&gt;", "Somebody said no once.", "One chat went on without it"]) expect(text).toContain(words);
  expect(check(one({}))).not.toContain("The last 30 days");
});

test("a service shows Sign in or Sign out, whichever fits", () => {
  const service = { transport: "streamable-http", runs: "https://notion.example/mcp" };
  const out = check(one({ ...service, signedIn: false })), signedIn = check(one({ ...service, signedIn: true }));
  expect(out).toContain("Wants a sign-in.");
  expect(out).toContain('data-act="serverSignIn"');
  expect(out).not.toContain('data-act="serverSignOut"');
  expect(signedIn).toContain('data-act="serverSignOut"');
  expect(signedIn).not.toContain('data-act="serverSignIn"');
  expect(check(one({}))).not.toContain("serverSign");
});

test("others read why it is not here, and the box before a removal says what stays", () => {
  for (const more of [{ mcp: null, direct: false }, { me: { userId: "b", roles: ["OPERATOR"] } }, { remote: true }, { can: { providers: [], demo: true } }]) {
    const text = String(view({ ...base, ...more }));
    expect(text).not.toMatch(/data-act="server|\/home\//);
  }
  expect(page({ mcp: null })).toContain("AMC could not read your tool programs.");
  expect(check(page({ open: "user:gone" }))).toContain("AMC has no such tool program.");
  const box = String(removeBox(notes));
  expect(box).toContain("Its saved keys stay, because something else may use them: NOTES_KEY.");
  expect(box).toContain('type="password"');
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Tool programs", { timeout: BUSY_MAC }, () => {
  for (const [colorScheme, width] of [["dark", 1440], ["light", 390]] as const) test(`try, switch off and remove · ${colorScheme} ${width}`, async () => {
    const browser = await startBrowser();
    const sent: [string, unknown][] = [];
    try {
      await withLook(browser, async ({ page: tab, console: home, trouble }) => {
        await tab.setViewportSize({ width, height: 844 });
        await tab.route("**/api/v1/mcp/servers/**", (route) => {
          const request = route.request(), what = request.url().split("/").at(-1)!;
          sent.push([decodeURIComponent(new URL(request.url()).pathname.split("/").at(-2)!) + " " + what, request.postDataJSON()]);
          if (what === "uses") return route.fulfill({ json: { ok: true, data: { days: 30, tools: [{ name: "add_note", says: "Used twice." }], notes: [] } } });
          expect(Boolean(request.headers()["x-amc-native-csrf"])).toBe(true);
          return route.fulfill({ json: { ok: true, data: what === "try" ? { state: "works", tools: 2, ms: 410 } : what === "switch" ? { use: "off" }
            : { removed: true, tools: 2, signedOut: false, keys: ["NOTES_KEY"] } } });
        });
        await tab.goto(`${home}/integrations?view=servers`);
        await tab.getByRole("link", { name: "notes" }).click();
        await tab.getByRole("button", { name: "Try it" }).press("Enter");
        await tab.getByText("Works. Two tools, 0.4 seconds.").first().waitFor();
        await tab.getByRole("button", { name: "What it did" }).press("Enter");
        await tab.getByText("Used twice.", { exact: true }).waitFor();
        sent.length = 1;
        const onOff = tab.getByRole("switch", { name: "notes in new chats" });
        await onOff.press("Space");
        await tab.getByRole("switch", { name: "notes in new chats", checked: false }).waitFor();
        expect(await onOff.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await tab.getByRole("button", { name: "Remove it" }).click();
        await tab.getByLabel("Your password").fill("made-up");
        await tab.getByRole("dialog").getByRole("button", { name: "Remove it" }).click();
        await tab.getByText("notes is removed. Its saved keys are still there: NOTES_KEY.").first().waitFor();
        expect(await tab.getByRole("link", { name: "notes" }).count()).toBe(0);
        expect(sent).toEqual([["user:notes try", { sha256 }], ["user:notes switch", { sha256, to: "off" }], ["user:notes remove", { sha256, password: "made-up" }]]);
        expect(trouble).toEqual([]);
      }, { colorScheme }, { instead: (path, method, ...rest) => path === "/api/v1/mcp/servers" ? { status: 200, body: { ok: true, data: base.mcp } } : answer(path, method, ...rest) });
    } finally { await browser.close(); }
  });

  test("sign out names the other program first, and Stay signed in changes nothing", async () => {
    const browser = await startBrowser(), sent: unknown[] = [];
    const service = (id: string) => ({ ...notes, id, transport: "streamable-http", runs: "https://notion.example/mcp", keys: [], signedIn: true });
    try {
      await withLook(browser, async ({ page: tab, console: home, trouble }) => {
        await tab.route("**/api/v1/mcp/servers/**", (route) => {
          const body = route.request().postDataJSON() as { sure?: boolean };
          sent.push(body);
          return route.fulfill({ json: { ok: true, data: { state: body.sure ? "signed-out" : "asks", others: ["wiki"], ...(body.sure ? { recorded: true } : {}) } } });
        });
        await tab.goto(`${home}/integrations?view=servers&name=user%3Apages`);
        const out = tab.getByRole("button", { name: "Sign out" }), box = tab.getByRole("dialog");
        await out.press("Enter");
        await box.getByText("wiki uses the same sign-in, so it ends there too.").waitFor();
        await box.getByRole("button", { name: "Stay signed in" }).press("Enter");
        await box.waitFor({ state: "hidden" });
        expect(sent).toEqual([{ sha256 }]);
        await out.press("Enter");
        await box.getByRole("button", { name: "Sign out" }).press("Enter");
        await tab.getByText("You are signed out of pages on this computer.").first().waitFor();
        await tab.getByRole("button", { name: "Sign in", exact: true }).waitFor();
        expect(sent).toEqual([{ sha256 }, { sha256 }, { sha256, sure: true }]);
        await tab.getByRole("link", { name: "Tool programs" }).click();
        await tab.getByText("Wants a sign-in.").nth(1).waitFor();
        expect(trouble).toEqual([]);
      }, { colorScheme: "dark" }, { instead: (path, method, ...rest) => path === "/api/v1/mcp/servers" ? { status: 200, body: { ok: true, data: { servers: [service("pages"), service("wiki")].map((one) => ({ ...one, signedIn: !sent.some((body) => (body as { sure?: boolean }).sure) })), problems: [] } } } : answer(path, method, ...rest) });
    } finally { await browser.close(); }
  });
});

test("In my folders explains each choice, including when the switch cannot be used", () => {
  expect(one({ use: "on" })).toContain("Off means that no chat, no run and no editor starts it");
  expect(one({ use: "nowhere" })).toContain("Switch it on, and each folder counts as it was before.");
  const unread = one({ use: "unknown" });
  expect(unread).toContain("amc mcp list");
  expect(unread).toMatch(/aria-label="notes in all my folders" disabled><i><\/i>Off/);
  expect(unread).toContain("You can still start it once");
  expect(one({ use: "unknown", state: "not-here" })).not.toContain("You can still start it once");
});
