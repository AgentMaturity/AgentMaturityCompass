import { hooksView } from "../../../src/console/assets/hooks/view.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { failedReads, fits, mineBrowser } from "./mineBrowser.js";
import { takeView } from "../../../src/console/assets/hooks/take.js";
import { newHookView } from "../../../src/console/assets/hooks/form.js";
import { heading, triedWords } from "../../../src/console/assets/hooks/facts.js";

test("the page Hooks starts its own program and has words for every state", () => {
  expect(readFileSync("src/console/pages/hooks.html", "utf8")).toContain("./assets/hooksPage.js");
  const states = ["none", "works", "off", "folder-not-trusted", "turned-off", "waiting", "changed", "gone", "invalid"];
  expect(new Set(states.map(state => heading({ state, hooks: [{}], mine: null }).join(" "))).size).toBe(states.length);
  expect(triedWords({ answer: "refused", reason: "Not here.", milliseconds: 40, tool: "fs.write" })).toBe("It refused. It said: Not here. 40 ms. AMC made up an action with fs.write, and nothing was done.");
});

const mark = "a".repeat(64);
const hook = { id: "PreToolUse:1", sentence: "Before the AI writes a file, AMC runs guard.js. It may refuse.", mayRefuse: true, off: false, program: "guard.js", file: ".amc/hooks/guard.js",
  command: ["node", ".amc/hooks/guard.js"], matcher: "fs.write", seconds: 10, notes: [{ name: "why", text: "Keeps letters in their folder." }] };
