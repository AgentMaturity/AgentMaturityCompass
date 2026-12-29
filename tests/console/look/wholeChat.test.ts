import { typeDuringReplacement } from "./clinic.js";
import { talk } from "../../../src/console/assets/chat/talk.js";
import { neededPaper } from "../../../src/console/assets/chat/needed.js";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { ChatStandIn } from "./chatStandIn.js";
import { CLAUDE, clinic, drafts, holdReplacement, withChat } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** A chat with a folder goes on in a copy that has all of its steps. */
const NOW = "f".repeat(64), BEFORE = "e".repeat(64);
const names = (page: Page) => page.locator(".c-list .c-open strong").allInnerTexts();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const words = (page: Page, text: string) => page.locator(".c-scroll").getByText(text, { exact: true });

/** A chat that read a file, newer than the others. */
function withFolder(toolsDigest: string, patch: Partial<ChatStandIn> = {}): { chats: ChatStandIn; id: string } {
  const chats = clinic({ folder: true, ...patch });
  const chat = chats.add(["What does the price list say?", "Gloves cost 4."], { title: "The price list", provider: "anthropic", model: CLAUDE.model, tools: "workspace", toolsDigest, state: "idle", at: Date.now() + 1000 });
  chat.events.splice(1, 0, { cursor: 2, kind: "tool", text: "fs.read", toolCallId: "call_1", status: "completed", evidence: "committed" });
  chat.events.forEach((event, index) => Object.assign(event, { cursor: index + 1 }));
  chat.view = { ...chat.view, nextCursor: chat.events.length };
  return { chats, id: chat.view.taskId };
}

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a chat with a folder goes on in a copy", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test.each(["first read", "later read", "new rules"])("the list keeps the latest open folder after changing chats (%s)", mode => {
    const { chats, id } = withFolder(NOW), chat = chats.chats.get(id)!;
    const addRead = (readFolder: string) => {
      const at = chat.events.length, toolCallId = "look" + at;
      chat.events.push({ cursor: at + 1, kind: "tool", toolCallId, text: "folder_read", status: "pending", evidence: "committed" },
        { cursor: at + 2, kind: "tool-update", toolCallId, text: "notes.md", status: "completed", readFolder, evidence: "committed" });
      chat.view = { ...chat.view, nextCursor: chat.events.length };
    };
    if (mode !== "first read") addRead("docs");
    chats.say = () => { addRead("prices"); return { text: "The next price is 5." }; };
    const other = [...chats.chats.values()].find(row => row.view.title === "Table of stock orders")!.view.taskId;
    let changed = false;
    chats.instead = action => {
      if (action !== "chats/terminal") return;
      const readFolder = [...chat.events].reverse().find(event => event.readFolder)?.readFolder;
      const readFolders = { ...(readFolder && { [id]: readFolder }), ...(!changed && { [other]: "stock" }) };
      return { status: 200, body: { ok: true, data: { chats: [], notes: [], readFolders } } };
    };
    return withChat(browser, async ({ page }) => {
      const row = page.locator(`.c-list .c-open[data-native-task-id="${id}"]`), box = page.locator("#c-in");
      const stock = page.locator(".c-list").getByText("Read in stock", { exact: true });
      await stock.waitFor();
      if (mode !== "new rules") {
        await box.fill("And the notes?");
        await box.press("Enter");
        await words(page, "The next price is 5.").waitFor();
      }
      const expected = mode === "new rules" ? "Read in docs" : "Read in prices";
      await row.getByText(expected, { exact: true }).waitFor();
      await page.locator(".c-list .c-open", { hasText: "Holiday opening hours" }).first().click();
      await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
      expect(await row.innerText()).toContain(expected);
      if (mode === "new rules") {
        changed = true;
        await page.route("**/native-tasks/options?*", async route => {
          const response = await route.fetch(), body = await response.json();
          body.data.scope.digest = BEFORE;
          await route.fulfill({ response, json: body });
        });
        const refreshed = page.waitForResponse("**/chats/terminal?*");
        await page.evaluate(() => { dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type: "HOUSE_RULES_CHANGED" } })); });
        await refreshed;
        await row.getByText(expected, { exact: true }).waitFor();
        expect(await stock.count()).toBe(0);
      }
      await page.reload();
      await row.getByText(expected, { exact: true }).waitFor();
    }, { chats, at: "?chat=" + id });
  });

  test("after the rules changed one button takes the chat along, with its steps, its pin and the words in the field", () => {
    const { chats, id } = withFolder(BEFORE, { marks: {} });
    chats.marks = { [id]: { pinned: true } };
    return withChat(browser, async ({ page }) => {
      await page.getByText("The rules for this folder changed since this chat began. It can go on in a copy with all that was said. The copy takes its place in the list.", { exact: true }).waitFor();
      expect(await button(page, "Send").isDisabled()).toBe(true);
      await page.locator("#c-in").fill("And masks?");
      await picture(page, "new-rules-1440-dark");
      await button(page, "Go on under the new rules").click();
      await page.locator(".c-scroll").getByText("From here the new rules count.").waitFor();
      expect(chats.sent.find(({ path }) => path.endsWith("/fork"))!.body).toEqual({ clientRequestId: expect.any(String), expectedRevision: 1, whole: true, newTools: true, replaces: true });
      await words(page, "Gloves cost 4.").waitFor();
      expect(await page.locator(".c-scroll").innerText()).toContain("1 step");
      expect((await names(page)).filter((name) => name === "The price list")).toHaveLength(1);
      expect(Object.values(chats.marks!)).toEqual([{ pinned: true }]);
      expect(chats.marks![id]).toBeUndefined();
      expect(await page.locator("#c-in").inputValue()).toBe("And masks?");
      expect(await button(page, "Send").isDisabled()).toBe(false);
      await picture(page, "new-rules-after-1440-dark");
    }, { chats });
  });

  test("with the rules as they were there is no such button, and New chat from here takes everything along too", () => {
    const { chats } = withFolder(NOW);
    return withChat(browser, async ({ page }) => {
      await words(page, "Gloves cost 4.").waitFor();
      expect(await button(page, "Go on under the new rules").count()).toBe(0);
      await button(page, "More for this chat").click();
      await button(page, "New chat from here").click();
      await page.getByText("the steps where AMC can copy them").waitFor();
      await button(page, "New chat from here").click();
      await page.locator(".c-scroll").getByText("A new chat from here.").waitFor();
      expect(chats.sent.at(-1)!.body).toEqual({ clientRequestId: expect.any(String), expectedRevision: 1, whole: true });
      await words(page, "Gloves cost 4.").waitFor();
    }, { chats });
  });

  test.each([1, 250])("the copy notice stays in view after an answer of %i lines", size => {
    const { chats, id } = withFolder(NOW);
    const text = "Gloves cost 4.\n".repeat(size).trim();
    const original = chats.chats.get(id)!;
    Object.assign(original.events.at(-1)!, { text });
    chats.instead = (action, body) => {
      if (action !== "fork") return;
      const copy = chats.add(["What does the price list say?", text], { title: "Copied list", provider: "anthropic", model: CLAUDE.model });
      Object.assign(copy.view, { stepsStayed: true, forkedFrom: id, clientRequestId: body.clientRequestId });
      return { status: 202, body: { ok: true, data: copy.view } };
    };
    return withChat(browser, async ({ page }) => {
      await button(page, "More for this chat").click();
      await button(page, "New chat from here").click();
      await button(page, "New chat from here").click();
      const link = page.locator("#nativeTaskTranscript").getByRole("button", { name: "Open the old chat" });
      await link.waitFor();
      expect(await link.count()).toBe(1);
      await expect.poll(() => link.evaluate(node => {
        const rect = node.getBoundingClientRect(), frame = node.closest(".c-scroll")!.getBoundingClientRect();
        return rect.top >= frame.top && rect.bottom <= frame.bottom;
      })).toBe(true);
      await page.reload();
      await link.waitFor();
      expect(await page.locator("#nativeTaskTranscript").innerText()).toContain("The steps stayed there.");
      await link.click();
      await page.waitForURL(url => url.searchParams.get("chat") === id);
      await page.locator("#nativeTaskTranscript").getByText("What does the price list say?").waitFor();
      expect(new URL(page.url()).searchParams.get("chat")).toBe(id);
    }, { chats, at: "?chat=" + id });
  });

  test("AMC says why it copies nothing, and the chat stays", () => {
    const why = "AMC cannot copy this chat now: its last answer did not end.";
    const { chats, id } = withFolder(BEFORE, { instead: (action) => action === "fork" ? { status: 409, body: { ok: false, code: "NATIVE_FORK_UNSEALED", error: why } } : undefined });
    return withChat(browser, async ({ page }) => {
      await button(page, "Go on under the new rules").click();
      await page.getByRole("dialog").getByText(why).waitFor();
      await page.keyboard.press("Escape");
      expect(await button(page, "Go on under the new rules").isEnabled()).toBe(true);
      expect(new URL(page.url()).searchParams.get("chat") ?? id).toBe(id);
    }, { chats });
  });

  test.each([true, false])("an open chat checks an announced change before offering a copy (fits %s)", fits => {
    const { chats, id } = withFolder(NOW);
    return withChat(browser, async ({ page }) => {
      const send = button(page, "Go on under the new rules"), start = page.url();
      await words(page, "Gloves cost 4.").waitFor();
      await page.route("**/native-tasks/options?*", async route => {
        const response = await route.fetch(), body = await response.json();
        body.data.scope.digest = BEFORE;
        await route.fulfill({ response, json: body });
      });
      const task = chats.chats.get(id)!;
      const fullChat = (url: URL) => url.pathname.endsWith("/native-tasks/" + id) && url.searchParams.get("cursor") === "0";
      let release!: () => void;
      const hold = new Promise<void>(done => { release = done; });
      await page.route(fullChat, async route => {
        await hold;
        await route.continue();
      });
      const started = page.waitForRequest(request => fullChat(new URL(request.url())));
      await page.evaluate(() => {
        const watch = new MutationObserver(records => {
          const selector = '[data-act="new-rules"]';
          for (const { addedNodes } of records) for (const node of addedNodes) {
            if (node instanceof Element && (node.matches(selector) || node.querySelector(selector))) document.body.dataset.offered = "yes";
          }
        });
        watch.observe(document.body, { subtree: true, childList: true });
        dispatchEvent(new CustomEvent("amc-house-changed", { detail: { type: "HOUSE_RULES_CHANGED" } }));
      });
      try {
        await started;
        await page.locator("#c-in").fill("And masks?");
        const added = chats.add(["Order gloves", "Done."], { title: "New supply order" });
        await page.evaluate(() => dispatchEvent(new Event("amc-requests-changed")));
        await page.locator(`.c-list [data-native-task-id="${added.view.taskId}"]`).waitFor();
        expect(await send.count()).toBe(0);
        task.view = { ...task.view, title: "Updated price list", toolsDigest: fits ? BEFORE : NOW };
      } finally { release(); }
      await page.getByRole("heading", { level: 1, name: "Updated price list" }).waitFor();
      expect(await page.locator("#c-in").inputValue()).toBe("And masks?");
      if (fits) expect(await page.locator("body").getAttribute("data-offered")).toBeNull();
      else await send.waitFor();
      expect(page.url()).toBe(start);
    }, { chats, at: "?chat=" + id });
  });

  test("the address of an ended chat keeps the explanation beside a fresh question", () => {
    const { chats, id } = withFolder(NOW);
    chats.chats.get(id)!.gone = true;
    const reason = "The words of this chat have been deleted.";
    chats.instead = action => action === "read" ? { status: 404, body: { ok: false, code: "NATIVE_TASK_NOT_FOUND", error: reason } } : undefined;
    return withChat(browser, async ({ page }) => {
      await page.getByText(reason, { exact: false }).first().waitFor();
      expect(await page.locator("#c-in").inputValue()).toBe("");
    }, { chats, at: "?chat=" + id });
  });

  test("the address of a program chat opens the question saved by that program", () => {
    const { chats } = withFolder(NOW);
    chats.programs.enabled = true;
    chats.programs.interrupt();
    return withChat(browser, async ({ page }) => {
      await words(page, "Before restart").waitFor();
      expect(await words(page, "What does the price list say?").count()).toBe(0);
    }, { chats, at: "?chat=" + chats.programs.chat.taskId });
  });
});

