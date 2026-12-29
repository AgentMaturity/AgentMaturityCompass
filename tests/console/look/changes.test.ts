import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Browser } from "@playwright/test";
import { pairsOf, rowsOf } from "../../../src/console/assets/changes/lines.js";
import { firstLine } from "../../../src/console/assets/changes/open.js";
import { putBackView } from "../../../src/console/assets/changes/putBack.js";
import { behind, changesView, linesView } from "../../../src/console/assets/changes/view.js";
import { changedFiles, summary } from "../../../src/console/assets/chat/workFacts.js";
import { recordMenu } from "../../../src/console/assets/chat/record.js";
import { steps, whatChanged } from "../../../src/console/assets/chat/workView.js";
import { BUSY_MAC, pageIsThere, startBrowser, withLook } from "./standIn.js";

pageIsThere("changes");

const file = { path: "notes/a.txt", kind: "changed", added: 1, removed: 1, text: "@@ -3,3 +3,3 @@\n a\n-b\n+<script>alert(1)</script>\n c\n@@ -20,2 +20,3 @@\n x\n+y\n+z\n\\ No newline at end of file",
  cut: false, edits: false, why: null, answers: [3], yes: [{ name: "Sam", at: new Date().setHours(14, 2, 0, 0) }] };
const facts = [{ answer: 3, at: 1, provider: "anthropic", model: "claude-x", checks: "passed" }];
const state = { chat: "a".repeat(64), agent: "default", answer: "3", scope: "answer", side: false, failure: "", owner: true, done: null,
  data: { files: [file], facts, otherSteps: 0, working: false, back: { session: "s-1", toTurn: 2 } } };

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
  expect(empty).toContain("The AI also took 2 other steps, such as a command or a helper. What these changed is not in this list.");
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
  expect(inMenu([step("fs.write a.txt")])).toMatch(/&amp;back=1"[^]*Put my files back/);
  expect(inMenu([step("fs.read a.txt")])).not.toContain("What changed");
  expect(inMenu([step("fs.write a.txt")], { tools: "none" })).not.toContain("What changed");
  for (const nothing of [step("fs.read a.txt"), step("apply_patch", "failed", "[amc] approval denied: no"), step("fs.write a", "completed", "SIMULATE fs.write")]) expect(changedFiles([nothing])).toBe(false);
  expect(changedFiles([step("apply_patch", "failed", "apply_patch stopped at section 2 of 3: x")])).toBe(true);
  expect(summary([step("apply_patch"), step("fs.edit a.txt")])).toBe("2 steps · 2 changes");
  const diff = String(steps([step("fs.edit a.txt", "completed", "edited a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-<b>\n+c\n[amc: old]\n+d")]));
  expect(diff).toContain('<span class="c-went">-&lt;b&gt;</span>\n<span class="c-came">+c</span>\n[amc: old]\n+d');
  expect(diff).not.toContain('">--- a/');
});

test("a file has a button for the program that the person chose, at the first new line, and a removed file has none", () => {
  expect([firstLine(file.text), firstLine("@@ -2,2 +2,1 @@\n a\n-b"), firstLine(null)]).toEqual([4, 2, 1]);
  const first = String(changesView(state));
  expect(first).toContain('data-val="4:notes/a.txt"');
  expect(first).toContain("Show in folder");
  expect(String(changesView({ ...state, opens: "code" }))).toContain("Open in VS Code");
  expect(String(changesView({ ...state, data: { ...state.data, files: [{ ...file, kind: "removed" }] } }))).not.toContain("h-open");
});

test("an owner sees Put back, and everybody else reads whom to ask and the command", () => {
  const page = String(changesView({ ...state, data: { ...state.data, files: [file, { ...file, path: "b.txt" }] } }));
  expect(page).toContain("Put all back");
  expect(page).toContain('Put back<span class="sr"> notes/a.txt</span>');
  expect(page).not.toContain("amc session rewind");
  const other = String(changesView({ ...state, owner: false, data: { ...state.data, files: [{ ...file, path: "it's.txt" }] } }));
  expect(other).toContain("Only an owner of this workspace can put files back. Ask one, or run this command in the folder of this chat.");
  expect(other).toContain("amc session rewind s-1 --to-turn 2 --file &#39;it&#39;\\&#39;&#39;s.txt&#39;");
  expect(other).not.toContain('data-act="h-back"');
  expect(String(changesView({ ...state, scope: "git" }))).not.toContain("h-back");
  for (const [data, there] of [[state.data, true], [{ ...state.data, files: [] }, false], [{ ...state.data, working: true }, false]] as const) expect(String(changesView({ ...state, owner: false, data })).includes("Let an AI review this")).toBe(there);
});