/** The person has no hooks for all folders. */
const mine = { state: "none", why: "", path: "/home/rosa/.amc/hooks.json", mark: null, trustedBefore: false, allOff: false, hooks: [], files: [], changed: null, counts: "", here: false, leftOut: null };
const list = { mine, state: "changed", why: "Something is different.", path: "/home/rosa/letters/.amc/hooks.json", mark, trustedBefore: true, allOff: false, hooks: [hook, { ...hook, id: "PostToolUse:1", sentence: "After the AI runs a command, AMC runs note.js. It only watches.", program: "note.js", file: null }],
  counts: "A changed hook counts in the next chat.", files: [{ path: ".amc/hooks.json", sha256: mark, bytes: 40, text: "{\n}\n" }, { path: ".amc/hooks/guard.js", sha256: mark, bytes: 60, text: "<img src=x>\nprocess.exit(2);\n" }],
  changed: { kept: true, files: [{ path: ".amc/hooks/guard.js", diff: "--- a\n+++ b\n@@ -1 +1 @@\n-process.exit(0);\n+process.exit(2);" }] },
  organisation: { label: "acme #7", why: "Only your organisation can change these.", works: true, hooks: [{ ...hook, sentence: "Before the AI runs a command, AMC runs org-guard. It may refuse.", file: null, notes: [] }] } };

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  failedReads("hooks");
  mineBrowser("Read what changed, trust exactly that version and try it", async ({ page, console: base }) => {
    const sent: unknown[] = [];
    let now = list as Record<string, unknown>;
    await page.route("**/api/v1/hooks**", async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() === "POST") {
        const { password, ...body } = request.postDataJSON() as Record<string, unknown>;
        sent.push([path.split("/").at(-1), body, typeof password]);
        if (path.endsWith("/try")) return route.fulfill({ json: { ok: true, data: { answer: "refused", reason: "Not here.", milliseconds: 40, exitCode: 2, messages: "Not here.", tool: "fs.write" } } });
        now = { ...list, state: "works", changed: null, hooks: [{ ...hook, off: body.off === true }, list.hooks[1]] };
      }
      await route.fulfill({ json: { ok: true, data: now } });
    });
    await page.goto(base + "/hooks");
    const main = page.locator("#main");
    await main.getByText("Look at them again.").waitFor();
    await fits(page);
    expect(await main.locator(".k-file[open]").count()).toBe(2);
    expect(await main.locator("img").count()).toBe(0);
    expect(await main.locator(".k-new").textContent()).toContain("+process.exit(2);");
    expect(await main.locator("[data-act=k-try]").count()).toBe(0);
    await main.getByRole("button", { name: "Trust it" }).click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await main.getByText("You trust this version. A changed hook counts in the next chat.").waitFor();
    await main.getByRole("button", { name: "Try it" }).first().click();
    await main.getByText("It refused. It said: Not here.").waitFor();
    await fits(page);
    await main.getByRole("switch", { name: "Run guard.js" }).click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await main.getByText("Switched off. A changed hook counts in the next chat.").waitFor();
    await main.getByText("One is switched off.").waitFor();
    expect(await main.getByRole("switch", { name: "Run guard.js" }).getAttribute("aria-checked")).toBe("false");
    await main.getByRole("switch", { name: "All hooks off for now" }).click();
    await page.getByRole("heading", { name: "Switch all hooks off for now" }).waitFor();
    await page.keyboard.press("Escape");
    expect(sent).toEqual([["decision", { decision: "trust", mark }, "string"], ["try", { hook: "PreToolUse:1", mark }, "undefined"],
      ["switch", { hook: "PreToolUse:1", off: true, mark }, "string"]]);
    await main.getByRole("button", { name: "Read again" }).click();
    await main.getByText("This is how it is now.").waitFor();
    await main.getByRole("button", { name: "Stop trusting it" }).click();
    await page.getByText("Then AMC refuses every action of an AI in this folder").waitFor();
  });

  mineBrowser("Make a hook by the form, read what AMC writes, and add it", async ({ page, console: base }) => {
    const sent: unknown[] = [], shown = { sentence: "Before the AI reads a file, AMC runs keep-away.sh. It may refuse.", writes: [{ path: ".amc/hooks/keep-away.sh", text: "# <img src=x>\nexit 0\n" }, { path: ".amc/hooks.json", text: "{}\n" }],
      beside: [{ path: ".amc/hooks/old.sh", text: "exit 0\n" }], warnings: ["It looks at the names in the action."], counts: "The next chat has it.", mark };
    await page.route("**/api/v1/hooks**", async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() !== "POST") return route.fulfill({ json: { ok: true, data: path.endsWith("/form") ? { not: null, formatters: [{ name: "gofmt", path: "/opt/bin/gofmt", endings: ["go"], note: null }] } : { ...list, state: "none", hooks: [], files: [], changed: null, trustedBefore: false, mark: null } } });
      const { password, ...body } = request.postDataJSON() as Record<string, unknown>;
      sent.push([path.split("/").at(-1), body, typeof password]);
      await route.fulfill({ json: { ok: true, data: path.endsWith("/add") ? list : shown } });
    });
    await page.goto(base + "/hooks");
    const main = page.locator("#main");
    await main.getByRole("link", { name: "New hook" }).click();
    await main.getByText("What should it do?").waitFor();
    await fits(page);
    await main.getByLabel("Files and folders").fill(".env\n\n letters/private ");
    await main.locator("form[data-val=keep]").getByRole("button", { name: "Look at it" }).click();
    await main.getByText("This is what AMC writes.").waitFor();
    expect(await main.locator(".k-file[open]").count()).toBe(2);
    expect(await main.locator("img").count()).toBe(0);
    await fits(page);
    await main.getByRole("button", { name: "Change it" }).click();
    expect(await main.getByLabel("Files and folders").inputValue()).toContain("letters/private");
    await main.locator("form[data-val=format]").getByRole("button", { name: "Look at it" }).click();
    await main.getByRole("button", { name: "Add it" }).click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await main.getByText("Your hook is here.").waitFor();
    const format = { kind: "format", formatter: "gofmt" };
    expect(sent).toEqual([["form", { form: { kind: "keep", names: [".env", "letters/private"] } }, "undefined"], ["form", { form: format }, "undefined"], ["add", { form: format, mark }, "string"]]);
  });

  mineBrowser("Tick the hooks of another program, take them over, and take them back", async ({ page, console: base }) => {
    const sent: unknown[] = [], theirs = { program: "Claude Code", place: ".claude/settings.json", everywhere: false, event: "PreToolUse", tools: "Bash", line: "sh ~/guard.sh '<img src=x>'", notes: [] as string[], ready: false };
    let last: unknown = null;
    const imports = () => ({ not: null, last, closed: [{ place: "~/.codex/config.toml", why: "AMC did not open it." }],
      hooks: [{ ...theirs, id: "1".repeat(16), verdict: "fits" }, { ...theirs, id: "2".repeat(16), verdict: "no", event: "PostToolUse", line: "npx prettier", notes: ["An AI could change it."], ready: true }] });
    await page.route("**/api/v1/hooks**", async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      if (request.method() !== "POST") return route.fulfill({ json: { ok: true, data: path.endsWith("/import") ? imports() : list } });
      const { password, ...body } = request.postDataJSON() as Record<string, unknown>;
      sent.push([path.split("/").at(-1), body, typeof password]);
      last = path.endsWith("/undo") ? null : { hooks: 1, at: 1 };
      await route.fulfill({ json: { ok: true, data: path.endsWith("/form") ? { sentence: "AMC takes over 1 hook.", why: null, writes: [{ path: ".amc/hooks/guard.sh", text: "exit 0\n" }], beside: [], warnings: [], counts: "The next chat has it.", mark } : list } });
    });
    await page.goto(base + "/hooks?take=1");
    const main = page.locator("#main");
    await main.getByText("1 of 2 fit.").waitFor();
    await fits(page);
    expect(await main.getByRole("checkbox").count()).toBe(1);
    expect(await main.locator("img").count()).toBe(0);
    expect(await main.getByRole("link", { name: "Make the ready hook" }).getAttribute("href")).toContain("new=1");
    await main.getByRole("button", { name: "Look at what I ticked" }).click();
    await page.getByText("Tick at least one hook first.").waitFor();
    await main.getByRole("checkbox").check();
    await main.getByRole("button", { name: "Look at what I ticked" }).click();
    await main.getByText("This is what AMC writes.").waitFor();
    await main.getByRole("button", { name: "Choose again" }).click();
    expect(await main.getByRole("checkbox").isChecked()).toBe(true);
    await main.getByRole("button", { name: "Look at what I ticked" }).click();
    await main.getByRole("button", { name: "Take them over" }).click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await main.getByText("Your hooks are here.").waitFor();
    await page.goto(base + "/hooks?take=1");
    await main.getByRole("button", { name: "Take it back" }).click();
    await page.locator("#q-word").fill(randomUUID());
    await page.locator("#q-word").press("Enter");
    await main.getByText("The hooks are as they were before.").waitFor();
    const form = { kind: "import", ids: ["1".repeat(16)] };
    expect(sent).toEqual([["form", { form }, "undefined"], ["form", { form }, "undefined"], ["add", { form, mark }, "string"], ["undo", { everywhere: false }, "string"]]);
  });
}