test.each([{ command: "make check" }, { page: "https://example.org/help" }])("only the owner gets the switch for %j", need => {
  const task = { handed: { kind: "question", questions: [{ ...need, question: "Check this" }] } };
  const render = (role: string, readOnly = false) => String(neededPaper({ task, me: { userId: "a", roles: [role] }, readOnly }));
  expect(render("OWNER")).toContain('data-act="needed-open"');
  expect(render("OPERATOR")).not.toContain("needed-open");
  expect(render("VIEWER", true)).not.toContain("<button");
  expect(render("VIEWER", true)).toContain("Check this");
  expect(neededPaper({ task: { handed: { kind: "question", questions: [{ question: "Which?" }] } } })).toBe("");
});

test("a reloaded copy links to the original steps once, unless another copy notice is showing", () => {
  const draw = (stepsStayed: boolean, next = "") => String(talk({ task: { forkedFrom: "source", stepsStayed }, turns: [], next }));
  const line = "This chat began with the questions and the finished answers of another one. The steps stayed there.";
  const page = draw(true);
  expect(page).toContain(line);
  expect(page.match(/Open the old chat/g)).toHaveLength(1);
  expect(page).toContain("source");
  expect(draw(false)).not.toContain(line);
  expect(draw(true, "A new chat from here.")).not.toContain(line);
  expect(draw(true, "A new chat from here.").match(/c-mark/g)).toHaveLength(1);
});

