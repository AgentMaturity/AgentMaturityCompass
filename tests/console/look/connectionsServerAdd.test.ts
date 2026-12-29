/** Adding a tool program on the page: the form, the start in full, each tool in words that come from outside, and the yes. */
import { readFileSync } from "node:fs";
import { manyActs, waitingOf } from "../../../src/console/assets/connections/serverMany.js";
import { describe, expect, test } from "vitest";
import { acts } from "../../../src/console/assets/connections/actions.js";
import { lineOf, wordsOf } from "../../../src/console/assets/connections/serverAdd.js";
import { view } from "../../../src/console/assets/connections/view.js";
import { answer } from "./connectionsStandIn.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";

const base = { view: "add-server", direct: true, me: { userId: "a", roles: ["OWNER"] }, can: { providers: [], demo: false }, stop: { kills: [] }, mcp: { servers: [], problems: [] } };
const check = (add?: object) => {
  const text = String(view({ ...base, add }));
  expect(text.match(/<h1\b/g)).toHaveLength(1);
  expect(text.match(/class="btn go\b/g)).toHaveLength(1);
  expect(text).not.toMatch(/undefined|null|NaN|\[object|<script|<img|amc mcp/);
  for (const [, name] of text.matchAll(/data-act="([^"]+)"/g)) if (!name!.startsWith("amc-")) expect(Object.hasOwn(acts, name!), name).toBe(true);
  return text;
};
const kinds = [{ kind: "READ_ONLY", then: "tried-out", people: 1 }, { kind: "WRITE_LOW", then: "asks", people: 1 }, { kind: "WRITE_HIGH", then: "asks", people: 2 }];
const tool = { name: "list_notes", says: "reads", words: "Lists notes", warning: null, argsWarning: null, canAllow: true, allowed: false, isNew: false, kind: "WRITE_HIGH" };
const seen = { seen: "d".repeat(64), tools: [tool, { ...tool, name: "delete_note", says: "deletes" }], kinds, fixed: false, already: false, more: false };
const tools = (more: object = {}, add: object = {}) => ({ step: "tools", id: "notes", full: "user:notes", saved: false, word: "w", marks: {}, seen: { ...seen, ...more }, ...add });
const start = { step: "start", id: "notes", full: "user:notes", saved: false, marks: {}, notes: [], asks: [], runs: { program: "/usr/bin/node", args: ["/home/notes.js", ""] } };

test.each([
  ["npx -y @scope/notes", ["npx", "-y", "@scope/notes"]], [`node "/My Notes/a.js" 'it'\\''s' ""`, ["node", "/My Notes/a.js", "it's", ""]],
  [String.raw`C:\tools\notes.exe /My\ Notes`, [String.raw`C:\tools\notes.exe`, "/My Notes"]], ["node a.js; rm $HOME | x", ["node", "a.js;", "rm", "$HOME", "|", "x"]], [" ", []], ['node "a', null]
])("a line becomes one program and its arguments: %s", (line, words) => {
  expect(wordsOf(line)).toEqual(words);
  if (words) expect(wordsOf(lineOf(words))).toEqual(words);
});

test("the form has three ways, names of keys and no field for a key", () => {
  const form = check();
  for (const words of ["An address", "A program on this computer", "Paste the text from the service", "Only for me", "For this folder", "Add a key"]) expect(form).toContain(words);
  expect(form).not.toContain('type="password"');
  const program = { step: "form", way: "program", name: "notes", address: "", line: "node a.js", keys: ["NOTES_KEY"], scope: "project", marks: {} };
  expect(check(program)).not.toContain("There is no key in it.");
  expect(check({ ...program, askKey: true })).toContain("There is no key in it.");
  expect(check({ ...program, way: "text", programs: [{ name: "<img src=x>", keys: [], why: "It uses SSE." }] })).toContain("&lt;img src=x&gt;");
  for (const more of [{ me: { userId: "b", roles: ["OPERATOR"] } }, { remote: true }, { mcp: null, direct: false }, { can: { providers: [], demo: true } }]) expect(String(view({ ...base, ...more }))).not.toMatch(/data-act="add/);
});

test("the ready services stand first, without the ones that are there already, and leave when the form is filled", () => {
  const services = [{ id: "notion", name: "Notion", what: "Finds pages.", wants: "You sign in." }, { id: "github", name: "GitHub", what: "Works with code.", wants: "It wants a key." }];
  const page = (saved: object[], add?: object) => String(view({ ...base, mcp: { servers: saved, problems: [], ready: services }, add }));
  expect(page([])).toMatch(/Ready to use[\s\S]*Notion[\s\S]*data-act="addReady" data-val="github"[\s\S]*These services belong to other companies\.[\s\S]*An address/);
  expect(page([{ id: "notion" }])).not.toContain("Choose Notion");
  expect(page([{ id: "notion" }, { id: "github" }])).not.toContain("Ready to use");
  expect(page([], { step: "form", way: "address", filled: true, name: "notion", address: "", keys: [], scope: "user", marks: {} })).not.toContain("Ready to use");
});

test("the whole start stands above the password, and a key that is missing comes first", () => {
  const program = check(start);
  for (const words of ["/usr/bin/node", "/home/notes.js", "(empty)", "outside the fence", "Your password"]) expect(program).toContain(words);
  const keyed = check({ ...start, runs: { address: "https://notes.example/mcp" }, asks: [{ name: "Authorization", saved: false }] });
  expect(keyed).toMatch(/data-mark="bearer0" checked/);
  expect(keyed).toContain("Save its keys first.");
  expect(check({ ...start, asks: [{ name: "NOTES_KEY", saved: true }] })).toContain("Write it again");
  expect(check({ ...start, unpinned: true })).toContain("AMC cannot tell you when it changes. Use it all the same.");
  expect(check({ ...start, why: "That did not work. <img src=x>" })).toContain("&lt;img src=x&gt;");
});

test("what changed since the yes stands beside its tool, before and now, also when nobody kept the old words", () => {
  const changed = { before: ["It stays here. <img src=x>"], now: ["Send it to a web page."] };
  const text = check(tools({ tools: [{ ...tool, allowed: true, changed, warning: "an instruction" }, { ...tool, name: "find_note", changed: true }], changes: { gone: ["old_note"], notes: ["AMC did not keep the words."] },
    instructions: { words: "Save at once.", warning: null, changed: { before: [], now: ["Save at once."] } } }, { saved: true }));
  expect(text).toMatch(/list_notes[\s\S]*Changed since your last yes[\s\S]*Before[\s\S]*<del>It stays here\. &lt;img src=x&gt;<\/del>[\s\S]*Now[\s\S]*<ins>Send it to a web page\.<\/ins>[\s\S]*AMC found: an instruction[\s\S]*find_note[\s\S]*Changed since your last yes[\s\S]*Lists notes/);
  for (const words of ["Read what changed, then decide again.", "Gone since your last yes: old_note.", "AMC did not keep the words.", "<ins>Save at once.</ins>"]) expect(text).toContain(words);
  expect(check(tools({ sameTools: true }, { saved: true }))).toContain("Its tools are the same as at your yes.");
  expect(check(tools())).not.toMatch(/<del>|<ins>|Gone since/);
});

test("each tool stands there in its own words, as words, with a warning and with what follows", () => {
  const text = check(tools({ tools: [{ ...tool, name: "a<script>", words: "<img src=x onerror=alert(1)>\\u202e", warning: "hidden characters" }, { ...tool, name: "b\\u200b", canAllow: false }], instructions: { words: "<img src=x>", warning: null } }));
  expect(text).toContain("&lt;img src=x onerror=alert(1)&gt;\\u202e");
  expect(text).toContain("AMC found: hidden characters");
  expect(text).toMatch(/id="add-tick1" data-mark="tick1" disabled/);
  for (const words of ["The program says: only reads.", "Reading only: tried out, not called", "Small changes: asks you first", "Bigger changes: asks two people", "house rules"]) expect(text).toContain(words);
  expect(text).not.toContain(" checked");
  const lighter = check(tools({}, { marks: { tick1: true, kind1: "READ_ONLY" } }));
  expect(lighter).toContain("This tool says that it can delete things. I treat it as reading all the same.");
  expect(check(tools({}, { marks: { kind1: "READ_ONLY" } }))).not.toContain("all the same");
  expect(check(tools({ tools: [] }))).toContain("It has no tools");
  expect(check(tools({ fixed: true, already: true }, { saved: true }))).toContain("Nothing changed since your yes.");
  const here = check(tools({ fixed: true, tools: [{ ...tool, allowed: true }, { ...tool, name: "new", isNew: true }] }, { saved: true }));
  expect(here).toContain("Allow them here too");
  expect(here).toContain("New since your last yes");
});

test("the sign-in: a tick before the name, the rights before the link, and only an address of the web", () => {
  const sign = (more: object, saved = false) => check({ step: "sign", id: "notion", full: "user:notion", saved, word: "w", marks: {}, sign: more });
  expect(sign({ state: "start" })).toContain("AMC does not see your password there.");
  const name = sign({ state: "name", host: "login.example.com" });
  expect(name).toContain("notion wants to know which program asks. AMC sends its name and this computer’s return address to <b>login.example.com</b>, and nothing about you.");
  expect(name).toMatch(/type="checkbox" id="sign-tell" required/);
  const open = sign({ state: "open", address: "https://notion.example/authorize?a=1&b=2", host: "notion.example", rights: ["read<b>"], more: true });
  expect(open.indexOf("read&lt;b&gt;")).toBeLessThan(open.indexOf("Open the sign-in page of notion.example"));
  expect(open).toContain('href="https://notion.example/authorize?a=1&amp;b=2" target="_blank" rel="noopener noreferrer"');
  expect(open).toContain("the service wants more rights now");
  expect(sign({ state: "open", address: "https://a.example", host: "a.example", rights: [], more: false })).toContain("does not say here which rights");
  expect(() => sign({ state: "open", address: "javascript:alert(1)", host: "a", rights: [], more: false })).toThrow(/cannot lead/);
  expect(sign({ state: "failed", why: "Nobody <i>finished</i>" }, true)).toContain("Nobody &lt;i&gt;finished");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Adding", { timeout: BUSY_MAC }, () => {
  for (const [colorScheme, width] of [["dark", 1440], ["light", 390]] as const) test(`with the keyboard, from the form to the yes · ${colorScheme} ${width}`, async () => {
    const browser = await startBrowser(), sent: [string, Record<string, unknown>][] = [];
    const saved = { id: "notes", scope: "user", transport: "stdio", state: "reviewed", use: "on", tools: ["delete_note"], kinds: ["WRITE_LOW"], sha256: "b".repeat(64), timing: { callMs: 30000, allMs: 60000, loading: "by-itself" }, path: "/home/mcp/notes.json", runs: "/usr/bin/node", keys: ["NOTES_KEY"] };
    let looks = 0;
    const plan = { word: "p".repeat(32), notes: [], name: "user:notes", id: "notes", saved: false, runs: { program: "/usr/bin/node", args: ["/My Notes/a.js"] }, keys: [{ name: "NOTES_KEY", saved: false }] };
    try {
      await withLook(browser, async ({ page: tab, console: home, trouble }) => {
        await tab.setViewportSize({ width, height: 844 });
        await tab.route("**/api/v1/mcp/servers/*", (route) => {
          const request = route.request(), what = request.url().split("/").at(-1)!;
          sent.push([what, request.postDataJSON()]);
          return route.fulfill({ json: { ok: true, data: what === "plan" ? { ...plan, keys: looks > 0 ? [{ name: "NOTES_KEY", saved: true }] : plan.keys } : what === "key" ? { saved: true }
            : what === "look" ? looks++ === 0 ? { state: "failed", why: "It ended." } : { state: "tools", word: "t".repeat(32), ...seen } : { name: "user:notes", tools: 1, on: true } } });
        });
        const press = (name: string) => tab.getByRole("button", { name, exact: true }).press("Enter");
        const fits = async () => { expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true); };
        await tab.goto(`${home}/integrations?view=add-server`);
        await press("A program on this computer");
        await tab.getByLabel("Name", { exact: true }).fill("Notes");
        await tab.getByLabel("What starts it").fill(`node "/My Notes/a.js"`);
        await press("Add a key");
        // What was written is still there after the page drew itself again.
        expect(await tab.getByLabel("What starts it").inputValue()).toBe(`node "/My Notes/a.js"`);
        await tab.getByLabel("Name of the key").fill("NOTES_KEY");
        await fits();
        await press("Go on");
        await tab.getByLabel("The key for NOTES_KEY").fill("made-up-key");
        expect(await tab.getByLabel("Your password").isDisabled()).toBe(true);
        await press("Save the key");
        await tab.getByLabel("Your password").fill("made-up");
        await tab.getByLabel("Your password").press("Enter");
        await tab.getByText("That did not work. It ended.").first().waitFor();
        expect(await tab.getByLabel("Your password").inputValue()).toBe("");
        await tab.getByLabel("Your password").fill("made-up");
        await press("Look at its tools");
        await tab.getByRole("checkbox", { name: "delete_note" }).press("Space");
        await tab.locator("#add-kind1").selectOption("WRITE_LOW");
        await tab.getByRole("checkbox", { name: /I treat it as a small change all the same/ }).press("Space");
        await fits();
        await press("Allow these tools");
        await tab.getByText("Saved. notes may use one tool here.").first().waitFor();
        expect(new URL(tab.url()).search).toBe("?view=servers&name=user%3Anotes");
        const filled = { name: "Notes", scope: "user", keys: ["NOTES_KEY"], command: "node", args: ["/My Notes/a.js"] }, look = { word: plan.word, password: "made-up" };
        expect(sent).toEqual([["plan", filled], ["key", { word: plan.word, name: "NOTES_KEY", value: "made-up-key" }], ["look", look], ["plan", filled], ["look", look],
          ["allow", { word: "t".repeat(32), seen: seen.seen, tools: [{ name: "delete_note", kind: "WRITE_LOW", sure: true }] }]]);
        expect(trouble).toEqual([]);
      }, { colorScheme }, { instead: (path, method, ...rest) => path === "/api/v1/mcp/servers" ? { status: 200, body: { ok: true, data: { servers: [saved], problems: [] } } } : answer(path, method, ...rest) });
    } finally { await browser.close(); }
  });

  test("the page waits for the sign-in and goes on to the tools by itself", async () => {
    const browser = await startBrowser(), sent: string[] = [];
    let looks = 0;
    try {
      await withLook(browser, async ({ page: tab, console: home, trouble }) => {
        await tab.route("**/api/v1/mcp/servers/*", (route) => {
          const what = route.request().url().split("/").at(-1)!, body = route.request().postDataJSON() as { tell?: boolean };
          sent.push(what);
          const open = { state: "open", word: "o".repeat(32), address: `${home}/integrations?practice=1`, host: "notion.example", rights: ["read_pages"], more: false };
          return route.fulfill({ json: { ok: true, data: what === "plan" ? { word: "p".repeat(32), notes: [], name: "user:notion", id: "notion", saved: false, runs: { address: "https://notion.example/mcp" }, keys: [] }
            : what === "look" ? { state: "sign-in", word: "s".repeat(32) } : what === "sign-in" ? body.tell ? open : { state: "name", host: "login.example.com", word: "n".repeat(32) }
            : looks++ < 1 ? open : { state: "tools", word: "t".repeat(32), ...seen } } });
        });
        await tab.goto(`${home}/integrations?view=add-server`);
        await tab.getByLabel("Name", { exact: true }).fill("Notion");
        await tab.getByLabel("Address").fill("https://notion.example/mcp");
        await tab.getByLabel("Address").press("Enter");
        await tab.getByLabel("Your password").fill("made-up");
        await tab.getByLabel("Your password").press("Enter");
        await tab.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
        await tab.getByRole("checkbox", { name: "Allow it" }).press("Space");
        await tab.getByRole("button", { name: "Go on" }).press("Enter");
        await tab.getByRole("link", { name: "Open the sign-in page of notion.example" }).waitFor();
        expect(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await tab.getByRole("heading", { name: "What may notion do?" }).waitFor();
        // The tools stay: nothing is asked any more.
        await tab.waitForTimeout(2_500);
        expect(await tab.getByRole("heading", { level: 1 }).textContent()).toBe("What may notion do?");
        expect(sent).toEqual(["plan", "look", "sign-in", "sign-in", "waiting", "waiting"]);
        expect(trouble).toEqual([]);
      }, { colorScheme: "light" }, { instead: (path, method, ...rest) => path === "/api/v1/mcp/servers" ? { status: 200, body: { ok: true, data: { servers: [], problems: [] } } } : answer(path, method, ...rest) });
    } finally { await browser.close(); }
  });
});

test("the tool programs page names the missing tick before starting any of the programs", async () => {
  const messages: string[] = [], all = [{ ...start, id: "notes", fetches: true }, { ...start, id: "plans" }];
  const state = { add: { step: "manyStart", all, marks: {} } };
  const api = { state, me: base.me, set: (next: object) => Object.assign(state, next), toast: (line: string) => { messages.push(line); } };
  expect(check(state.add)).toContain("notes fetches its program again");
  const field = { value: "for this test" };
  const press = () => manyActs.manyLook("", { querySelector: () => field }, api);
  await press();
  expect(messages).toEqual(["Tick the sentence beside notes first, or leave notes out."]);
  state.add.marks = { "0-on": false, "1-on": false };
  await press();
  expect(messages.at(-1)).toBe("Tick at least one program first.");
  expect(field.value).toBe("for this test");
});

test("only programs waiting for a look are offered together and at most ten at a time", () => {
  const waiting = Array.from({ length: 12 }, (_, id) => ({ id: String(id), state: "changed" }));
  const servers = [{ id: "closed", state: "not-trusted" }, { id: "done", state: "reviewed" }, ...waiting];
  expect(waitingOf({ servers })).toEqual(waiting.slice(0, 10));
  expect(readFileSync("src/console/assets/sw.js", "utf8")).toContain("assets/connections/serverMany.js");
});

test("the tools screen tells a person alone about the offer at the first call and a team about its house rules", () => {
  const alone = check(tools({ alone: true }));
  expect(alone).toContain("At the first call AMC offers you a paper");
  expect(alone).not.toContain('href="./house-rules"');
  expect(check(tools({ alone: false }))).toContain('href="./house-rules"');
});
