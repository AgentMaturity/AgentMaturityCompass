import { clearAgentMarkersForTest } from "../../helpers/agentMarkers.js";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { helperWords } from "../../../src/acp/client/helpers.js";
import { publicTaskHttpFixture } from "../../helpers/publicTaskHttpFixture.js";
import { MODEL_SERVERS } from "./keyStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook, withWindow } from "./standIn.js";

pageIsThere("chat");

const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const write = async (page: Page, text: string): Promise<void> => {
  await page.locator("#c-in").fill(text);
  await page.locator("#c-in").press("Enter");
};
const answer = (page: Page, n: number) => page.getByText("Answer " + n, { exact: true }).waitFor();

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Codex inside Chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser?.close(); });

  for (const width of [1440, 1366, 1024, 1920, 720]) for (const colorScheme of ["dark", "light"] as const) {
    test("helper rows and one reviewed question at " + width + " in " + colorScheme, () =>
      withLook(browser, async ({ page, answers, console: at, trouble }) => {
        answers.chat.keys.running = Object.keys(MODEL_SERVERS);
        const program = answers.chat.programs;
        program.enabled = true;
        program.signedIn = false;
        await page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
        await page.goto(at + "/chat");
        await write(page, "First question");
        const sheet = page.getByRole("dialog");
        await sheet.getByText(helperWords.group).waitFor();
        expect(await sheet.innerText()).toContain("AIs that AMC asks");
        expect(await sheet.innerText()).toContain("Waits for Anthropic's answer.");
        expect(await sheet.getByRole("button", { name: /Claude Code/ }).count()).toBe(0);
        await sheet.getByRole("button", { name: /^Codex/ }).click();
        await sheet.getByText(helperWords.warning).waitFor();
        for (const word of [helperWords.history, helperWords.scope, helperWords.payer, program.file, "OpenAI", "/Applications/"]) {
          expect(await sheet.innerText()).toContain(word);
        }
        expect(await sheet.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(program.calls).toEqual([]);
        await picture(page, "codex-" + width + "-" + colorScheme);
        await press(page, "Not now");
        expect(await page.inputValue("#c-in")).toBe("First question");
        await press(page, "Send");
        await press(page, "Ask Codex");
        await press(page, "Sign in with Codex");
        expect(program.prompts).toEqual([]);
        expect(await page.inputValue("#c-in")).toBe("First question");
        await press(page, "Check again");
        await answer(page, 1);
        expect(program.calls).toEqual(["review", "status", "review", "login", "review", "status", "review", "start"]);
        expect(page.url()).toBe(at + "/chat?chat=" + program.chat.taskId);
        expect(await page.inputValue("#c-in")).toBe("");
        expect(await page.locator(".c-turn.is-last").innerText()).toContain(helperWords.answer);
        await press(page, "Shorter");
        await answer(page, 2);
        await write(page, "My second question");
        await answer(page, 3);
        expect(program.prompts).toEqual(["First question", "Make it shorter.", "My second question"]);
        expect(program.calls.slice(-2)).toEqual(["turn", "turn"]);
        expect(trouble).toEqual([]);
      }, { viewport: { width, height: width === 720 ? 450 : 768 }, colorScheme }));
  }

  test("an interrupted chat reopens from the shared list, then Stop ends the new answer", () =>
    withLook(browser, async ({ page, answers, console: at }) => {
      const program = answers.chat.programs;
      program.enabled = program.hold = true;
      program.interrupt();
      answers.chat.add(["Other question", "Other answer"]);
      await page.goto(at + "/chat?chat=new");
      await page.getByRole("button", { name: /Helper · Codex/ }).click();
      await page.getByText(/AMC lost contact/).waitFor();
      await press(page, "Go on with Codex");
      await page.getByRole("dialog").getByRole("button", { name: "Go on with Codex" }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      expect(program.prompts).toEqual([]);
      await write(page, "Continue here");
      await press(page, "Stop");
      await page.getByText(/AMC stopped this answer/).waitFor();
      expect(program.calls).toEqual(["review", "status", "review", "resume", "turn", "stop"]);
      expect(program.prompts).toEqual(["Continue here"]);
      await page.goto(at + "/chat?chat=new");
      await page.locator("#c-in").waitFor();
      expect(program.calls.at(-1)).toBe("stop"); // leaving the page ends no chat
    }));

  test("a changed executable refuses the reviewed question and leaves the draft", () =>
    withLook(browser, async ({ page, answers, console: at }) => {
      const program = answers.chat.programs;
      program.enabled = program.changed = true;
      await page.goto(at + "/chat?ai=codex");
      await page.locator("#c-in").waitFor();
      expect(await page.getByRole("dialog").count()).toBe(0);
      await write(page, "Still mine");
      await press(page, "Ask Codex");
      await page.getByText(/The program changed/).waitFor();
      expect(await page.inputValue("#c-in")).toBe("Still mine");
      expect(program.prompts).toEqual([]);
      expect(program.calls.filter(call => call === "start")).toHaveLength(1);
    }));

  test("a closed Codex chat leads to a new one, and the draft that waits there comes first", () =>
    withLook(browser, async ({ page, answers, console: at }) => {
      const program = answers.chat.programs, field = page.locator("#c-in");
      program.enabled = true;
      program.interrupt();
      await page.goto(at + "/chat?chat=new");
      await field.fill("First the flyer.");
      await page.getByRole("button", { name: /Helper · Codex/ }).click();
      await page.getByText(/AMC lost contact/).waitFor();
      await field.fill("And one for Friday.");
      program.chat.state = "closed";
      await page.reload();
      await page.getByText("This chat is closed.").waitFor();
      expect(await field.count()).toBe(0);
      for (let press = 0; press < 2; press += 1) { // the second press brings the words no second time
        await page.locator(".c-turn").getByRole("button", { name: "Start a new chat", exact: true }).click();
        await expect.poll(() => page.url()).toBe(at + "/chat?ai=codex");
        await expect.poll(() => field.inputValue()).toBe("First the flyer.\n\nAnd one for Friday.");
        await page.getByRole("button", { name: /Helper · Codex/ }).click();
        await page.getByText("This chat is closed.").waitFor();
      }
      expect(program.prompts).toEqual([]);
    }, { viewport: { width: 1440, height: 900 } }));

  test("Codex sign-out requires an explicit check, and AMC sign-out clears the page", () =>
    withLook(browser, async ({ page, answers, console: at }) => {
      const program = answers.chat.programs;
      program.enabled = true;
      await page.goto(at + "/chat?ai=codex");
      await write(page, "First");
      await press(page, "Ask Codex");
      await answer(page, 1);
      program.signedIn = false;
      await write(page, "After sign out");
      await press(page, "Sign in with Codex");
      expect(await page.inputValue("#c-in")).toBe("After sign out");
      expect(program.prompts).toEqual(["First"]);
      await press(page, "Check again");
      await answer(page, 2);
      program.signedOut = true;
      await write(page, "Pending draft");
      await page.locator("#c-in").waitFor({ state: "detached" });
      expect(program.prompts).toEqual(["First", "After sign out"]);
      expect(await page.locator("main").innerText()).not.toContain("After sign out");
    }));

  test("a sixth window can still load and read the open question", () =>
    withLook(browser, async ({ page, context, answers, console: at }) => {
      const program = answers.chat.programs;
      program.enabled = program.hold = true;
      answers.liveStops = true;
      await page.goto(at + "/chat?ai=codex");
      await write(page, "Six windows");
      await press(page, "Ask Codex");
      await page.locator("#c-live").waitFor({ state: "attached" });
      for (let index = 1; index < 6; index++) {
        const other = await context.newPage();
        await other.goto(page.url(), { timeout: 15000 });
        await other.locator(".c-you bdi").filter({ hasText: "Six windows" }).waitFor();
      }
      expect(context.pages()).toHaveLength(6);
      expect(program.prompts).toEqual(["Six windows"]);
    }));

  test("a real Studio answers discovery without launching a program", async () => {
    clearAgentMarkersForTest(); // a helper is for people: AMC started by a coding agent offers none
    const studio = await publicTaskHttpFixture();
    try {
      await withWindow(browser, studio.base, async ({ page, context }) => {
        const cookie = studio.identities.owner!.cookie, cut = cookie.indexOf("=");
        await context.addCookies([{ name: cookie.slice(0, cut), value: cookie.slice(cut + 1), url: studio.base }]);
        const discovery = page.waitForResponse(r => r.url().endsWith("/program-chats/helpers"));
        await page.goto(studio.base + "/console/chat?chat=new");
        expect((await discovery).status()).toBe(200);
        await page.locator('[data-act="who"]').click();
        await page.getByText(helperWords.group).waitFor();
        expect(await page.getByRole("dialog").innerText()).toContain("Claude Code");
      });
    } finally { await studio.close(); }
  });
});