import { growsLong, tellFull, wholeActs } from "../../../src/console/assets/chat/whole.js";
import { vi } from "vitest";

test("the copy reminder belongs to the writer and waits for the answer and the current rules", () => {
  const { chats, id } = withFolder(NOW);
  const task = { ...chats.chats.get(id)!.view, history: { long: true } };
  const view = { task, turns: [], can: { scope: { ready: true, digest: NOW } } };
  const draw = (patch = {}) => String(growsLong({ ...view, ...patch }));
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, text: string) => saved.set(key, text) });
  vi.stubGlobal("document", { getElementById: () => null, querySelector: () => null });
  try {
    expect(draw()).toContain("Go on in a copy");
    expect(draw({ busy: true })).toMatch(/<button(?=[^>]*copy-long)[^>]*disabled/);
    for (const patch of [{ readOnly: true }, { stale: true }, { task: { ...task, history: {} } },
      { turns: [{}], task: { ...task, toolsDigest: BEFORE } }]) expect(draw(patch)).not.toContain("copy-long");
    const drawState = vi.fn();
    wholeActs["long-later"](null, null, { state: { chat: { task } }, draw: drawState });
    expect(drawState).toHaveBeenCalledWith({ longLeft: id });
    expect(draw()).not.toContain("copy-long");
    expect(draw({ task: { ...task, taskId: "another" } })).toContain("copy-long");
  } finally { vi.unstubAllGlobals(); }
});

