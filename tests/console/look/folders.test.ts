import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { broughtWords, cardView, headWords, trustView } from "../../../src/console/assets/folders/card.js";
import { endView, foldersView, startView } from "../../../src/console/assets/folders/view.js";
import { BUSY_MAC, OWNER, pageIsThere, startBrowser, withLook } from "./standIn.js";

/** Faults of scripts. The stand-in has no answer for much of Home, and a page says so in the console. */
const faults = (trouble: readonly string[]): string[] => trouble.filter((line) => line.startsWith("error:") && !line.includes("Failed to load resource"));

pageIsThere("folders");
const card = { state: "ask", asks: true, blocks: false, complete: true, digest: "a".repeat(64), words: null as string | null,
  items: [{ kind: "instructions", name: "AGENTS.md" }, { kind: "skill", name: "notes" }, { kind: "skill", name: "<b>" }, { kind: "hooks", name: ".amc/hooks.json", count: 1 }] };
const mine = { id: "1".repeat(16), path: "/Users/sam/Garden shop", since: "2026-12-20T10:00:00.000Z", here: true, state: "running", address: null as string | null, command: null as string | null };
const gone = { ...mine, id: "2".repeat(16), path: "/Users/sam/old", here: false, state: "gone" };

test("the note counts what the folder brings in words, and names are text", () => {
  expect(broughtWords(card.items)).toBe("1 instruction file, 2 skills and 1 program that starts by itself");
  expect(broughtWords([{ kind: "hooks", name: "x", count: 3 }, { kind: "server", name: "y" }])).toBe("3 programs that start by themselves and 1 tool program");
  expect(String(cardView(card))).toMatch(/Nothing of it counts until you trust the folder\.[^]*Trust it…[^]*Look only/);
  const box = String(trustView(card, { mayDecide: true, me: OWNER }));
  expect(box).toContain("&lt;b&gt;");
  expect(box).toMatch(/<bdi>notes<\/bdi><\/strong><span>It works in new chats from then on\.<\/span>/);
  expect(box.indexOf("AGENTS.md"), "the list stands before the password").toBeLessThan(box.indexOf("Your password"));
  expect(box.match(/It works in new chats from then on\./g), "each skill of the folder works from the yes on").toHaveLength(2);
  expect(box).toContain("New instructions, skills, commands and helpers count then too.");
});

test("signed rules cannot be looked past, and a list that AMC cannot read says what to type", () => {
  expect(headWords({ ...card, items: [], blocks: true })).toBe("This folder has its own rules for what an AI may do. No chat starts here until you trust it.");
  expect(headWords({ ...card, state: "changed", blocks: true })).toMatch(/^The rules or keys of this folder changed since you trusted it\..*This folder brings/);
  expect(String(cardView({ ...card, blocks: true }))).not.toContain("Look only");
  const damaged = String(cardView({ ...card, state: "unreadable", words: "Type this in a terminal" }));
  expect(damaged).toContain("Type this in a terminal");
  expect(damaged).not.toContain("Trust it…");
});

test("who is no owner reads who decides, and gets no password field", () => {
  const first = String(trustView(card, { mayDecide: false, me: { thisComputer: true } })), helper = String(trustView(card, { mayDecide: false, me: { userId: "u" } }));
  expect(first).toMatch(/Make yourself the owner of this folder first[^]*amc trust workspace[^]*amc-account/);
  expect(helper).toContain("An owner of this folder decides this. Ask one.");
  expect(first + helper).not.toContain("password");
  expect(String(foldersView({ owner: false, list: null, key: null }))).toContain("Ask an owner of this folder.");
});

test("a folder that is gone can leave the list", () => {
  const page = String(foldersView({ owner: true, key: null, list: { here: { ...card, state: "trusted", path: mine.path }, folders: [mine, gone] } }));
  expect(page).toMatch(/Garden shop[^]*This folder[^]*Trusted since 20 December 2026\.[^]*This folder is not there any more\. Take it off the list\./);
  expect(String(endView(gone))).toContain("AMC forgets that you trusted it. No file changes.");
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("an owner reads the list over Home and trusts the folder", { timeout: BUSY_MAC }, async () => {
    const sent: unknown[] = [];
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.route(/\/api\/v1\/folders\//, (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: { ok: true, data: card } });
        sent.push(route.request().postDataJSON());
        return sent.length === 1 ? route.fulfill({ status: 403, json: { ok: false, code: "PASSWORD_WRONG", error: "That is not your password. Nothing was changed." } })
          : route.fulfill({ json: { ok: true, data: { ...card, state: "trusted", asks: false } } });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${base}/home`);
      const trust = page.getByRole("button", { name: "Trust it…" });
      await trust.focus();
      await page.keyboard.press("Enter");
      await page.getByLabel("Your password").fill("one");
      await page.keyboard.press("Enter");
      const alert = page.getByRole("dialog", { name: "Trust this folder" }).getByRole("alert");
      await alert.waitFor();
      expect(await alert.innerText()).toBe("That is not your password. Nothing was changed.");
      expect(await page.getByLabel("Your password").inputValue()).toBe("");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("fo-word");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.getByLabel("Your password").fill("two");
      await page.getByRole("button", { name: "Trust this folder" }).click();
      await page.locator("#folderNote").waitFor({ state: "detached" });
      expect(sent).toEqual([{ digest: card.digest, password: "one" }, { digest: card.digest, password: "two" }]);
      expect(faults(trouble)).toEqual([]);
    });
  });

  test("Look only holds for exactly this content, also on the page Chat", { timeout: BUSY_MAC }, async () => {
    let now = card;
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.route(/\/api\/v1\/folders\/here/, (route) => route.fulfill({ json: { ok: true, data: now } }));
      await page.goto(`${base}/chat`);
      await page.getByRole("button", { name: "Look only" }).click();
      await page.locator("#folderNote").waitFor({ state: "detached" });
      const read = page.waitForResponse(/folders\/here/);
      await page.goto(`${base}/home`);
      await read;
      expect(await page.locator("#folderNote").count()).toBe(0);
      now = { ...card, digest: "b".repeat(64) };
      await page.reload();
      await page.locator("#folderNote").waitFor();
      expect(faults(trouble)).toEqual([]);
    });
  });
});

test("screen sharing covers folder names, paths and the start command", () => {
  const stopped = { ...mine, state: "stopped", command: "amc up /garden" };
  const page = String(foldersView({ owner: true, key: null, list: { here: { ...card, path: "/garden/current" }, folders: [stopped] } }));
  expect(page).toContain("<bdi data-named>current</bdi>");
  expect(page).toContain("<bdi data-named>Garden shop</bdi>");
  expect(page).toContain(`<bdi data-named>${mine.path}</bdi>`);
  expect(page).toContain('<div data-named><div class="cmd"><code>amc up /garden</code>');
  expect(page).toContain('data-act="amc-copy" data-val="amc up /garden"');
  expect(page).toContain('<span class="fo-tag">This folder</span>');
  expect(String(endView(gone))).toContain("<bdi data-named>old</bdi>");
  expect(String(startView(stopped))).toContain("<bdi data-named>Garden shop</bdi>");
});
