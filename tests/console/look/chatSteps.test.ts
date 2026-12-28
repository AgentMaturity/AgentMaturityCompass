import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { NativeTaskEvent } from "../../../src/studio/nativeTaskTypes.js";
import type { Chat } from "./chatStandIn.js";
import { clinic, withChat, type Chatting } from "./clinic.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** How much of the work stands above an answer, and what the AI was thinking (Settings, "look.steps"). */
pageIsThere("chat");
const REFUSED = "[amc] authorization denied: not in the list", THOUGHT = "The person wants the total. <b>First</b> the rows,\nthen the sum.";
const STEPS: [string, string, string?][] = [["fs.read notes.md", "completed", "12 lines"], ["bash npm test", "completed", "ok"],
  ["web_fetch", "failed", REFUSED], ["fs.write a.md", "completed", "SIMULATE fs.write"], ["grep", "completed"], ["ls", "completed"], ["ask_user", "completed"]];

/** The answer to one question, with work before it. */
function worked(chat: Chat, steps = STEPS): Chat {
  const [question, answer] = chat.events as [NativeTaskEvent, NativeTaskEvent];
  const work = steps.flatMap(([text, status, output], at): Partial<NativeTaskEvent>[] => [{ kind: "tool", text, toolCallId: `c${at}`, status: "pending" }, { kind: "tool-update", text: output ?? "", toolCallId: `c${at}`, status, ...(output === REFUSED && { refused: { by: "rule" as const } }) }]);
  chat.events = [question, ...work, answer].map((event, at) => ({ evidence: "committed", ...event, cursor: at + 1 }) as NativeTaskEvent);
  chat.view = { ...chat.view, nextCursor: chat.events.length };
  Object.assign(chat.ends[0]!, { thinking: THOUGHT, hash: "e".repeat(64) });
  return chat;
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the work above an answer", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const chat = (amount: string | null, run: (look: Chatting) => Promise<void>, { pro = false, width = 1440, colorScheme = "dark" as "dark" | "light" } = {}) => {
    const chats = clinic({ settings: new SettingsStandIn({ values: { ...(amount && { "look.steps": amount }), ...(pro && { "look.depth": "pro" }) } }) });
    worked(chats.add(["Add it up", "The total is 12."], { title: "Adding up", at: Date.now() }));
    return withChat(browser, run, { chats, options: { viewport: { width, height: 844 }, colorScheme } });
  };
  const seen = (page: Page) => page.locator(".c-say summary bdi").evaluateAll(all => all.filter(one => one.checkVisibility()).map(one => one.textContent));
  const thinking = (page: Page) => page.getByText("What it was thinking", { exact: true });

  test("by default the steps and thinking start folded", () => chat(null, async ({ page }) => {
    await page.locator(".c-took").waitFor();
    await page.getByText(/^7 steps · /).waitFor();
    expect(await seen(page)).toEqual([]);
    await thinking(page).waitFor();
    expect(await page.locator("details[data-thought]").evaluate(line => line.hasAttribute("open"))).toBe(false);
  }));

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`only the answer still shows what did not go well, and the rest after a press: ${width} ${colorScheme}`, () => chat("answer", async ({ page }) => {
    const left = ["Open a web page · not allowed", "Preview only · fs.write a.md", "Asked a question"];
    await expect.poll(() => seen(page)).toEqual(left);
    expect(await thinking(page).count()).toBe(0);
    await picture(page, `steps-answer-${width}-${colorScheme}`);
    const line = page.locator(".c-unseen > summary");
    expect(await line.innerText()).toBe("4 steps are not shown. Show them");
    await line.focus();
    await page.keyboard.press("Enter");
    expect(await seen(page)).toEqual([...left, "Read notes.md", "Ran npm test. It ended without an error.", "Searched files", "Listed files"]);
    expect(await line.innerText()).toBe("4 steps are not shown.");
    await picture(page, `steps-shown-${width}-${colorScheme}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }, { width, colorScheme }));

  test("every step stands open, and the thinking comes when somebody asks for it", () => chat("every", async ({ page, chats, trouble }) => {
    await expect.poll(() => seen(page).then(all => all.length)).toBe(7);
    const asked: string[] = [];
    page.on("request", request => { if (request.url().includes("answer=")) asked.push(new URL(request.url()).search); });
    await thinking(page).click();
    const words = page.getByRole("region", { name: "What it was thinking" });
    await words.waitFor();
    expect(await words.innerText()).toBe(THOUGHT);
    expect(asked).toEqual([`?agentId=default&answer=${"e".repeat(64)}`]);
    await picture(page, "steps-every-1440-dark");
    // A new drawing leaves it open and does not ask again.
    chats.say = () => ({ text: "Thirteen.", piece: 3, waitAt: 3 });
    await page.locator("#c-in").fill("And one more?");
    await page.keyboard.press("Enter");
    await page.locator("#c-live").getByText("Thi").waitFor();
    expect(await words.isVisible()).toBe(true);
    expect(await thinking(page).count()).toBe(1); // none beside the answer that is being written
    const writing = () => [...chats.chats.values()].find(({ goOn }) => goOn);
    await expect.poll(() => typeof writing()?.goOn).toBe("function");
    writing()!.goOn!();
    await page.locator(".is-busy").waitFor({ state: "detached" });
    expect(await words.isVisible()).toBe(true);
    expect(asked).toHaveLength(1);
    expect(trouble).toEqual([]);
  }));

  test("with Pro the thinking is there too, and a failure can be tried again", () => chat(null, async ({ page, chats }) => {
    chats.instead = action => (action === "timeline" ? { status: 409, body: { ok: false, error: "in the words of the server", code: "X" } } : undefined);
    await thinking(page).click();
    await page.locator("#main").getByText("AMC could not read it. Close this line and open it again.").waitFor();
    chats.instead = () => undefined;
    await thinking(page).click();
    await thinking(page).click();
    await page.getByRole("region", { name: "What it was thinking" }).waitFor();
  }, { pro: true }));

  test("while an answer is written, only the answer says how many steps were taken", () => {
    const chats = clinic({ settings: new SettingsStandIn({ values: { "look.steps": "answer" } }) });
    const busy = chats.add(["Read them"], { state: "running", title: "Reading", at: Date.now() });
    busy.events.push({ cursor: 2, kind: "tool", text: "fs.read a.md", toolCallId: "a", status: "in_progress", evidence: "committed" } as NativeTaskEvent);
    busy.view = { ...busy.view, nextCursor: 2 };
    return withChat(browser, async ({ page }) => {
      await page.getByText("1 step is not shown.").waitFor();
      expect(await seen(page)).toEqual([]);
    }, { chats });
  });
});