test("the box says what happens to each file before it asks for the password, and asks for none when nothing can go back", () => {
  const plan = { files: [{ path: "a.txt", what: "back", later: [4, 5] }, { path: "b.txt", what: "gone", later: [] }], stays: [{ path: "c.txt", why: "It stays as it is." }], otherSteps: 1 };
  const box = String(putBackView({ answer: 3, plans: { files: plan }, chat: null }));
  for (const words of ["Put 2 files back?", "What answers 4 and 5 wrote in it goes too.", "The AI made it. It goes away.", "What a command, a helper or another program changed stays as it is.", "What the AI wrote in these files is gone afterwards."]) {
    expect(box).toContain(words);
    expect(box.indexOf(words)).toBeLessThan(box.indexOf('type="password"'));
  }
  expect(String(putBackView({ answer: 3, plans: { files: { ...plan, files: [{ path: "a.txt", what: "already", later: [4] }] } }, chat: null }))).not.toContain('type="password"');
});

describe.runIf(process.env.AMC_PUBLIC_TASK_BROWSER === "1")("in a browser", () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  test("an owner puts a file back: the quiet chat is let go first, a wrong password changes nothing, and the chat gets a sentence for the AI", { timeout: BUSY_MAC }, async () => {
    const said: string[] = [], plan = { files: [{ path: file.path, what: "back", later: [] }], stays: [], otherSteps: 0, head: "f".repeat(64) };
    await withLook(browser, async ({ page, console: base, trouble, answers }) => {
      answers.chat.add(["Start", "Ready", "Read it", "Done", "Change the notes", "Changed"], { taskId: state.chat, tools: "workspace" });
      const quiet = { taskId: "quiet-chat-0001", sessionId: "s-1", state: "idle", revision: 4, userId: "owner", tools: "workspace", agentId: "default" };
      await page.route(/\/api\/v1\/changes\?/, (route) => route.fulfill({ json: { ok: true, data: state.data } }));
      await page.route(/\/api\/v1\/native-tasks\?/, (route) => { said.push("chats"); return route.fulfill({ json: { ok: true, data: { tasks: [quiet, { ...quiet, taskId: "busy-chat-00001", state: "running" }] } } }); });
      await page.route(/\/api\/v1\/native-tasks\/[^/]+\/release/, (route) => { said.push(`release ${route.request().url().match(/native-tasks\/([^/]+)/)![1]}`); return route.fulfill({ json: { ok: true, data: { ...quiet, state: "released" } } }); });
      await page.route("**/api/v1/changes/put-back**", (route) => {
        if (route.request().method() === "GET") { said.push(new URL(route.request().url()).searchParams.get("onward") === "1" ? "onward" : "plan"); return route.fulfill({ json: { ok: true, data: plan } }); }
        const { password, ...body } = route.request().postDataJSON();
        said.push(JSON.stringify(body));
        return password === "right" ? route.fulfill({ json: { ok: true, data: { files: [{ path: file.path, done: true }], record: "r" } } })
          : route.fulfill({ status: 403, json: { ok: false, error: "That is not your password. No file was changed.", code: "PASSWORD_WRONG" } });
      });
      await page.goto(`${base}/changes?chat=${state.chat}&answer=3&back=1`);
      const box = page.getByRole("dialog"), word = box.getByLabel("Your password");
      await box.getByRole("heading", { name: "Go back to before answer 3?" }).waitFor();
      expect(await box.getByRole("radio", { name: /^The files\s*The chat goes on here\.$/ }).isChecked()).toBe(true);
      await box.locator('[data-of="files"]').getByText("The text from before comes back.").waitFor();
      await word.fill("wrong");
      await page.keyboard.press("Enter");
      await box.getByText("That is not your password. No file was changed.").first().waitFor();
      expect(await word.inputValue()).toBe("");
      await word.fill("right");
      await box.getByRole("button", { name: "Go back", exact: true }).click();
      await page.getByText("This file is back: notes/a.txt.").waitFor();
      await page.waitForFunction(() => !document.body.textContent!.includes("That is not your password")); // no old refusal beside the success
      expect(await box.isVisible()).toBe(false);
      const sent = JSON.stringify({ chat: state.chat, answer: 3, head: plan.head, files: [file.path] });
      expect(said).toEqual(["chats", "release quiet-chat-0001", "plan", "onward", sent, sent]);
      expect(await page.evaluate(() => Object.values(sessionStorage).join("|"))).toContain("I put this file back to the state before your answer 3: notes/a.txt.");
      expect(trouble.filter((line) => !line.includes("403"))).toEqual([]);
    });
  });

  test("the button opens the file, and a refusal says what to do", { timeout: BUSY_MAC }, async () => {
    const sent: object[] = [];
    await withLook(browser, async ({ page, console: base }) => {
      await page.route(/\/api\/v1\/changes\?/, (route) => route.fulfill({ json: { ok: true, data: state.data } }));
      await page.route("**/api/v1/changes/open", (route) => { sent.push(route.request().postDataJSON());
        return sent.length === 1 ? route.fulfill({ json: { ok: true, data: { opensIn: "zed" } } }) : route.fulfill({ status: 409, json: { ok: false, code: "CHANGES_OPEN_NO_PROGRAM", error: "AMC did not find this program. Choose another one in Settings." } }); });
      await page.goto(`${base}/changes?chat=${state.chat}&answer=3`);
      await page.getByRole("button", { name: "Show in folder notes/a.txt" }).click();
      await page.locator("#toast").getByText("Zed opens the file.").waitFor();
      await page.getByRole("button", { name: "Show in folder notes/a.txt" }).click();
      await page.locator("#toast").getByText("AMC did not find this program. Choose another one in Settings.").waitFor();
      expect(sent).toEqual([1, 2].map(() => ({ chat: state.chat, path: "notes/a.txt", line: 4 })));
    });
  });

  test("a press sends the changes to the AI as the next question of this chat, and opens the chat", { timeout: BUSY_MAC }, async () => {
    const asked: object[] = [], task = { taskId: state.chat, sessionId: "s-1", state: "idle", revision: 4, tools: "none", agentId: "default", history: {} };
    await withLook(browser, async ({ page, console: base }) => {
      await page.route(/\/api\/v1\/changes(\/git)?\?/, (route) => route.fulfill({ json: { ok: true, data: state.data } }));
      await page.route(new RegExp(`/api/v1/native-tasks/${state.chat}(/turn)?\\?`), (route) => {
        if (route.request().method() === "POST") asked.push(route.request().postDataJSON());
        return route.fulfill({ json: { ok: true, data: route.request().method() === "POST" ? task : { task, events: [] } } });
      });
      for (const [scope, address] of [["All open changes", ""], ["", "&answer=3"]]) {
        await page.goto(`${base}/changes?chat=${state.chat}${address}`);
        await page.getByRole("button", { name: "Let an AI review this" }).waitFor();
        await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
        if (scope) { await page.getByRole("button", { name: scope }).click(); await page.getByRole("heading", { name: /All open changes in/ }).waitFor(); }
        await page.getByRole("button", { name: "Let an AI review this" }).click();
        await page.waitForURL(`**/chat?chat=${state.chat}`);
      }
      const id = expect.stringMatching(/^[-0-9a-f]{36}$/);
      expect(asked).toEqual([{ expectedRevision: 4, clientRequestId: id, prompt: "/review git" }, { expectedRevision: 4, clientRequestId: id, prompt: "/review 3" }]);
    });
  });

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

  test("Put it back covers the name of the other chat at work", { timeout: BUSY_MAC }, async () => {
    await withLook(browser, async ({ page, console: base }) => {
      const other = { taskId: "b".repeat(64), sessionId: "s-2", title: "Evening clinic", state: "running",
        revision: 1, userId: "owner", tools: "workspace", agentId: "default" };
      await page.addInitScript(() => localStorage.setItem("amc-cover", String(Date.now() + 60_000)));
      await page.route(/\/api\/v1\/changes\?/, route => route.fulfill({ json: { ok: true, data: state.data } }));
      await page.route(/\/api\/v1\/native-tasks\?/, route => route.fulfill({ json: { ok: true, data: { tasks: [other] } } }));
      await page.route("**/api/v1/changes/put-back**", route =>
        route.fulfill({ status: 409, json: { ok: false, error: "A chat still works here.", code: "CHANGES_LIVE_WRITER" } }));
      await page.goto(`${base}/changes?chat=${state.chat}&answer=3`);
      await page.getByRole("button", { name: "Put it back", exact: true }).click();
      const notice = page.locator("#toast");
      await notice.getByText(/still works in this folder/).waitFor();
      expect(await notice.innerText()).toContain("“[name]” still works");
      expect(await notice.innerText()).not.toContain(other.title);
      expect(await notice.getByRole("link", { name: "Open that chat" }).getAttribute("href")).toContain(other.taskId);
      await page.locator("#cover-sign").click();
      expect(await notice.textContent()).toContain(other.title);
    });
  });
});