test("a full chat offers its successor before another copy", async () => {
  const ask = vi.fn();
  const buttons = async (changes = {}) => {
    await tellFull({ ask, state: { chats: [{ taskId: "a", title: "Water", ...changes }] } }, "a");
    return String(ask.mock.calls.at(-1)![2]);
  };
  expect(await buttons()).toContain("copy-full");
  const next = await buttons({ continuedBy: "b" });
  expect(next).toContain("Open the next chat");
  expect(next).not.toContain("copy-full");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("one press continues a long chat in one replacement", async () => {
  const browser = await startBrowser();
  const { chats, id } = withFolder(NOW);
  const chat = chats.chats.get(id)!;
  chat.view = { ...chat.view, history: { ...chat.view.history, long: true } };
  try {
    await withChat(browser, async ({ page }) => {
      await typeDuringReplacement(page, id, () => button(page, "Go on in a copy").click());
      await page.getByText("From here the chat goes on in this copy.", { exact: true }).first().waitFor();
      expect(chats.sent.filter(row => row.path.endsWith("/fork")).map(row => row.body)).toEqual([
        { clientRequestId: expect.any(String), expectedRevision: 1, whole: true, replaces: true }
      ]);
      expect((await names(page)).filter(name => name === "The price list")).toHaveLength(1);
    }, { chats });
  } finally { await browser.close(); }
}, BUSY_MAC);

test("both prompts to take the new rules show progress only while AMC copies this chat", async () => {
  const { newRules } = await import("../../../src/console/assets/chat/whole.js");
  const { failCard } = await import("../../../src/console/assets/chat/fails.js");
  const task = { title: "Notes", taskId: "one", sessionId: "session", state: "idle", tools: "workspace", toolsDigest: BEFORE };
  for (const copyingRules of [undefined, "one", "two"]) {
    const view = { task, turns: [{ steps: [], pictures: [] }], can: { scope: { ready: true, digest: NOW } }, copyingRules };
    const fail = { ai: {}, kind: "newRules", begun: true, copy: task.taskId, copyingRules };
    for (const button of [newRules(view), failCard(fail)]) {
      const tag = String(button).match(/<button [^>]*data-act="new-rules"[^>]*>/)?.[0];
      expect(tag).toBeDefined();
      expect(tag?.includes('aria-busy="true"')).toBe(copyingRules === "one");
      expect(tag?.includes("disabled")).toBe(copyingRules === "one");
    }
  }
  const unnamed = newRules({ task: { ...task, taskId: undefined }, turns: [{ steps: [], pictures: [] }], can: { scope: { ready: true, digest: NOW } } });
  expect(String(unnamed)).toContain('data-act="new-rules"');
  expect(String(unnamed)).not.toContain('aria-busy="true"');
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the new rules keep the words typed while the copy opens", async () => {
  const browser = await startBrowser(), { chats, id } = withFolder(BEFORE);
  try {
    await withChat(browser, async ({ page }) => {
      await typeDuringReplacement(page, id, async () => {
        const press = button(page, "Go on under the new rules");
        await press.click();
        await page.locator('[data-act="new-rules"][aria-busy="true"]:disabled').waitFor();
        expect(await page.locator("#c-in").isEditable()).toBe(true);
      });
      await page.getByText("From here the new rules count.", { exact: true }).first().waitFor();
      expect(chats.sent.filter(row => row.path.endsWith("/fork"))).toHaveLength(1);
      expect(await page.locator('[data-act="new-rules"]').count()).toBe(0);
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

function refusedTurn() {
  const { chats, id } = withFolder(NOW);
  chats.instead = (action, _, chat) => {
    if (action !== "turn" || chat?.view.taskId !== id) return;
    chat.view = { ...chat.view, toolsDigest: BEFORE };
    return { status: 409, body: { ok: false, code: "NATIVE_SCOPE_CHANGED", error: "The rules have changed." } };
  };
  return { chats, id, question: "What sizes of gloves are there?" };
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["another chat", "another chat and back", "reload", "a stopped reload"])("the refused question waits in the copy during a slow opening (%s)", async leave => {
  const browser = await startBrowser(), { chats, id, question } = refusedTurn();
  try {
    await withChat(browser, async ({ page }) => {
      const box = page.locator("#c-in"), press = button(page, "Go on under the new rules");
      await box.fill(question);
      await box.press("Enter");
      await press.waitFor();
      let release!: () => void, started!: (id: string) => void, first = true;
      const held = new Promise<void>(resolve => { release = resolve; }), back = leave === "another chat and back";
      const reading = new Promise<string>(resolve => { started = resolve; });
      await page.route("**/native-tasks/*/timeline?*", async route => {
        const number = new URL(route.request().url()).pathname.split("/").at(-2)!;
        if (number !== id && (first || !back)) { first = false; started(number); await held; }
        await route.fallback();
      });
      const next = "And the price of masks?";
      try {
        await press.click();
        const copy = await reading;
        await page.waitForURL(url => url.searchParams.get("chat") === copy);
        expect(await box.inputValue()).toBe("");
        if (leave.endsWith("reload")) {
          // The page that is left runs on until AMC has sent the new one, and it still hears from AMC.
          await page.route("**/console/chat?*", async route => { release(); await new Promise(resolve => { setTimeout(resolve, 500); }); await route.fallback(); }, { times: 1 });
          if (leave === "reload") await page.reload({ waitUntil: "commit" });
          else await page.evaluate(() => { location.reload(); setTimeout(() => window.stop(), 300); });
        } else {
          await box.fill(next);
          expect(await button(page, "Send").isDisabled()).toBe(true);
          await box.press("Enter");
          await page.locator(".c-list .c-open", { hasText: "Holiday opening hours" }).first().click();
          await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
          expect(await box.inputValue()).toBe("");
          if (!back) release();
          await page.locator(`.c-list .c-open[data-native-task-id="${copy}"]`).click();
          await page.waitForURL(url => url.searchParams.get("chat") === copy);
          if (back) { // the first opening ends only now, beside a copy that stands open already
            await words(page, "Gloves cost 4.").waitFor();
            const late = page.waitForResponse(answer => answer.url().includes(`${copy}/timeline`));
            release();
            await late;
            await page.waitForTimeout(500);
          }
        }
      } finally { release(); }
      const goesOut = leave === "a stopped reload"; // the page stays, so nothing came between
      await words(page, goesOut ? "This is a made-up answer." : "Gloves cost 4.").waitFor();
      expect(await box.inputValue()).toBe(goesOut ? "" : leave === "reload" ? question : question + "\n\n" + next);
      expect(chats.sent.filter(row => row.path.endsWith("/turn"))).toHaveLength(goesOut ? 2 : 1);
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["changed", "cleared", "same"])("the copy sends the refused question and keeps the next draft (%s)", async edit => {
  const browser = await startBrowser(), { chats, id, question } = refusedTurn();
  const draft = edit === "changed" ? "And the price of masks?" : edit === "same" ? question : "";
  try {
    await withChat(browser, async ({ page }) => {
      const box = page.locator("#c-in"), press = button(page, "Go on under the new rules");
      await box.fill(question);
      await box.press("Enter");
      await press.waitFor();
      await box.fill("Let me check.");
      let copy = "";
      await page.route("**/native-tasks/*?*", async route => {
        const url = new URL(route.request().url()), number = url.pathname.split("/").at(-1)!;
        if (!copy && number !== id && route.request().method() === "GET" && url.searchParams.get("cursor") === "0") {
          copy = number;
          await page.locator('[data-act="new-rules"][aria-busy="true"]:disabled').waitFor();
          await box.fill(draft);
        }
        await route.fallback();
      });
      await press.click();
      await page.locator(".c-text").getByText("This is a made-up answer.").first().waitFor();
      expect(new URL(page.url()).searchParams.get("chat")).toBe(copy);
      expect(chats.sent.filter(row => row.path.endsWith("/turn")).map(row => [row.path, row.body.prompt])).toEqual([
        [`/api/v1/native-tasks/${id}/turn`, question], [`/api/v1/native-tasks/${copy}/turn`, question]
      ]);
      expect(await box.inputValue()).toBe(draft);
      expect(await page.evaluate(`import("./assets/chat/bar.js").then(({ draft }) => [draft("${id}"), draft("${copy}")])`)).toEqual(["", draft]);
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test.each(["another chat", "a mistake, then the list", "a mistake, then the same press", "a reload"])("the words stand in the copy before it is open (%s)", async how => {
  const browser = await startBrowser(), { chats, id, question } = refusedTurn(), fails = how.startsWith("a mistake"), next = "And the price of masks?";
  try {
    await withChat(browser, async ({ page }) => {
      const box = page.locator("#c-in"), press = button(page, "Go on under the new rules"), row = (chat: string) => page.locator(`.c-list .c-open[data-native-task-id="${chat}"]`);
      const forks = () => chats.sent.filter(({ path }) => path.endsWith("/fork")).length;
      await box.fill(question);
      await box.press("Enter");
      await press.waitFor();
      const { reading, release } = await holdReplacement(page, id, fails);
      let copy: string;
      try {
        await press.click();
        copy = await reading;
        expect(await drafts(page, id, copy)).toEqual([question, question]);
        await box.fill(next);
        const both = `${question}\n\n${next}`;
        expect(await drafts(page, id, copy)).toEqual([both, both]); // the old one keeps them until the copy stands open
        if (how === "another chat") {
          await page.locator(".c-list .c-open", { hasText: "Holiday opening hours" }).first().click();
          await page.getByRole("heading", { level: 1, name: "Holiday opening hours" }).waitFor();
          expect(await box.inputValue()).toBe("");
        } else if (how === "a reload") {
          await page.reload({ waitUntil: "commit" });
          await button(page, "Open the next chat").waitFor();
        }
      } finally { release(); }
      if (fails) {
        await page.locator('[data-act="new-rules"]:enabled').waitFor();
        expect(await box.inputValue()).toBe(next);
      }
      const again = how === "a mistake, then the same press";
      await (again ? press : how === "a reload" ? button(page, "Open the next chat") : row(copy)).click();
      await page.waitForURL(url => url.searchParams.get("chat") === copy);
      if (again) await words(page, "This is a made-up answer.").waitFor(); // the question went out in the copy, as after a first press
      else await words(page, "Gloves cost 4.").waitFor();
      const left = again ? next : `${question}\n\n${next}`;
      expect(await box.inputValue()).toBe(left);
      expect(await drafts(page, id, copy)).toEqual(["", left]);
      expect(forks()).toBe(1);
      expect(chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ path }) => path.split("/").at(-2))).toEqual(again ? [id, copy] : [id]);
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a message that waits goes along under the new rules", async () => {
  const browser = await startBrowser(), { chats, id } = withFolder(NOW, { say: (question) => ({ text: `This is the answer to: ${question}`, waitAt: 12 }) });
  try {
    await withChat(browser, async ({ page }) => {
      const box = page.locator("#c-in"), list = page.getByRole("group", { name: "Messages that wait" }), chat = chats.chats.get(id)!;
      await box.fill("One");
      await box.press("Enter");
      await page.locator("#c-live").getByText("This is").waitFor();
      await box.fill("Two");
      await button(page, "After this answer").click();
      await list.waitFor();
      chat.view = { ...chat.view, toolsDigest: BEFORE };
      await expect.poll(() => typeof chat.goOn).toBe("function");
      chat.goOn!();
      const press = button(page, "Go on under the new rules");
      await press.waitFor();
      expect(await list.innerText()).toMatch(/1 message waits\s+It waits for you\.\s+Two/);
      await press.click();
      await page.getByText("From here the new rules count.", { exact: true }).first().waitFor();
      expect(await list.innerText()).toMatch(/1 message waits\s+It waits for you\.\s+Two/);
      await button(page, "Send it").click();
      await expect.poll(() => chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ path, body }) => [path.split("/").at(-2) === id, body.prompt])).toEqual([[true, "One"], [false, "Two"]]);
      await list.waitFor({ state: "detached" });
    }, { chats, at: "?chat=" + id, options: { viewport: { width: 1440, height: 900 } } });
  } finally { await browser.close(); }
}, BUSY_MAC);
