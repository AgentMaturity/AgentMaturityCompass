import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { commandOf, commitView, messageOf } from "../../../src/console/assets/changes/commit.js";
import { commitCommand, commitWords, HOOKS_WAIT, STAYS_OUT } from "../../../src/toolhub/personCommit.js";
import { BUSY_MAC, pageIsThere, startBrowser, withLook } from "./standIn.js";

pageIsThere("changes");
const mark = (letter: string) => letter.repeat(32), chat = "a".repeat(64);
const files = [{ path: "notes/a.txt", kind: "changed", mark: mark("a"), closed: false, mine: true }, { path: "it's new.txt", kind: "new", mark: mark("b"), closed: false, mine: true },
  { path: ".env", kind: "new", mark: mark("c"), closed: true, mine: false }, { path: "mine.txt", kind: "removed", mark: mark("d"), closed: false, mine: false }];
const plan = { files, more: false, who: { name: "Meera Shah", address: "meera@example.test" }, hooks: false, problem: null, first: "Plan the week", end: "" };

test("the command to copy is the one that the terminal shows", () => {
  for (const message of ["Plan the week", messageOf("Don't $(stop)", files), " First \n\n second\nthird "]) for (const end of ["", "An AI helped.\nAMC-Record: s-1"]) {
    expect(commandOf(files, message, end)).toBe(commitCommand({ files, words: [...commitWords(message), end].filter(Boolean) }));
  }
});

test("what stands in the way comes before the button, and a closed file cannot be ticked", () => {
  const page = String(commitView({ ...plan, hooks: true, end: "An AI helped." }));
  expect(page).toContain(HOOKS_WAIT);
  expect(page).toContain(STAYS_OUT);
  expect(page).toMatch(/value="0" checked>[^]*value="2" disabled>[^]*value="3">/);
  expect(page).toContain("An AI helped.");
  const byHand = String(commitView({ ...plan, problem: { words: "Your commits are signed with your own key.", commands: [], byHand: true } }));
  expect(byHand).toContain("Copy the command");
  expect(byHand).not.toMatch(/type="password"|Make the commit/);
  const noName = String(commitView({ ...plan, who: null, problem: { words: "Git does not know your name yet.", commands: ["git config x"], byHand: false } }));
  expect(noName).toContain("git config x");
  expect(noName).not.toContain("<form");
  expect(String(commitView({ ...plan, files: [] }))).toContain("Every change is in a commit.");
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in the browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("an owner in Pro ticks files, writes the words and makes the commit; a wrong password keeps the words", { timeout: BUSY_MAC }, async () => {
    const sent: { message: string; files: object[] }[] = [];
    const file = { path: "notes/a.txt", kind: "changed", added: 1, removed: 0, text: "@@ -1 +1,2 @@\n a\n+b", cut: false, edits: false, why: null, answers: [1], yes: [] };
    await withLook(browser, async ({ page, console: base, trouble, answers }) => {
      answers.chat.add(["Plan the week", "Changed the notes"], { taskId: chat, tools: "workspace" });
      await page.route(/\/api\/v1\/changes\?/, (route) => route.fulfill({ json: { ok: true, data: { files: [file], facts: [], otherSteps: 0, working: false, back: { session: "s-1", toTurn: 0 } } } }));
      await page.route("**/api/v1/changes/commit**", (route) => {
        if (route.request().method() === "GET") return route.fulfill({ json: { ok: true, data: plan } });
        const { password, ...body } = route.request().postDataJSON();
        sent.push(body);
        return password === "right" ? route.fulfill({ json: { ok: true, data: { commit: "1234567890abcdef", files: 1, record: "r" } } })
          : route.fulfill({ status: 403, json: { ok: false, error: "That is not your password. No commit was made.", code: "PASSWORD_WRONG" } });
      });
      await page.goto(`${base}/changes?chat=${chat}`);
      const open = page.getByRole("button", { name: "Commit these files…" }), box = page.getByRole("dialog"), words = box.getByLabel("What did you change?"), key = box.getByLabel("Your password");
      await page.getByRole("button", { name: "Put it back" }).waitFor();
      expect(await open.isVisible(), "Simple does not show it").toBe(false);
      await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
      await page.setViewportSize({ width: 390, height: 844 });
      await open.click();
      await words.waitFor();
      expect(await words.inputValue()).toBe("Plan the week\n\n- Change notes/a.txt\n- Add it's new.txt");
      await box.getByRole("checkbox", { name: /it's new\.txt/ }).uncheck();
      expect(await words.inputValue(), "the list follows the ticks").toBe("Plan the week\n\n- Change notes/a.txt");
      await words.fill("My words");
      await box.getByRole("checkbox", { name: /mine\.txt/ }).check();
      expect(await words.inputValue(), "the person's own words stay").toBe("My words");
      expect(await box.getByRole("checkbox", { name: /\.env/ }).isDisabled()).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await key.fill("wrong");
      await page.keyboard.press("Enter");
      await box.getByText("That is not your password. No commit was made.").first().waitFor();
      expect([await key.inputValue(), await words.inputValue()]).toEqual(["", "My words"]);
      await key.fill("right");
      await box.getByRole("button", { name: "Make the commit" }).click();
      await page.getByText("Commit 1234567890 is made. Nothing was sent anywhere.").waitFor();
      expect(await box.isVisible()).toBe(false);
      const body = { chat, message: "My words", files: [{ path: "notes/a.txt", mark: mark("a") }, { path: "mine.txt", mark: mark("d") }] };
      expect(sent).toEqual([body, body]);
      expect(trouble.filter((line) => !line.includes("403"))).toEqual([]);
    });
  });
});

import { vi } from "vitest";
import * as native from "../../../src/console/assets/api.js";
import { pullRequestActs } from "../../../src/console/assets/changes/pullRequest.js";

test.each(["ready", "there", "closed", "no server"])("the branch box shows the next action when %s", async state => {
  const place = { host: "github.com", owner: "clinic", repository: "notes" };
  const draft = { title: "A week", text: "Notes", branch: "week", place: state === "no server" ? null : place,
    url: state === "no server" ? null : "https://github.com/clinic/notes", push: "git push origin week",
    problem: state === "no server" ? { words: "Choose a server" } : null,
    send: { commit: "e".repeat(40), commits: 1, there: state === "there", checks: true, problem: state === "closed" ? "Use your terminal" : null } };
  const request = vi.spyOn(native, "apiNativeRequest").mockResolvedValue(draft), show = vi.fn();
  try {
    await pullRequestActs({ chat, agent: "default" })["h-pr"]("", null, { say: vi.fn(), show });
    const html = String(show.mock.calls[0]![0]);
    expect(html).toContain({ ready: "expects to send 1 commit", there: "last saw the same commit on", closed: "Use your terminal", "no server": "Choose a server" }[state]!);
    expect(html.includes("Send my branch")).toBe(state === "ready");
    expect(html.includes('type="password"')).toBe(state === "ready");
    expect(request).toHaveBeenCalledOnce();
  } finally { request.mockRestore(); }
});