test.each(["PostToolUse", "Stop", "PreToolUse"])("the %s hook card offers an after-edit check only after work", event => {
  const hook = { id: "one", event, verdict: "fits", notes: [], line: "npm run format", ready: true, program: "Code", place: "here" };
  const shown = String(takeView({ hooks: [hook], closed: [], typed: {} }));
  expect(shown).toContain(hook.line);
  expect(shown.includes("Checks after a change")).toBe(event !== "PreToolUse");
});

test("personal hooks offer Try it only where they can run", () => {
  const page = (leftOut: string | null) => String(hooksView({ ...list, state: "none", hooks: [], changed: null, files: [], organisation: null,
    mine: { ...list, state: "works", leftOut, here: !leftOut, changed: null, hooks: [{ ...hook, stopped: "The program stands in a project." }] } }));
  expect(page(null)).toContain("Try it");
  expect(page(null)).toContain("The program stands in a project.");
  for (const why of ["Your organisation switched hooks of people off", "This project is regulated"]) {
    expect(page(why)).toContain(why);
    expect(page(why)).not.toContain("Try it");
  }
});

test.each([[true, "Yours for all folders run here."], [false, "Yours for all folders are off here."]] as const)(
  "a folder with no hooks shows whether personal hooks run here (%s)", (here, sentence) => {
    expect(heading({ state: "none", hooks: [], mine: { hooks: [hook], here } })).toEqual(["This folder has no hooks.", sentence]);
  });

test("a folder without hooks offers the first one", () => {
  expect(heading({ state: "none", hooks: [], mine: null })).toEqual(["No hooks yet.", "Let your own program check each step."]);
});

test.each([["not", "Only in this folder", "In all my folders"], ["notEverywhere", "In all my folders", "Only in this folder"]])(
  "the hook form explains the unavailable choice %s", (key, shut, open) => {
    const page = String(newHookView({ start: { [key]: "An owner must sign.", formatters: [] }, typed: {} }));
    expect(page).toContain("“" + shut + "” is not open now. An owner must sign.");
    expect(page).toContain(">" + open + "</option>");
    expect(page).not.toContain(">" + shut + "</option>");
  });

test("the hook form names where hooks for all folders live", () => {
  expect(String(newHookView({ start: { formatters: [] }, typed: {} }))).toContain("Hooks for all folders stand in AMC");
});

test("a new hook links to Folders for trust and explains an organisation's decision in words", () => {
  const form = (not: string) => String(newHookView({ start: { not, formatters: [] }, typed: {} }));
  const first = form("Trust this folder first. In a terminal: amc trust workspace.");
  expect(first).toContain("Trust this folder first.");
  expect(first).toMatch(/href="\.\/folders\?back=[^"]+">Open Folders<\/a>/);
  expect(first).not.toContain("amc trust workspace");
  const closed = form("Your organisation switched hooks off.");
  expect(closed).toContain("Your organisation switched hooks off.");
  expect(closed).not.toContain("Open Folders");
});

test("each place for an imported hook has its own ticks and undo, and a regulated folder offers only itself", () => {
  const hook = { id: "one", event: "Stop", verdict: "fits", notes: [], line: "true", ready: false, program: "Claude Code", place: "~/.claude/settings.json", everywhere: true };
  const page = (notEverywhere: string | null) => String(takeView({ hooks: [hook, { ...hook, id: "two", everywhere: false }, { ...hook, id: "three", taken: true }],
    closed: [], typed: {}, notEverywhere, last: { hooks: 2 }, lastEverywhere: { hooks: 1 } }));
  const both = page(null);
  expect(both).toContain('data-where="all"');
  expect(both).toContain('data-where=""');
  expect(both).toContain("You took over 2 hooks for this folder");
  expect(both).toContain("You took over 1 hook for all your folders");
  expect(both).toContain("AMC has a copy of it already.");
  expect(both).not.toContain('value="three"');
  const regulated = page("This project is regulated.");
  expect(regulated).not.toContain('data-where="all"');
  expect(regulated).toContain("This project is regulated.");
  expect(regulated).toContain('value="one"');
  expect(regulated).toContain('value="two"');
});
