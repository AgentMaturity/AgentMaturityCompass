import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { sections } from "../../../src/console/assets/look/places.js";
import { clinic, withChat } from "./clinic.js";
import { BUSY_MAC, OWNER, withLook, startBrowser } from "./standIn.js";

const name = "Westfield appointment book";
const old = { id: "c".repeat(32), title: name, program: "claude", turns: 1, at: 1 };
const brought = "/api/v1/chats/brought";
const readOld = (path: string) => {
  if (path === brought) return { status: 200, body: { ok: true, data: { chats: [old] } } };
  if (path === `${brought}/${old.id}`) return { status: 200, body: { ok: true,
    data: { chat: old, turns: [{ who: "you", text: "List the open dates." }] } } };
  return false;
};

function appointments() {
  const chats = clinic();
  const { view: open } = chats.add(["Check Friday.", "Friday is free."], { title: name });
  const { view: unread } = chats.add(["Check Monday.", "Two places."], { title: "Monday places" });
  chats.settings.values = { "list.order": "project" };
  chats.marks = { [open.taskId]: { project: name }, [unread.taskId]: { pinned: true, seen: 0 } };
  return { chats, at: "?chat=" + open.taskId, answers: { instead: readOld } };
}

async function cover(page: Page): Promise<void> {
  await page.locator('[data-act="amc-person"]').click();
  await page.locator('[data-act="amc-cover"]').click();
  await page.locator('#pop .actions [data-act="amc-shut"]').click();
  await page.locator("#cover-sign").waitFor();
}

