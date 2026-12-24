import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { pairsOf, rowsOf } from "../../../src/console/assets/changes/lines.js";
import { behind, changesView, linesView } from "../../../src/console/assets/changes/view.js";
import { changedFiles, summary } from "../../../src/console/assets/chat/workFacts.js";
import { recordMenu } from "../../../src/console/assets/chat/record.js";
import { steps, whatChanged } from "../../../src/console/assets/chat/workView.js";
import { BUSY_MAC, pageIsThere, startBrowser, withLook } from "./standIn.js";

pageIsThere("changes");

const file = { path: "notes/a.txt", kind: "changed", added: 1, removed: 1, text: "@@ -3,3 +3,3 @@\n a\n-b\n+<script>alert(1)</script>\n c\n@@ -20,2 +20,3 @@\n x\n+y\n+z\n\\ No newline at end of file",
  cut: false, edits: false, why: null, answers: [3], yes: [{ name: "Sam", at: new Date().setHours(14, 2, 0, 0) }] };
const facts = [{ answer: 3, at: 1, provider: "anthropic", model: "claude-x", checks: "passed" }];
const state = { chat: "a".repeat(64), agent: "default", answer: "3", scope: "answer", side: false, failure: "", data: { files: [file], facts, otherSteps: 0, working: false } };

test("the lines carry the numbers they have in the file, also in the middle of it", () => {
  expect(rowsOf(file.text).map(({ kind, old, now, words }) => [kind, old, now, words])).toEqual([
    ["same", 3, 3, "a"], ["old", 4, null, "b"], ["new", null, 4, "<script>alert(1)</script>"], ["same", 5, 5, "c"], ["gap", null, null, ""],
    ["same", 20, 20, "x"], ["new", null, 21, "y"], ["new", null, 22, "z"], ["end", null, null, "No new line at the end of the file."]]);
});

test("two columns put what went beside what came for it", () => {
  const rows = rowsOf("@@ -1,4 +1,3 @@\n-a\n-b\n+A\n c\n-d\n+D");
  expect(pairsOf(rows).map((pair) => pair.map((row) => row?.words ?? null))).toEqual([["a", "A"], ["b", null], ["c", "c"], ["d", "D"]]);
  expect(String(linesView({ ...file, text: "@@ -1 +1,2 @@\n+a\n+b" }, true)).match(/class="h-none"/g)).toHaveLength(2);
});

test("text of a file is text, on both ways to show it", () => {
  for (const side of [false, true]) {
    const page = String(changesView({ ...state, side }));
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toContain("<script>");
  }
});

test("who stands behind a file is what the record says, and nothing is guessed", () => {
  expect(behind(file, facts)).toBe("Answer 3, by Claude. Sam said yes at 14:02. Checks passed.");
  expect(behind({ ...file, yes: [] }, [{ ...facts[0], checks: null, provider: null }])).toBe("Answer 3.");
  expect(behind({ ...file, answers: [1, 3], yes: [] }, [{ ...facts[0], answer: 1, checks: "passed" }, { ...facts[0], checks: "failed" }])).toBe("Answers 1 and 3, by Claude. Checks failed.");
  expect(behind({ ...file, yes: [] }, [{ ...facts[0], provider: "stub", checks: null }])).toBe("Answer 3. Made-up data. No AI ran.");
  expect(behind({ ...file, answers: [] }, [])).toBe("");
});

test("an empty list, a refusal and what a command changed have their words", () => {
  const empty = String(changesView({ ...state, data: { files: [], facts: [], otherSteps: 2, working: true } }));
  expect(empty).toContain("No file.");
  expect(empty).toContain("The AI also took 2 other steps, such as a command. What a command changed is not in this list.");
  expect(empty).toContain("The AI still works in this chat");
  expect(String(changesView({ ...state, data: null, failure: "This chat has no answer 9." }))).toMatch(/role="alert">This chat has no answer 9\./);
  expect(String(changesView({ ...state, scope: "git", data: { files: [], more: false } }))).toContain("Every change is in a commit.");
  expect(String(changesView({ ...state, data: { ...state.data, files: [{ ...file, text: null, added: null, removed: null, why: "Too long to show here. Open the file." }] } }))).toContain("Too long to show here. Open the file.");
});

test("the chat links to the changes of an answer that changed a file, and to no other", () => {
  const step = (text: string, status = "completed", output = "") => ({ id: text, text, status, output });
  const task = { taskId: "b".repeat(64), agentId: "clinic", tools: "workspace" };
  expect(String(whatChanged({ n: 2, steps: [step("fs.write a.txt")] }, task))).toContain(`href="./changes?agent=clinic&amp;chat=${"b".repeat(64)}&amp;answer=2"`);
  expect(whatChanged({ n: 2, steps: [step("fs.write a.txt")] }, { ...task, tools: "none" })).toBe(false);
  const inMenu = (steps: object[], over = {}) => String(recordMenu({ task: { ...task, state: "idle", history: {}, ...over }, turns: [{ n: 1, steps }], archived: false, can: { scope: {} } }));
  expect(inMenu([step("fs.write a.txt")])).toContain(`href="./changes?agent=clinic&amp;chat=${"b".repeat(64)}"`);
  expect(inMenu([step("fs.read a.txt")])).not.toContain("What changed");
  expect(inMenu([step("fs.write a.txt")], { tools: "none" })).not.toContain("What changed");
  for (const nothing of [step("fs.read a.txt"), step("apply_patch", "failed", "[amc] approval denied: no"), step("fs.write a", "completed", "SIMULATE fs.write")]) expect(changedFiles([nothing])).toBe(false);
  expect(changedFiles([step("apply_patch", "failed", "apply_patch stopped at section 2 of 3: x")])).toBe(true);
  expect(summary([step("apply_patch"), step("fs.edit a.txt")])).toBe("2 steps · 2 changes");
  const diff = String(steps([step("fs.edit a.txt", "completed", "edited a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-<b>\n+c\n[amc: old]\n+d")]));
  expect(diff).toContain('<span class="c-went">-&lt;b&gt;</span>\n<span class="c-came">+c</span>\n[amc: old]\n+d');
  expect(diff).not.toContain('">--- a/');
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in a browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("a person reads the changes with the keyboard, in Simple and in Pro, on a phone too", { timeout: BUSY_MAC }, async () => {
    const asked: string[] = [];
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.route("**/api/v1/changes**", (route) => { asked.push(new URL(route.request().url()).pathname); return route.fulfill({ json: { ok: true, data: state.data } }); });
      await page.goto(`${base}/changes?chat=${state.chat}&answer=3`);
      await page.getByRole("heading", { name: /What answer 3 changed\.\s*1 file\./ }).waitFor();
      expect(await page.getByRole("group", { name: "What to show" }).count()).toBe(0);
      expect(await page.locator(".h-lines .is-new .h-text").first().textContent()).toBe("<script>alert(1)</script>");
      await page.locator("summary").focus();
      await page.keyboard.press("Enter");
      expect(await page.locator("details[open]").count()).toBe(0);
      await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
      await page.getByRole("button", { name: "Two columns" }).click();
      expect(await page.locator(".is-two").count()).toBe(1);
      await page.getByRole("button", { name: "All open changes" }).click();
      await page.getByRole("heading", { name: /All open changes in the Git folder/ }).waitFor();
      expect(asked).toEqual(["/api/v1/changes", "/api/v1/changes/git"]);
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      expect(trouble).toEqual([]);
    });
  });
});
