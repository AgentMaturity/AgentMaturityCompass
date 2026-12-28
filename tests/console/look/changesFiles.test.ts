import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { madeKind } from "../../../src/console/assets/look/words.js";
import { filesView, mention, sizeOf } from "../../../src/console/assets/changes/files.js";
import { recordMenu } from "../../../src/console/assets/chat/record.js";
import { BUSY_MAC, pageIsThere, startBrowser, withLook } from "./standIn.js";

pageIsThere("changes");
const chat = "a".repeat(64);
const entry = (path: string, more = {}) => ({ path, name: path.split("/").at(-1)!, kind: "file", size: 2_048, changed: false, ...more });
const files = { plain: false, folder: "", find: "", hidden: false, file: null, failure: "", list: { in: "", more: false, left: 3, entries: [entry("notes", { kind: "folder", size: null }), entry("<b>.md", { changed: true }), entry("away", { kind: "other", size: null })] } };

test("a file is named for the AI as the terminal reads it, and sizes are short", () => {
  expect([mention("src/app.ts"), mention("my notes.md")]).toEqual(["@src/app.ts", '@"my notes.md"']);
  expect([null, 12, 2_048, 3_145_728].map(sizeOf)).toEqual(["", "12 bytes", "2 KB", "3.0 MB"]);
});

test("the list marks what the chat changed, a link cannot be pressed, and names are text", () => {
  const page = String(filesView({ files, opens: "folder" }));
  expect(page).toMatch(/&lt;b&gt;\.md[^]*Changed in this chat/);
  expect(page).not.toContain("<b>.md");
  expect(page).toContain("A link, or no ordinary file. AMC does not open it.");
  expect(page).not.toContain('data-val="away"');
  expect(page).toContain("Show hidden files (3)");
  expect(String(filesView({ files: { ...files, find: "x", list: { ...files.list, entries: [] } }, opens: "folder" }))).toContain("No file here has these words in its name.");
  expect(String(filesView({ files: { ...files, list: null, failure: "This chat does not work in the folder." }, opens: "folder" }))).toMatch(/role="alert">This chat does not work in the folder\./);
  const closed = String(filesView({ files: { ...files, file: { path: ".env", size: 5, text: null, why: "This file usually holds keys. AMC does not show it.", closed: true } }, opens: "folder" }));
  expect(closed).toContain("This file usually holds keys. AMC does not show it.");
  expect(closed).not.toContain("<pre");
  expect(closed, "the AI may not read it either").not.toContain("Ask about this file");
});

test("a chat that works in the folder leads there from its menu, and no other chat does", () => {
  const menu = (tools: string) => String(recordMenu({ task: { taskId: chat, agentId: "default", tools, state: "idle", history: {} }, turns: [], archived: false, can: { scope: {} } }));
  expect(menu("workspace")).toContain(`href="./changes?chat=${chat}&amp;view=files"`);
  expect(menu("none")).not.toContain("Files of this folder");
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("an isolated preview keeps complete text and the reading choice follows the next file", { timeout: BUSY_MAC }, async () => {
    await withLook(browser, async ({ page, console: base }) => {
      const text = '<p>Hours &amp; "notes" end here.</p><img src="logo.png">';
      await page.route(/\/api\/v1\/changes\/files(\/text)?\?/, route => {
        const path = new URL(route.request().url()).searchParams.get("path");
        return route.fulfill({ json: { ok: true, data: path ? { path, text, size: text.length, why: null }
          : { in: "", more: false, left: 0, entries: [entry("first.htm"), entry("second.htm")] } } });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${base}/changes?chat=${chat}&view=files`);
      await page.getByRole("button", { name: /first.htm/ }).click();
      const frame = page.locator("iframe.paper");
      expect(await frame.getAttribute("sandbox")).toBe("");
      expect(await frame.getAttribute("srcdoc")).toContain('Hours &amp; "notes" end here.');
      expect(await page.locator(".c-made-note").innerText()).toContain("Open it from its folder.");
      await page.getByText("As text", { exact: true }).click();
      expect(await page.locator(".h-one pre").textContent()).toBe(text);
      expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("As text");
      await page.getByRole("button", { name: "Back to the list" }).click();
      await page.getByRole("button", { name: /second.htm/ }).click();
      expect(await page.locator(".h-one pre").textContent()).toBe(text);
    });
  });

  test("a person walks through the folders, finds a file, reads it and asks about it", { timeout: BUSY_MAC }, async () => {
    const asked: string[] = [];
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.route(/\/api\/v1\/changes\/files(\/text)?\?/, (route) => {
        const query = new URL(route.request().url()).searchParams, text = route.request().url().includes("/files/text");
        query.delete("chat");
        asked.push(`${text ? "text " : ""}${query.toString()}`);
        const list = { in: query.get("in") ?? "", more: false, left: 0, entries: query.has("in") || query.has("find") ? [entry("notes/my menu.md")] : files.list.entries };
        return route.fulfill({ json: { ok: true, data: text ? { path: "notes/my menu.md", size: 9, text: "<i>soup</i>", why: null } : list } });
      });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(`${base}/changes?chat=${chat}&view=files`);
      await page.getByRole("heading", { name: /The files of this folder/ }).waitFor();
      await page.locator('[data-act="h-in"][data-val="notes"]').focus();
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: /my menu\.md/ }).waitFor();
      expect(await page.evaluate(() => document.activeElement?.id), "the focus follows").toBe("h-here");
      await page.getByRole("button", { name: "The folder" }).click();
      await page.getByRole("button", { name: /^notes/ }).waitFor();
      await page.getByRole("searchbox", { name: "Look for a file by its name" }).last().fill("menu");
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: /notes\/my menu\.md/ }).click();
      // A document stands there as it looks, and what looks like code in it stays text.
      expect(await page.locator(".h-one article").innerText()).toBe("<i>soup</i>");
      expect(await page.locator(".h-one article i").count()).toBe(0);
      await page.getByRole("button", { name: "As text" }).click();
      expect(await page.locator(".h-one pre").textContent()).toBe("<i>soup</i>");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(asked).toEqual(["", "in=notes", "", "find=menu", "text path=notes%2Fmy+menu.md"]);
      await page.getByRole("button", { name: "Ask about this file" }).click();
      await page.waitForURL(`**/chat?chat=${chat}`);
      expect(await page.evaluate(() => Object.values(sessionStorage).join("|"))).toContain('@"notes/my menu.md" ');
      expect(trouble).toEqual([]);
    });
  });
});

test.each([["note.markdown", "Hello", "document"], ["page.htm", "<p>Hello</p>", "page"],
  ["image.xml", "<?xml version='1.0'?><svg></svg>", "drawing"], ["x.constructor", "Hello", ""]])("the ending of %s selects its preview", (path, text, kind) => {
  expect(madeKind(path.split(".").at(-1)!, text)).toBe(kind);
});

test.each([{ text: "", why: null }, { text: null, why: "File refused" }])("a file without readable text offers no preview for %j", value => {
  const page = String(filesView({ files: { ...files, file: { path: "a.htm", size: 0, ...value } }, opens: "folder" }));
  expect(page).not.toContain("As it looks");
  expect(page).toContain(value.why ?? "This file is empty.");
});