test("the tab covers and restores its name without another chat drawing", async () => {
  const { nameTab } = await import("../../../src/console/assets/look/notices.js");
  const events = new EventTarget();
  vi.stubGlobal("addEventListener", events.addEventListener.bind(events));
  vi.stubGlobal("document", { title: "", documentElement: { dataset: {} } });
  try {
    nameTab(name);
    expect(document.title).toBe(name + " · AMC");
    document.documentElement.dataset.covered = "";
    events.dispatchEvent(new Event("amc-cover-changed"));
    expect(document.title).toBe("Chat · AMC");
    delete document.documentElement.dataset.covered;
    events.dispatchEvent(new Event("amc-cover-changed"));
    expect(document.title).toBe(name + " · AMC");
  } finally {
    vi.unstubAllGlobals();
  }
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("I am showing my screen", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("Find explains the folder below the chat name and covers both names", () => {
    const chats = clinic({ folder: true }), title = "Holiday opening hours";
    const { view } = [...chats.chats.values()].find(chat => chat.view.title === title)!;
    chats.instead = action => action === "chats/terminal" ? { status: 200, body: { ok: true,
      data: { chats: [], notes: [], readFolders: { [view.taskId]: "docs" } } } } : undefined;
    return withChat(browser, async ({ page }) => {
      await page.locator(".c-list").getByText("Read in docs", { exact: true }).waitFor();
      for (const covered of [false, true]) {
        if (covered) await cover(page);
        await page.locator('[data-act="amc-find"]').click();
        await page.locator("#find-in").fill("Holiday");
        const row = page.locator(`#found a[href*="${view.taskId}"]`);
        await row.waitFor();
        expect(await row.locator("strong").textContent()).toBe(covered ? "[name]" : title);
        expect(await row.locator("small").textContent()).toBe(covered ? "Chat · Read in [name]" : "Chat · Read in docs");
        await page.keyboard.press("Escape");
      }
    }, { chats });
  });

  test("a changed name stays covered and the screen reader keeps its unread sign", () =>
    withChat(browser, async ({ page }) => {
      const label = page.locator(".c-open strong").filter({ hasText: "Not read yet:" });
      expect(await label.textContent()).toContain("Monday places");
      await cover(page);
      expect(await label.textContent()).toBe("Not read yet: [name]");
      await label.evaluate(element => { element.lastChild!.textContent = "Tuesday places"; });
      expect(await label.textContent()).toBe("Not read yet: [name]");
      await page.locator("#cover-sign").click();
      expect(await label.textContent()).toBe("Not read yet: Tuesday places");
    }, appointments()));

  test("the name field shows dots while keeping its value", () =>
    withChat(browser, async ({ page }) => {
      await cover(page);
      await page.locator('[data-act="chat-menu"]').click();
      await page.locator('#pop [data-act="name"]').click();
      const field = page.locator("#c-new-name");
      await page.locator("#c-new-name[data-cover]").waitFor();
      expect(await field.inputValue()).toBe(name);
      expect(await field.evaluate(node => getComputedStyle(node).getPropertyValue("-webkit-text-security"))).toBe("disc");
      await page.keyboard.press("Escape");
      await page.locator("#cover-sign").click();
      expect(await page.locator(".c-head h1 [data-named]").textContent()).toBe(name);
    }, appointments()));

  test("search finds a covered chat under its covered project and keeps the other headings readable", () =>
    withChat(browser, async ({ page }) => {
      const headings = page.locator(".c-days section h2");
      expect(await headings.allTextContents()).toEqual(["Pinned", name, "No project"]);
      await cover(page);
      expect(await headings.allTextContents()).toEqual(["Pinned", "[name]", "No project"]);
      await page.locator("#c-find").fill("westfield");
      const match = page.locator(".c-open:visible");
      expect(await match.count()).toBe(1);
      expect(await match.getAttribute("aria-current")).toBe("true");
      expect(await match.locator("strong").textContent()).toBe("[name]");
      await page.locator("#cover-sign").click();
      expect(await match.locator("strong").textContent()).toBe(name);
    }, appointments()));

  test("both tabs change their titles and restore them without replacing the chat", () =>
    withChat(browser, async ({ page, context }) => {
      const second = await context.newPage();
      await second.goto(page.url());
      const tabs = [page, second];
      const titles = async (text: string) => {
        for (const tab of tabs) await tab.waitForFunction(expected => document.title.endsWith(expected), text + " · AMC");
      };
      await titles(name);
      const heading = await second.locator(".c-head h1").elementHandle();
      await cover(page);
      await titles("Chat");
      await page.locator("#cover-sign").click();
      await titles(name);
      expect(await heading!.evaluate(node => node.isConnected)).toBe(true);
    }, appointments()));

  test.each(["forget", "archive", "end"])("%s asks to uncover names before asking for a decision", way => {
    const chats = clinic();
    const { view } = chats.add(["Check Friday.", "It is free."], { title: name, settings: { "chat.private": way === "end" } });
    return withChat(browser, async ({ page }) => {
      await cover(page);
      await page.locator('[data-act="chat-menu"]').click();
      await page.locator(`#pop [data-act="gone"][data-val="${way}"]`).click();
      await page.locator('#toast [data-act="amc-uncover"]').waitFor();
      expect(await page.locator("#toast").innerText()).toContain("Uncover");
      expect(await page.locator("#pop.ask[open]").count()).toBe(0);
    }, { chats, at: "?chat=" + view.taskId });
  });

  test("Find and both views of an old chat keep the same name covered", () =>
    withChat(browser, async ({ page, console: base }) => {
      await cover(page);
      await page.locator('[data-act="amc-find"]').click();
      await page.locator("#find-in").fill("westfield");
      const result = page.locator("#found strong[data-named]").first();
      await result.waitFor();
      expect(await result.textContent()).toBe("[name]");
      await page.goto(base + "/old-chats");
      const row = page.locator(".o-list strong");
      await row.waitFor();
      expect(await row.textContent()).toBe("[name]");
      await row.click();
      await page.locator(".o-turns").waitFor();
      expect(await page.locator("main [data-named]").textContent()).toBe("[name]");
      await page.locator("#cover-sign").click();
      expect(await page.locator("main [data-named]").textContent()).toBe(name);
    }, appointments()));

  const namedPages = new Map([
    ["./home", [".h-chat strong"]],
    ["./chat", [".c-list .c-open strong", ".c-head h1 span"]],
    ["./native-tasks", [".c-list .c-open strong"]],
    ["./agent-runs", [".r-working a bdi", ".r-pick > span > span"]],
    ["./old-chats", [".o-list strong"]],
    ["./skills?new=1", [".q-slip strong"]]
  ]);
  for (const [to, labels] of namedPages) test(`the chat name changes to [name] under the cover on ${to}`, async () => {
    for (const covered of [false, true]) await withLook(browser, async ({ page, console: base, answers }) => {
      const question = to === "./skills?new=1" ? name : "Check Friday.", answer = "Friday is free.";
      const { view } = answers.chat.add([question, answer], { title: name, state: to === "./agent-runs" ? "cancel-requested" : "idle" });
      const { taskId, agentId, revision } = view;
      answers.instead = path => {
        if (path === "/api/v1/runtime/now") return { status: 200, body: { ok: true,
          data: { tasks: [{ taskId, agentId, mine: true, helpers: [] }], actions: [], complete: true } } };
        if (path === "/api/v1/a4/options") return { status: 200, body: { ok: true, data: { workspace: { readOnly: false } } } };
        if (path === `/api/v1/native-tasks/${taskId}/draft`) return { status: 200, body: { ok: true,
          data: { revision, firstQuestion: question, lastAnswer: answer } } };
        return readOld(path);
      };
      if (covered) await page.addInitScript(() => localStorage.setItem("amc-cover", String(Date.now() + 3_600_000)));
      const response = await page.goto(new URL(to, base + "/").href);
      expect(response?.ok(), to).toBe(true);
      const check = async (selector: string) => {
        const label = page.locator(selector);
        await label.waitFor();
        expect(await label.textContent(), selector).toBe(covered ? "[name]" : name);
      };
      for (const selector of labels) await check(selector);
      if (covered) {
        expect(await page.title(), to).not.toContain(name);
        expect(await page.locator("body").innerText(), to).not.toContain(name);
      }
      if (to === "./skills?new=1") {
        await page.locator(".q-slip").click();
        await check(".q-by strong");
      }
      if (to === "./old-chats") {
        await page.locator(".o-list a").click();
        await page.locator(".o-turns").waitFor();
        await check("main h1");
      }
    });
  });

  const ts = Date.now(), others = ["olga", "petra", "kiosk", "jonas", "ruth"];
  const owner = { ...OWNER, username: "maya", ownerNotices: [{ kind: "new-owner", ts, username: "olga", osUser: "kiosk" }, { kind: "new-password", ts, username: "olga", by: "petra" }] };
  const stops = {
    "/api/v1/runtime/kill-switch": { active: true, unverifiable: 0, kills: [{ killId: "stop1", scope: { kind: "workspace", id: "workspace" }, mode: "stop_all",
      reason: "Look at the invoices", issuedBy: "jonas", issuedTs: ts, signature: "signed" }] },
    "/api/v1/fleet/freeze/status": { active: true, agentId: "default", incidentIds: ["one"], incidents: [{ incidentId: "one", createdTs: ts, reason: "A wrong file", frozenBy: "ruth (at a terminal)" }] }
  };
  for (const to of ["users", "home", "chat"]) test(`the messages at the top name nobody under the cover on ./${to}`, () =>
    withLook(browser, async ({ page, console: base }) => {
      const named = async () => {
        await page.locator("#ownerNotices").waitFor();
        await page.locator(".stop-band").filter({ hasText: "A wrong file" }).waitFor();
        const words = await page.locator("body").innerText();
        return others.filter(one => words.includes(one));
      };
      await page.goto(`${base}/${to}`);
      expect(await named()).toEqual(others);
      await cover(page);
      expect(await named()).toEqual([]);
      expect(await page.locator("#ownerNotices").innerText()).toContain("[name] is an owner now");
      expect(await page.locator(".stop-band").innerText()).toMatch(/\. \[name\] did this at .+ \[name\] did this at /s);
      await page.reload();
      expect(await named()).toEqual([]);
      await page.locator("#cover-sign").click();
      expect(await named()).toEqual(others);
    }, {}, { me: owner, instead: path => (path in stops ? { status: 200, body: { ok: true, data: stops[path as keyof typeof stops] } } : false) }));

  for (const [section, pages] of sections()) test(`the other pages in ${section} open`, () =>
    withLook(browser, async ({ page, console: base }) => {
      await page.addInitScript(() => localStorage.setItem("amc-cover", String(Date.now() + 3_600_000)));
      for (const { to } of pages) {
        if (namedPages.has(to)) continue;
        const response = await page.goto(new URL(to, base + "/").href);
        expect(response?.ok(), to).toBe(true);
        await page.locator("main:not(:has(.boot-note, .wait-note, .w-start, #app[inert]))").filter({ hasText: /\S/ }).waitFor();
        expect(await page.title(), to).not.toContain(name);
        expect(await page.locator("body").innerText(), to).not.toContain(name);
      }
    }, {}, { chat: appointments().chats, instead: readOld }));
});
