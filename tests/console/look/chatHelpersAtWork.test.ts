import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { ChatHelper } from "../../../src/studio/chatHelpers.js";
import { followHelpers, headline, helperActs, helpers } from "../../../src/console/assets/chat/helpers.js";
import { clinic, withChat } from "./clinic.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

pageIsThere("chat");
const START = Date.now() - 125_000;
const one = (id: string, name: string, more: Partial<ChatHelper> = {}): ChatHelper => ({ id, name, task: "Read all price lists and name the cheapest gloves.", state: "working",
  startedAt: START, endedAt: null, lastStep: { text: "fs.read prices/gloves.md", status: "completed" }, tokens: 1204, ...more });

test("the heading counts the helpers in words", () => {
  const working = one("a", "x"), done = one("b", "y", { state: "done" });
  expect([[working], [working, working, working], [working, done], [working, working, done], [done], [done, done], [done, one("c", "z", { state: "stopped", note: "A person stopped it." })]].map(headline))
    .toEqual(["1 helper works", "3 helpers work", "1 of 2 helpers works", "2 of 3 helpers work", "1 helper finished", "2 helpers finished", "2 helpers ended"]);
});

test.each([false, true])("a finished helper follows the current folder rules while its steps open (late reply %s)", async late => {
  const task = { taskId: late ? "later" : "now", revision: 1, state: "idle", tools: "workspace" };
  const turn = { steps: [{ text: "delegate" }] }, chat = { task, events: [{ kind: "tool", text: "delegate" }] };
  const api = { state: { open: task.taskId, times: [], chat, can: { scope: { ready: true, digest: "before" } } } };
  const box = { contains: () => false, querySelectorAll: () => [], querySelector: () => null };
  const render = () => String(helpers({ task, readOnly: false, can: api.state.can }, turn));
  let release!: () => void;
  const held = new Promise<void>(done => { release = done; });
  vi.stubGlobal("window", { location: { pathname: "/console/chat" } });
  vi.stubGlobal("document", { getElementById: () => box });
  vi.stubGlobal("fetch", async (path: string) => {
    const name = api.state.can.scope.digest === "before" ? { readFolder: "docs" } : {};
    const lastStep = { text: "folder_read", status: "completed", ...name };
    const helper = one("child", "reader", { state: "done", endedAt: START + 1, lastStep });
    if (!path.includes("/helpers/child")) return Response.json({ ok: true, data: { helpers: [helper] } });
    if (late) await held;
    return Response.json({ ok: true, data: { helper, events: [{ kind: "tool", text: "folder_read", toolCallId: "r" },
      { kind: "tool-update", toolCallId: "r", text: "Read.", status: "completed", ...name }] } });
  });
  try {
    followHelpers(api);
    await vi.waitFor(() => expect(render()).toContain("Last step: <bdi data-named>Read in docs</bdi>"));
    const opening = helperActs["helper-open"]("child", null, api);
    if (!late) {
      await opening;
      expect(render().match(/Read in docs/g)).toHaveLength(2);
    }
    api.state.can = { scope: { ready: true, digest: "after" } };
    expect(render()).not.toContain("Read in docs");
    followHelpers(api);
    release();
    await opening;
    await vi.waitFor(() => expect(render()).toContain("Read in another folder"));
    expect(render()).not.toContain("Read in docs");
  } finally { release(); vi.unstubAllGlobals(); }
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("helpers at work under the answer", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  /** A chat that is being answered and has sent out helpers. The stand-in keeps the list, as the server would. */
  function chat(list: ChatHelper[], state: "running" | "idle" = "running", refuse?: string) {
    const chats = clinic(), { view, events } = chats.add(["Which gloves are the cheapest?"], { state, title: "Cheapest gloves" });
    for (const { id, name } of list) events.push({ cursor: events.length + 1, kind: "tool", text: `delegate ${name}`, toolCallId: `call-${id}`, status: "in_progress", evidence: "committed" } as unknown as typeof events[number]);
    chats.chats.get(view.taskId)!.view = { ...view, nextCursor: events.length };
    const asked: string[] = [];
    let stopped: unknown = null;
    chats.instead = (name, body) => {
      const [address, id, stop] = /^(?:native-tasks\/[0-9a-f]{64}\/)?helpers(?:\/([^/]+)(\/stop)?)?$/.exec(name) ?? [];
      if (address === undefined) return undefined;
      asked.push(id ? `${id}${stop ?? ""}` : "all");
      if (stop && refuse) return { status: 409, body: { ok: false, code: "HELPER_FINISHED", error: refuse } };
      const at = list.findIndex(helper => helper.id === id), give = (data: object) => ({ status: 200, body: { ok: true, data } });
      if (stop) { stopped = body; list[at] = { ...list[at]!, state: "stopped", note: "A person stopped it.", endedAt: Date.now() }; return give({ status: "stopped" }); }
      if (id) return give({ helper: list[at], events: [{ cursor: 1, kind: "user", text: "Read all price lists." }, { cursor: 2, kind: "tool", text: "fs.read prices/gloves.md", toolCallId: "t1", status: "pending" },
        { cursor: 3, kind: "tool-update", text: "Fixture: gloves, size M", toolCallId: "t1", status: "completed" }] });
      return give({ helpers: list });
    };
    return { chats, asked, id: view.taskId, stopped: () => stopped };
  }
  const open = (page: Page, { id }: ReturnType<typeof chat>) => page.goto(page.url().replace(/\?.*$/, "") + `?chat=${id}`);
  const part = (page: Page) => page.locator("#c-helpers");
  const focused = (page: Page) => page.evaluate(() => document.activeElement?.id);

  test("shows each one, opens its steps and stops one, with the keyboard alone", () => {
    const now = chat([one("child-1", "price-reader"), one("child-2", "<b>looker</b>", { lastStep: null, startedAt: Date.now() })]);
    return withChat(browser, async ({ page, trouble }) => {
      await open(page, now);
      const heading = part(page).locator("summary").first();
      await expect.poll(() => heading.innerText()).toBe("2 helpers work");
      await heading.focus(); await page.keyboard.press("Enter");
      const words = await part(page).innerText();
      for (const said of ["price-reader · Works now · 2 minutes", "Read all price lists", "Last step: Read prices/gloves.md", "<b>looker</b> · Works now · under a minute"]) expect(words).toContain(said);
      expect(words).not.toContain("child-1"); // the number of the record stands in Pro
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("open-child-1");
      await page.keyboard.press("Enter");
      await expect.poll(() => page.locator("#open-child-1").getAttribute("aria-expanded")).toBe("true");
      expect(await part(page).locator("li details summary").innerText()).toBe("Read prices/gloves.md");
      expect(await focused(page)).toBe("open-child-1");
      await picture(page, "helpers-work-1440-dark");
      expect(trouble).toEqual([]);
      for (const measure of [cutOff, outOfReach, tooSmall, faint]) expect(await measure(page)).toEqual([]);
      await page.keyboard.press("Tab");
      expect(await focused(page)).toBe("stop-child-1");
      await page.keyboard.press("Enter");
      await page.locator("#toast").getByText("Stopped price-reader. The others and the answer go on.").waitFor();
      await expect.poll(() => heading.innerText()).toBe("1 of 2 helpers works");
      expect(await part(page).innerText()).toContain("price-reader · A person stopped it · 2 minutes");
      expect([now.stopped(), await page.locator("#stop-child-1").count(), await page.locator("#stop-child-2").count()]).toEqual([{ expectedRevision: 1 }, 0, 1]);
      await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
      expect(await part(page).innerText()).toContain("Record child-1 · 1204 tokens");
      expect(trouble).toEqual([]);
    }, { chats: now.chats });
  });

  test("a helper that is through already says so, and an unchecked one shows nothing of itself", () => {
    const now = chat([one("child-1", "price-reader"), one("child-2", "looker", { task: "", lastStep: null, tokens: null, unchecked: "AMC could not check the record of this helper. Its steps are not shown." })], "running", "This helper has finished already.");
    return withChat(browser, async ({ page }) => {
      await open(page, now);
      await part(page).locator("summary").first().click();
      await part(page).getByText("AMC could not check the record of this helper. Its steps are not shown.").waitFor();
      expect(await page.locator("#open-child-2").count()).toBe(0);
      await page.locator("#stop-child-1").click();
      await page.locator("#toast").getByText("This helper has finished already.").waitFor();
    }, { chats: now.chats, options: { viewport: { width: 390, height: 844 }, colorScheme: "light" } });
  });

  test("a finished answer asks once and offers no Stop, and a chat without helpers never asks", () => {
    const now = chat([one("child-1", "price-reader", { state: "done", endedAt: START + 61_000 })], "idle"), none = chat([], "idle");
    now.chats.chats.set(none.id, none.chats.chats.get(none.id)!);
    return withChat(browser, async ({ page }) => {
      await open(page, now);
      await expect.poll(() => part(page).locator("summary").first().innerText()).toBe("1 helper finished");
      await part(page).locator("summary").first().click();
      expect(await part(page).innerText()).toContain("price-reader · Finished · 1 minute");
      expect(await page.locator("#stop-child-1").count()).toBe(0);
      await page.waitForTimeout(5000);
      const before = now.asked.length; expect(now.asked.every(one => one === "all") && before <= 2).toBe(true); // once for each time the page opened
      await page.goto(page.url().replace(/\?.*$/, "") + `?chat=${none.id}`);
      await page.locator(".c-turn").first().waitFor();
      expect(await part(page).count()).toBe(0);
      expect(now.asked.length).toBe(before);
    }, { chats: now.chats });
  });
});

import { noHelper } from "../../../src/console/assets/chat/helpers.js";
import { stepLine } from "../../../src/console/assets/chat/workFacts.js";

test.each([["pending", false, "Asks a helper"], ["in_progress", false, "Asks a helper"], ["pending", true, "Wants to ask a helper"]] as const)(
  "the delegate step says what happens in %s with approval %s", (status, approval, words) => {
    expect(stepLine({ status, text: "delegate" }, { approvals: approval ? [{}] : [] })).toBe(words);
  });

test.each([
  "Use a helper", "Can you ask two helpers?", "Start a sub-agent", "Please use your helpers.",
  "Work with several new helpers", "Send out three helpers", "Check this, then ask a helper.", "Review this with two subagents."
])("the answer explains why nobody helped with %s", you => {
  expect(String(noHelper({ readOnly: false, task: { tools: "workspace" } }, { you, say: "Done", steps: [] }))).toContain("Look at the switch");
});
test.each([
  "Use a helper function", "Ask a helper class", "Helpers of the summer party", "Use a subagent module",
  "Use a helper method", "Start a helper script", "Work with a helper library", "Use a helper component"
])("the answer leaves out the helper notice for %s", you => {
  expect(noHelper({ readOnly: false, task: {} }, { you, say: "Done", steps: [] })).toBeFalsy();
});