test.each([true, false])("the owner's check button follows the available checks (%s)", hasChecks => {
  const data = { ...state.data, hasChecks };
  const page = String(changesView({ ...state, data }));
  expect(page).toContain("Run my checks");
  expect(page).toMatch(hasChecks ? /<span class=""><button[^>]*data-act="h-checks"/ : /<span class="pro"><button[^>]*data-act="h-checks"/);
  expect(String(changesView({ ...state, data, owner: false }))).not.toContain("Run my checks");
});

import { vi } from "vitest";
import { copyActs as takeActions } from "../../../src/console/assets/changes/takeOver.js";
import * as network from "../../../src/console/assets/api.js";

test.each([true, false])("the branch result names the destination and the commit made here (%s)", madeHere => {
  const sent = { host: "github.com", owner: "desk", repository: "notes", branch: "review", commit: "c".repeat(40) };
  const html = String(changesView({ ...state, made: { sent, ...(madeHere && { record: "one", commit: "a".repeat(40) }) } }));
  for (const text of ["review", "GitHub", "desk/notes", "cccccccccc"]) expect(html).toContain(text);
  expect(html.includes("Commit aaaaaaaaaa is made.")).toBe(madeHere);
});

test.each([[true, true, "", true], [false, true, "", false], [true, false, "", false], [true, true, "desk", false]] as const)(
  "the Simple send line respects ownership %s, Git %s and copy %s", (owner, git, folderCopy, shown) => {
    const html = String(changesView({ ...state, owner, data: { ...state.data, git, folderCopy } }));
    expect(html.includes("Send your work to GitHub or GitLab")).toBe(shown);
  });

test.each([1, 3])("the take-over box offers a choice for a group of files (%i)", async count => {
  const files = Array.from({ length: count }, (_, i) => ({ path: "notes-" + i, kind: "new" }));
  const request = vi.spyOn(network, "apiNativeRequest").mockResolvedValue({ files, stays: [] });
  try {
    const api = { show: vi.fn(), say: vi.fn(), toast: vi.fn() }, actions = takeActions({ chat: "one", agent: "default", reload: vi.fn() });
    await actions["h-take"]("", {}, api);
    const html = String(api.show.mock.calls[0]?.[0]);
    expect(html).toContain(count === 1 ? "Take this change over?" : "Take these changes over?");
    expect(html.match(/type="checkbox"/g) ?? []).toHaveLength(count === 1 ? 0 : 3);
    if (count === 3) {
      await actions["h-take-yes"]("", { querySelectorAll: () => files.map((_, value) => ({ value })) }, api);
      expect(api.toast).toHaveBeenCalledWith("Choose at least one file.", { stay: true });
      expect(request).toHaveBeenCalledOnce();
    }
  } finally { request.mockRestore(); }
});
