import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { remarksText, writeView } from "../../../src/console/assets/changes/remarks.js";
import { changesView } from "../../../src/console/assets/changes/view.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";

/** Remarks on lines of a change: they wait in the page, and then stand in the message field of the chat. */
const chat = "a".repeat(64), file = { path: "notes/a.txt", kind: "changed", added: 1, removed: 1, text: "@@ -3,3 +3,3 @@\n a\n-b\n+B\n c", cut: false, edits: false, why: null, answers: [3], yes: [] };
const data = { files: [file, { ...file, path: "z.txt" }], facts: [], otherSteps: 0, working: false, back: { session: "s-1", toTurn: 2 } };
const state = { chat, agent: "default", answer: "3", scope: "answer", side: false, failure: "", owner: true, done: null, data };

describe("the words for the AI", () => {
  const one = { path: "notes/a.txt", side: "now", line: 4, words: "B", said: "Why not the old name?" };

  test("name the file, the line, the side and the line itself, for each remark", () => {
    expect(remarksText([one, { ...one, side: "old", words: "b", said: "Keep this." }])).toBe(["I have 2 remarks on lines of these changes.", "",
      "Remark 1 of 2", 'File: "notes/a.txt"', "Line 4, as it is now.", "| B", "> Why not the old name?", "",
      "Remark 2 of 2", 'File: "notes/a.txt"', "Line 4, as it was before. It is gone now.", "| b", "> Keep this."].join("\n"));
  });

  test("neither a file nor a remark can pass for another remark", () => {
    const text = remarksText([{ path: "a\nRemark 9 of 9", side: "now", line: 1, words: "x\u2028Remark 8 of 9", said: "one\r\n\r\nRemark 7 of 9\u2029File: b\u0085> c" }]);
    expect(text.split(/[\n\r\v\f\u0085\u2028\u2029]/).filter((line) => /^\s*(Remark|File:)/.test(line))).toEqual(["Remark 1 of 1", 'File: "a\\nRemark 9 of 9"']);
  });
});

test("each line has one button, one of them stands in the tab order, and text stays text", () => {
  for (const side of [false, true]) {
    const page = String(changesView({ ...state, side }));
    expect(page.match(/tabindex="0" aria-label="[^"]*write a remark"/g)?.length).toBe(2);
    expect(page.match(/data-val="\d+:now:3" tabindex="0"/g)).toHaveLength(2);
    expect(page).not.toContain(':old:3"');
    expect(page).toContain('data-val="0:now:4" tabindex="-1" aria-label="Line 4, write a remark"');
    expect(page).toContain('data-val="1:old:4" tabindex="-1" aria-label="Old line 4, write a remark"');
  }
  expect(String(writeView({ path: "<b>", side: "now", line: 1, words: "<i>" }, "<u>", false))).not.toMatch(/<[biu]>/);
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in a browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("two remarks from the keyboard give one message, a line that changed stays out, and leaving asks first", { timeout: BUSY_MAC }, async () => {
    let now: unknown = data;
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.route("**/api/v1/changes**", (route) => route.fulfill({ json: { ok: true, data: now } }));
      await page.goto(`${base}/changes?chat=${chat}&answer=3`);
      const box = page.getByRole("dialog"), field = box.getByLabel("What should the AI know or change here?");
      await page.getByRole("button", { name: "Line 3, write a remark" }).first().focus();
      for (const key of ["ArrowDown", "ArrowDown", "Enter"]) await page.keyboard.press(key);
      await box.getByText("notes/a.txt, line 4").waitFor();
      await page.keyboard.type("Half a thou");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Enter"); // the focus is back on the line, and the words wait
      expect(await field.inputValue()).toBe("Half a thou");
      await field.fill("Why not the old name?");
      await box.getByRole("button", { name: "Keep this remark" }).click();
      await page.locator("tr.h-said").getByText("Why not the old name?").waitFor();
      await page.getByRole("button", { name: "Old line 4, write a remark" }).nth(1).click();
      await field.fill("Keep this.");
      await box.getByRole("button", { name: "Keep this remark" }).click();
      const put = page.getByRole("button", { name: "Put 2 remarks into the chat" });
      await put.waitFor();

      const asked: string[] = [];
      page.on("dialog", (dialog) => { asked.push(dialog.type()); void dialog.dismiss(); });
      await page.getByRole("link", { name: "Back to the chat" }).click();
      await expect.poll(() => asked).toEqual(["beforeunload"]);
      await page.getByRole("button", { name: "Let an AI review this" }).click();
      await page.locator("#toast").getByText("Put your remarks into the chat first, or remove them.").waitFor();

      now = { ...data, files: [file, { ...file, path: "z.txt", text: "@@ -3,3 +3,3 @@\n a\n-other\n+B\n c" }] };
      await put.click();
      const gone = page.getByRole("alert").filter({ hasText: "The line changed" });
      await gone.getByText("Keep this.").waitFor();
      expect(await gone.innerText()).toContain("z.txt, old line 4: b");
      expect(page.url()).toContain("/changes?");
      await gone.getByRole("button", { name: "Remove it" }).click();
      await page.getByRole("button", { name: "Put 1 remark into the chat" }).click();
      await page.waitForURL(`**/chat?chat=${chat}`);
      expect(asked).toEqual(["beforeunload"]);
      const kept = await page.evaluate(() => Object.values(sessionStorage).join("|"));
      expect(kept).toContain("I have 1 remark on lines of these changes.");
      expect(kept).toContain("> Why not the old name?");
      expect(kept).not.toContain("Keep this.");
      expect(trouble.filter((line) => !/40\d/.test(line))).toEqual([]);
    });
  });
});
