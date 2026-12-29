import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { CLAUDE, GPT, QWEN, SHORT, clinic, firstDay, withChat, type Chatting } from "./clinic.js";
import { keyStore } from "./keyStandIn.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

const GPT4 = { ...GPT, model: "gpt-4o", name: "GPT-4o" };
const HAIKU = { provider: "anthropic", model: "claude-haiku-5-5", name: "Claude Haiku 5.5", leaves: null, pictures: true };
const DEEPSEEK = { provider: "deepseek", model: "deepseek-v4", name: "DeepSeek V4", leaves: null, pictures: false };
const EFFORT = "How hard the AI thinks";
const HELPERS = "May use helpers";
const FOLDER = { tools: "workspace", toolsDigest: "f".repeat(64) } as const;

const button = (page: Page) => page.getByRole("button", { name: "How the AI works in this chat" });
const box = (page: Page) => page.getByRole("dialog");
const levels = (page: Page) => box(page).getByRole("combobox", { name: EFFORT });
const choices = (page: Page) => levels(page).locator("option").allInnerTexts();
const levelOnBar = (page: Page) => page.locator('[data-act="tune"] span:not(.sr)').allTextContents();
const chooseLevel = async (page: Page, value: string, label: string) => {
  await levels(page).selectOption({ value });
  await expect.poll(() => page.locator("#live").textContent()).toBe(`${EFFORT}: ${label}.`);
  expect(await levels(page).inputValue()).toBe(value);
};
const last = (page: Page) => page.locator(".c-turn.is-last");
const marked = (page: Page) => page.locator("[data-act=tune].on").count();
const openBox = async (page: Page) => { await button(page).click(); await box(page).getByRole("heading").first().waitFor(); };
const shut = async (page: Page) => { await page.keyboard.press("Escape"); await box(page).waitFor({ state: "hidden" }); };
const ask = async (page: Page, words: string) => { await page.locator("#c-in").fill(words); await page.locator("#c-in").press("Enter"); };
const answered = (page: Page, words = SHORT) => expect.poll(() => last(page).locator(".c-text").innerText()).toBe(words);
const pick = async (page: Page, menu: RegExp, line: RegExp) => { await page.getByRole("button", { name: menu }).click(); await box(page).getByRole("button", { name: line }).click(); };
const took = (chats: Chatting["chats"]) => chats.sent.map(({ path, body }) => [path.split("/").at(-1)!.replace(/^[0-9a-f]{64}$/, "chat"), body.settings]);
const newest = (chats: Chatting["chats"]) => [...chats.chats.values()].at(-1)!.view;

pageIsThere("chat");

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the settings of one chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const saying = () => clinic({ say: () => ({ text: SHORT }) });

  /* ---- a new chat ---- */

  test("the box shows what the chosen AI takes, and says why something is missing", () => withChat(browser, async ({ page, trouble }) => {
    await openBox(page);
    expect(await box(page).getByRole("heading").allInnerTexts()).toEqual(["How Claude works here", EFFORT, "How it answers", "Use what AMC knows about me", "Tool programs"]);
    expect(await choices(page)).toEqual(["The AI decides (Medium)", "A little", "Medium", "Hard", "Very hard", "As hard as it can"]);
    expect([await levels(page).inputValue(), await box(page).getByText("A change counts for this chat.").count()]).toEqual(["auto", 1]);
    await box(page).locator("#set-chat-effort-row").getByText("This AI does not have every level.").waitFor();
    expect(await box(page).getByRole("link", { name: "All settings" }).getAttribute("href")).toBe("./settings#chat");
    expect(await box(page).getByRole("button", { name: "Use for all new chats" }).count()).toBe(0); // nothing is chosen yet
    await shut(page);
    await expect.poll(() => button(page).evaluate(control => control === document.activeElement)).toBe(true);

    await pick(page, /^Which AI answers/, /^qwen3:4b/);
    await openBox(page);
    expect(await choices(page)).toEqual(["The AI decides", "No thinking", "A little", "Medium", "Hard", "As hard as it can"]);
    await box(page).locator("#set-chat-effort-row").getByText("AMC does not know which levels this model has. Choose one for this chat to try it.").waitFor();
    await shut(page);

    await pick(page, /^Which AI answers/, /^GPT-5.5/);
    await openBox(page);
    expect(await choices(page)).toEqual(["The AI decides (Medium)", "No thinking", "A little", "Medium", "Hard", "Very hard", "As hard as it can"]);
    expect(await levels(page).inputValue()).toBe("auto");
    await box(page).locator("#set-chat-effort-row").getByText("AMC does not know which levels this model has. Choose one for this chat to try it.").waitFor();
    expect(trouble).toEqual([]);
  }, { at: "?chat=new" }));

  test("without an AI there is nothing to set yet", () => firstDay(browser, {}, async ({ page }) => {
    await button(page).click();
    await page.locator("#toast").getByText("Choose an AI first.").waitFor();
    expect(await box(page).count()).toBe(0);
  }));

  test("the choice goes out with the first question, once, and the chat keeps it", () => {
    const chats = saying();
    return withChat(browser, async ({ page, trouble }) => {
      await openBox(page);
      expect(await marked(page)).toBe(0);
      await chooseLevel(page, "high", "Hard");
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("set-chat-effort");
      await expect.poll(() => levelOnBar(page)).toEqual(["Hard"]);
      await picture(page, "tune-1440-dark");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await answered(page);
      expect(took(chats)).toEqual([["native-tasks", { "chat.effort": "high" }]]);
      expect(await marked(page)).toBe(0);
      expect(newest(chats).settings).toEqual({ "chat.effort": "high" });
      await expect.poll(() => levelOnBar(page)).toEqual(["Hard"]);
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
      await shut(page);
      await ask(page, "And next month?");
      await expect.poll(() => took(chats).length).toBe(2);
      expect(took(chats)[1]).toEqual(["turn", undefined]);
      expect(trouble).toEqual([]);
    }, { chats, knows: [QWEN, GPT], at: "?chat=new" });
  });

  test("the box holds the steps for one answer, also those of a chat that began with fewer", () => {
    const chats = saying(), steps = (page: Page) => box(page).getByRole("spinbutton", { name: "Steps for one answer" });
    chats.settings.values = { "look.depth": "pro" };
    return withChat(browser, async ({ page, trouble }) => {
      await openBox(page);
      expect(await steps(page).inputValue()).toBe("128");
      await steps(page).fill("192");
      await steps(page).press("Enter");
      await expect.poll(() => page.locator("#live").textContent()).toBe("Steps for one answer: 192.");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await answered(page);
      expect(took(chats)).toEqual([["native-tasks", { "chat.steps": 192 }]]);
      Object.assign(newest(chats), { settings: {}, maxSteps: 8 }); // a chat from before: its record names the number, and nobody chose one
      await page.reload();
      await answered(page);
      await openBox(page);
      expect(await steps(page).inputValue()).toBe("8");
      expect(trouble).toEqual([]);
    }, { chats, at: "?chat=new" });
  });

  test("nothing goes out when the person chose nothing", () => {
    const chats = saying();
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await answered(page);
      expect(chats.sent).toHaveLength(1);
      expect("settings" in chats.sent[0]!.body).toBe(false);
    }, { chats, at: "?chat=new" });
  });

  for (const [what, line, patch, body] of [["the web", /^The web/, { web: { anthropic: { available: true, message: "" } } }, { tools: "web" }], ["a folder", /^A folder/, { folder: true }, FOLDER]] as const) {
    test(`a chat with ${what} takes the choice too`, () => {
      const chats = clinic({ say: () => ({ text: SHORT }), ...patch });
      return withChat(browser, async ({ page }) => {
        await pick(page, /^What it may use/, line);
        await openBox(page);
        await chooseLevel(page, "high", "Hard");
        expect(await page.evaluate(() => document.activeElement?.id)).toBe("set-chat-effort");
        await shut(page);
        await ask(page, "When do we close?");
        await answered(page);
        expect(chats.sent[0]!.body).toMatchObject({ ...body, settings: { "chat.effort": "high" } });
      }, { chats, at: "?chat=new" });
    });
  }

  test("the down arrow reaches a helper above the matching files", () => {
    const chats = clinic({ folder: true });
    chats.files = ["review.txt"];
    return withChat(browser, async ({ page }) => {
      await page.route("**/api/v1/helper-kinds", route => route.fulfill({ json: { ok: true, data: {
        used: true, kinds: [{ on: true, name: "reviewer", description: "Read the notes." }]
      } } }));
      await pick(page, /^What it may use/, /^A folder/);
      await openBox(page);
      await box(page).getByRole("switch", { name: HELPERS }).click();
      await shut(page);
      const input = page.locator("#c-in");
      await input.fill("Ask ");
      await input.pressSequentially("@");
      const search = page.getByRole("searchbox", { name: "Find a file or a helper" });
      await search.fill("review");
      await search.press("ArrowDown");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("data-act"))).toBe("at-helper");
      await page.keyboard.press("Enter");
      expect(await input.inputValue()).toBe("Ask Use the helper reviewer for this: ");
    }, { chats, at: "?chat=new", options: { viewport: { width: 1440, height: 900 } } });
  });

  test("helpers appear only with a folder and the choice goes out with the question", () => {
    const chats = clinic({ folder: true, say: () => ({ text: SHORT }) }), helpers = (page: Page) => box(page).getByRole("switch", { name: HELPERS });
    const why = "Helpers read the files of a folder. Start a chat with a folder first.";
    return withChat(browser, async ({ page, trouble }) => {
      await openBox(page);
      expect(await helpers(page).count()).toBe(0);
      await shut(page);
      await pick(page, /^What it may use/, /^A folder/);
      await openBox(page);
      await box(page).getByText("Each one asks the AI by itself, and that costs extra.").waitFor();
      expect(await box(page).getByText(why).count()).toBe(0);
      expect([await helpers(page).getAttribute("aria-checked"), await helpers(page).isEnabled()]).toEqual(["false", true]);
      await helpers(page).focus();
      await page.keyboard.press("Space");
      await expect.poll(() => page.locator("#live").textContent()).toBe(`${HELPERS}: On.`);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe("set-chat-helpers");
      await picture(page, "helpers-1440-dark");
      for (const measure of [cutOff, outOfReach, tooSmall, faint]) expect(await measure(page)).toEqual([]);
      await shut(page);
      await page.getByRole("button", { name: /^What it may use/ }).click();
      await box(page).getByText("Send out helpers that read").waitFor();
      await shut(page);
      await ask(page, "What do these files say?");
      await answered(page);
      expect(chats.sent[0]!.body).toMatchObject({ ...FOLDER, settings: { "chat.helpers": true } });
      expect(trouble).toEqual([]);
    }, { chats, at: "?chat=new" });
  });

  test("helpers: a folder without them says why, and a choice that lost its folder goes with the reason", () => {
    const chats = clinic({ folder: true, say: () => ({ text: SHORT }) }), helpers = (page: Page) => box(page).getByRole("switch", { name: HELPERS });
    return withChat(browser, async ({ page }) => {
      await pick(page, /^What it may use/, /^A folder/);
      await openBox(page);
      await helpers(page).click();
      expect(await marked(page)).toBe(1);
      await shut(page);
      await pick(page, /^What it may use/, /^Only this chat/);
      await page.locator("#toast").getByText("Helpers read the files of a folder. Start a chat with a folder first.").waitFor();
      expect(await marked(page)).toBe(0);
      chats.settings.noHelpers = "The reason of this folder.";
      await page.reload();
      await pick(page, /^What it may use/, /^A folder/);
      await openBox(page);
      expect(await helpers(page).isDisabled()).toBe(true);
      await box(page).getByText("The reason of this folder.").waitFor();
    }, { chats, at: "?chat=new" });
  });

  /* ---- a chat that runs already ---- */

  test("a running chat goes on in a new one with the same words, and that one has the choice", () => {
    const chats = saying(), old = newest(chats).taskId;
    return withChat(browser, async ({ page, trouble }) => {
      await openBox(page);
      await box(page).getByText("A change counts from your next message.").waitFor();
      await chooseLevel(page, "high", "Hard");
      await expect.poll(() => levelOnBar(page)).toEqual(["Hard"]);
      await shut(page);
      expect(chats.sent).toEqual([]);
      await ask(page, "Is the pharmacy open?");
      await answered(page);
      const [copy, turn] = chats.sent.slice(-2);
      expect([copy!.path, copy!.body]).toMatchObject([`/api/v1/native-tasks/${old}/fork`, { settings: { "chat.effort": "high" }, words: true, replaces: true, provider: "anthropic", model: CLAUDE.model }]);
      expect([turn!.path, turn!.body.prompt]).toEqual([`/api/v1/native-tasks/${newest(chats).taskId}/turn`, "Is the pharmacy open?"]);
      expect(await page.locator(".c-you").allInnerTexts()).toHaveLength(3); // the words of before stand there too
      expect([await page.locator(".c-open").count(), await marked(page)]).toEqual([5, 0]); // one chat in the list, not two
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
      await shut(page);
      await page.reload();
      await page.locator(".c-turn").first().waitFor();
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
      expect(trouble).toEqual([]);
    }, { chats });
  });

  test("another AI goes on with the choices that it has, and the box says so before", () => {
    const chats = saying(), { view } = chats.add(["What is missing?", "Gloves."], { ...HAIKU, name: undefined, settings: { "chat.effort": "high" } } as object);
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
      await shut(page);
      await pick(page, /^Which AI answers/, /^GPT-4o/);
      await openBox(page);
      expect(await box(page).getByRole("group", { name: EFFORT }).getByRole("button").allInnerTexts()).toEqual(["The AI decides"]);
      await box(page).getByText("AMC cannot set this for this AI yet. The AI decides by itself.").waitFor();
      await shut(page);
      await ask(page, "And masks?");
      await answered(page);
      expect([newest(chats).provider, newest(chats).model, newest(chats).settings]).toEqual(["openai", GPT4.model, undefined]);
    }, { chats, knows: [HAIKU, GPT4], at: `?chat=${view.taskId}` });
  });

  test("a folder chat continues with the same files and a new thinking level", () => {
    const chats = clinic({ folder: true, say: () => ({ text: SHORT }) });
    const { view } = chats.add(["What is in it?", "Two files."], { provider: "ollama", model: QWEN.model, settings: { "chat.effort": "low" }, ...FOLDER });
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await box(page).getByText("A change counts from your next message.").waitFor();
      expect([await levels(page).inputValue(), await levels(page).isEnabled()]).toEqual(["low", true]);
      await chooseLevel(page, "high", "Hard");
      await shut(page);
      expect(chats.sent).toEqual([]);
      await ask(page, "Read the first one.");
      await answered(page);
      const [copy, turn] = chats.sent.slice(-2);
      expect(copy).toMatchObject({ path: `/api/v1/native-tasks/${view.taskId}/fork`, body: { words: true, replaces: true, settings: { "chat.effort": "high" } } });
      expect(newest(chats)).toMatchObject({ ...FOLDER, settings: { "chat.effort": "high" } });
      expect(turn).toMatchObject({ path: `/api/v1/native-tasks/${newest(chats).taskId}/turn`, body: { prompt: "Read the first one." } });
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
    }, { chats, at: `?chat=${view.taskId}` });
  });

  test("a chat with another agent keeps its settings, says so, and leads to a new chat", () => {
    const chats = clinic({ agent: "reminder-writer-a4" });
    const { view } = chats.add(["What is in it?", "Two files."], { provider: "ollama", model: QWEN.model, settings: { "chat.effort": "low" } });
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await box(page).getByText("This chat keeps the settings it started with.").waitFor();
      expect([await levels(page).inputValue(), await levels(page).isDisabled()]).toEqual(["low", true]);
      await box(page).getByRole("button", { name: "Start a new chat" }).click();
      await page.getByRole("heading", { level: 1 }).waitFor();
      await openBox(page);
      expect(await levels(page).isDisabled()).toBe(false);
    }, { chats, at: `?chat=${view.taskId}&agent=${chats.agent}` });
  });

  test("while the AI writes nothing can be changed, and the box says when", () => {
    const chats = clinic({ say: () => ({ text: SHORT, waitAt: 24 }) });
    return withChat(browser, async ({ page }) => {
      await ask(page, "Is the pharmacy open?");
      await expect.poll(() => newest(chats).state).toBe("running");
      await expect.poll(() => [...chats.chats.values()].at(-1)?.goOn).toBeTypeOf("function");
      await openBox(page);
      await box(page).getByText("The AI is writing. You can change this after the answer.").waitFor();
      expect(await box(page).getByRole("combobox", { name: EFFORT }).isDisabled()).toBe(true);
      expect(await box(page).getByRole("button", { name: "Start a new chat" }).count()).toBe(0);
      await shut(page);
      [...chats.chats.values()].at(-1)!.goOn!();
      await answered(page);
      await openBox(page);
      expect(await levels(page).isEnabled()).toBe(true);
      await chooseLevel(page, "high", "Hard");
    }, { chats });
  });

  /* ---- the usual choice ---- */

  test("As usual takes a choice back, and the opposite of the usual choice can be chosen too", () => {
    const chats = saying();
    chats.settings.values = { "chat.effort": "low" };
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      const usual = box(page).getByRole("button", { name: `As usual: ${EFFORT}` });
      expect([await levels(page).inputValue(), await usual.count()]).toEqual(["low", 0]);
      await chooseLevel(page, "auto", "The AI decides (Medium)");
      await usual.click();
      await expect.poll(() => levels(page).inputValue()).toBe("low");
      await expect.poll(() => levelOnBar(page)).toEqual(["A little"]);
      expect([await usual.count(), await page.evaluate(() => document.activeElement?.id)]).toEqual([0, "set-chat-effort"]);
      await chooseLevel(page, "auto", "The AI decides (Medium)");
      await shut(page);
      await ask(page, "When do we close?");
      await answered(page);
      expect(took(chats)).toEqual([["native-tasks", { "chat.effort": "auto" }]]);
    }, { chats, at: "?chat=new" });
  });

  test("Use for all new chats keeps the choice in the account and says so", () => {
    const chats = saying();
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await chooseLevel(page, "high", "Hard");
      await box(page).getByRole("button", { name: "Use for all new chats" }).click();
      await page.locator("#toast").getByText("New chats start with these settings now.").waitFor();
      await box(page).waitFor({ state: "hidden" });
      expect([chats.settings.asked, chats.settings.values]).toEqual([[{ method: "PATCH", values: { "chat.effort": "high" } }], { "chat.effort": "high" }]);
      await ask(page, "When do we close?");
      await answered(page);
      expect(took(chats)).toEqual([["native-tasks", { "chat.effort": "high" }]]);
      await page.getByRole("button", { name: "New chat" }).first().click();
      await page.getByRole("heading", { level: 1 }).waitFor();
      await openBox(page);
      expect([await levels(page).inputValue(), await marked(page)]).toEqual(["high", 0]);
      await expect.poll(() => levelOnBar(page)).toEqual(["Hard"]);
    }, { chats, at: "?chat=new" });
  });

  test("a usual choice that the AI may not have steps aside, with the reason", () => {
    const chats = saying();
    chats.settings.values = { "chat.effort": "high" };
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      const why = 'Your usual choice "Hard" does not count here.';
      expect([await levels(page).inputValue(), await box(page).locator("#set-chat-effort-row .s-note").innerText()]).toEqual(["auto", `${why} AMC does not know which levels this model has. Choose one for this chat to try it.`]);
      await chooseLevel(page, "high", "Hard");
      await expect.poll(() => levelOnBar(page)).toEqual(["Hard"]);
      expect(await box(page).innerText()).not.toContain(why);
    }, { chats, knows: [QWEN], at: "?chat=new" });
  });

  test("a setting of the organisation stands in the box and cannot be changed there", () => {
    const chats = saying();
    chats.settings.fixed = { "chat.effort": "low" };
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      expect([await levels(page).inputValue(), await levels(page).isDisabled()]).toEqual(["low", true]);
      await box(page).getByText("Your organisation set this for this computer.").waitFor();
    }, { chats, knows: [HAIKU], at: "?chat=new" });
  });

  /* ---- no choice gets lost, and none goes to an AI that does not take it ---- */

  test("another AI without the level drops the choice, with a sentence", () => {
    const chats = saying();
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await chooseLevel(page, "high", "Hard");
      await shut(page);
      await pick(page, /^Which AI answers/, /^GPT-4o/);
      await page.locator("#toast").getByText(`GPT does not have “Hard” for “${EFFORT}”.`).waitFor();
      await expect.poll(() => levelOnBar(page)).toEqual([" Tune"]);
      expect(await marked(page)).toBe(0);
      await ask(page, "How many boxes do we need?");
      await answered(page);
      expect(chats.sent[0]!.body.model).toBe(GPT4.model);
      expect("settings" in chats.sent[0]!.body).toBe(false);
    }, { chats, knows: [QWEN, GPT4], at: "?chat=new" });
  });

  test("DeepSeek keeps the chosen thinking level when the folder goes", () => {
    const chats = clinic({ folder: true, keys: keyStore({ saved: ["deepseek"] }), say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      expect(await choices(page)).toEqual(["The AI decides", "No thinking", "A little", "Hard", "As hard as it can"]);
      expect(await levels(page).isEnabled()).toBe(true);
      await shut(page);
      await pick(page, /^What it may use/, /^A folder/);
      await openBox(page);
      await chooseLevel(page, "high", "Hard");
      await shut(page);
      await pick(page, /^What it may use/, /^Only this chat/);
      await openBox(page);
      expect(await levels(page).inputValue()).toBe("high");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await answered(page);
      expect(chats.sent[0]!.body).toMatchObject({ tools: "none", provider: "deepseek", settings: { "chat.effort": "high" } });
      expect(chats.sent[0]!.body).not.toHaveProperty("toolsDigest");
    }, { chats, knows: [DEEPSEEK], at: "?chat=new" });
  });

  for (const [what, patch, at, tools, status] of [["", {}, "?chat=new", "none", 503], [" in a folder", { folder: true }, "?chat=new&folder=1", "workspace", 409]] as const) {
    test(`a first question${what} that did not arrive keeps the choice, and the person can still change it`, () => {
      const chats = clinic({ say: () => ({ text: SHORT }), ...patch });
      let gone = true;
      chats.instead = (name) => (name === "start" && gone ? { status, body: { ok: false, code: "NATIVE_NOT_READY", error: "NATIVE_NOT_READY: AMC starts." } } : undefined);
      return withChat(browser, async ({ page }) => {
        await openBox(page);
        await levels(page).selectOption("Hard");
        await shut(page);
        await ask(page, "How many boxes do we need?");
        await page.locator(".c-fail").waitFor();
        await openBox(page);
        expect([await levels(page).inputValue(), await levels(page).isDisabled()]).toEqual(["high", false]);
        await levels(page).selectOption("Medium");
        await shut(page);
        gone = false;
        await page.locator(".c-fail").getByRole("button", { name: "Try again" }).click();
        await answered(page);
        const tries = chats.sent.filter(({ path }) => path.endsWith("/native-tasks")).map(({ body }) => body);
        expect(tries.map(({ settings, tools: used }) => [settings, used])).toEqual([[{ "chat.effort": "high" }, tools], [{ "chat.effort": "medium" }, tools]]);
        expect(tries[0]!.clientRequestId).not.toBe(tries[1]!.clientRequestId); // one number always stands for the same facts
      }, { chats, knows: [QWEN, GPT], at });
    });
  }

  test("while nobody knows whether a folder chat began, its settings stay, and the second try is the first one again", () => {
    const chats = clinic({ folder: true, say: () => ({ text: SHORT }) });
    let gone = true;
    chats.instead = (name) => (name === "start" && gone ? { status: 503, body: { ok: false, code: "NATIVE_NOT_READY", error: "NATIVE_NOT_READY: AMC starts." } } : undefined);
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await levels(page).selectOption("Hard");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await page.getByRole("button", { name: "Refresh status" }).waitFor();
      await openBox(page);
      await box(page).getByText("This chat keeps the settings it started with.").waitFor();
      expect([await levels(page).inputValue(), await levels(page).isDisabled()]).toEqual(["high", true]);
      await shut(page);
      gone = false;
      await page.getByRole("button", { name: "Refresh status" }).click();
      await page.getByRole("button", { name: "Retry original submission" }).click();
      await answered(page);
      const tries = chats.sent.filter(({ path }) => path.endsWith("/native-tasks")).map(({ body }) => body);
      expect(tries).toHaveLength(2);
      expect(tries[1]).toEqual(tries[0]);
      expect(tries[0]).toMatchObject({ tools: "workspace", settings: { "chat.effort": "high" } });
    }, { chats, knows: [QWEN, GPT], at: "?chat=new&folder=1" });
  });

  test("a first question that did not arrive goes to another AI without the level that this one lacks", () => {
    const chats = saying();
    chats.instead = (name, body) => (name === "start" && body.provider === "ollama" ? { status: 503, body: { ok: false, code: "NATIVE_NOT_READY", error: "NATIVE_NOT_READY: AMC starts." } } : undefined);
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await chooseLevel(page, "high", "Hard");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await page.locator(".c-fail").waitFor();
      await pick(page, /^Which AI answers/, /^GPT-4o/);
      await box(page).getByRole("button", { name: "Ask GPT" }).click();
      await page.locator("#toast").getByText(`GPT does not have “Hard” for “${EFFORT}”.`).waitFor();
      await answered(page);
      expect(chats.sent.at(-1)!.body.model).toBe(GPT4.model);
      expect("settings" in chats.sent.at(-1)!.body).toBe(false);
    }, { chats, knows: [QWEN, GPT4], at: "?chat=new" });
  });

  test("a first answer that failed: the AI that takes over gets the choice when it has it", () => {
    const chats = clinic({ say: (_, view) => (view.provider === "ollama" ? { text: "", end: "error", code: "QUOTA" } : { text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await openBox(page);
      await levels(page).selectOption("Hard");
      await shut(page);
      await ask(page, "How many boxes do we need?");
      await page.locator(".c-fail").waitFor();
      await pick(page, /^Which AI answers/, /^Claude Haiku/);
      await box(page).getByRole("button", { name: "Ask Claude" }).click();
      await answered(page);
      const starts = chats.sent.filter(({ path }) => path.endsWith("/native-tasks")).map(({ body: { provider, settings } }) => [provider, settings]);
      expect(starts).toEqual([["ollama", { "chat.effort": "high" }], ["anthropic", { "chat.effort": "high" }]]);
    }, { chats, knows: [QWEN, HAIKU], at: "?chat=new" });
  });

  /** More, then "Ask another AI", then the AI with this name. */
  const askToo = async (page: Page, name: string) => {
    await last(page).getByRole("button", { name: /^More for answer/ }).click();
    await box(page).getByRole("button", { name: /^Ask another AI/ }).click();
    await box(page).getByRole("button", { name }).click();
  };
  for (const [when, talk] of [["a first question", ["What is missing?", "Gloves."]], ["a later question", ["What is missing?", "Gloves.", "What else?", "Masks."]]] as const) {
    test(`two answers side by side: the second AI works with the same choice, for ${when}`, () => {
      const chats = saying(), { view } = chats.add([...talk], { provider: "openrouter", model: "meta/made-up-model", settings: { "chat.effort": "off" } });
      return withChat(browser, async ({ page }) => {
        await askToo(page, HAIKU.name);
        await last(page).getByRole("button", { name: "Take Claude's answer" }).waitFor();
        expect([newest(chats).provider, newest(chats).settings]).toEqual(["anthropic", { "chat.effort": "off" }]);
      }, { chats, knows: [HAIKU, GPT], at: `?chat=${view.taskId}` });
    });
  }

  test("without an account the usual choice of the browser goes out where AMC knows the level, and nowhere else", async () => {
    for (const [ai, provider, expected] of [[HAIKU, "anthropic", "high"], [QWEN, "ollama", "auto"], [GPT, "openai-responses", "high"]] as const) {
      await firstDay(browser, { saved: ["anthropic", "openai"], running: ["ollama"] }, async ({ page, chats, trouble }) => {
        await page.evaluate((known) => { localStorage.setItem("amc-settings", '{"chat.effort":"high"}'); localStorage.setItem("amc-chat-ais", known); }, JSON.stringify([ai]));
        await page.reload();
        await page.locator("#c-in").waitFor();
        await openBox(page);
        expect([await levels(page).inputValue(), await marked(page)]).toEqual([expected, 0]);
        await shut(page);
        await ask(page, "How many boxes do we need?");
        await answered(page);
        const sent = chats.sent.at(-1)!.body;
        expect([sent.provider, sent.model, sent.settings]).toEqual([provider, ai.model, expected === "auto" ? undefined : { "chat.effort": expected }]);
        expect(trouble).toEqual([]);
      }, { role: "FIRST" });
    }
  });

  test("without an account Use for all new chats stays in this browser", () => firstDay(browser, { running: ["ollama"] }, async ({ page, chats }) => {
    await page.evaluate((known) => { localStorage.setItem("amc-chat-ais", known); }, JSON.stringify([QWEN]));
    await page.reload();
    await page.locator("#c-in").waitFor();
    await openBox(page);
    await levels(page).selectOption("A little");
    await box(page).getByRole("button", { name: "Use for all new chats" }).click();
    await page.locator("#toast").getByText("New chats start with these settings now.").waitFor();
    expect([await page.evaluate(() => localStorage.getItem("amc-settings")), chats.settings.asked]).toEqual(['{"chat.effort":"low"}', []]);
  }, { role: "FIRST" }));

  /* ---- everybody can use it ---- */

  for (const depth of ["simple", "pro"]) test(`the settings scroll inside the window and every control is reachable, ${depth}`, () => {
    const chats = saying();
    chats.settings.values = { "chat.effort": "high", "look.depth": depth }; // the most words: why the usual choice does not count
    return withChat(browser, async ({ page }) => {
      for (const [width, height] of [[1024, 700], [1280, 720], [1366, 768], [1440, 900], [1920, 1080]] as const) {
        await page.setViewportSize({ width, height });
        await openBox(page);
        expect(await box(page).getByRole("spinbutton", { name: "Steps for one answer" }).count()).toBe(depth === "pro" ? 1 : 0);
        const seen = await box(page).evaluate((element) => {
          const { top, bottom } = element.getBoundingClientRect(), inside = element.querySelector(".pop-in")!;
          const first = element.querySelector("h2")!, lastRow = element.querySelector(".c-tuned")!;
          inside.scrollTop = 0;
          const start = first.getBoundingClientRect();
          inside.scrollTop = inside.scrollHeight;
          const end = lastRow.getBoundingClientRect();
          return { inTheWindow: top >= 0 && bottom <= innerHeight, scrolls: inside.scrollTop > 0 && getComputedStyle(inside).overflowY === "auto",
            firstLine: start.top >= top && start.bottom <= bottom, lastLine: end.top >= top && end.bottom <= bottom };
        });
        expect(seen, `${width} x ${height}`).toEqual({ inTheWindow: true, scrolls: true, firstLine: true, lastLine: true });
        expect(await outOfReach(page)).toEqual([]);
        await shut(page);
      }
    }, { chats, knows: [QWEN], at: "?chat=new" });
  });

  for (const [colorScheme, width] of [["dark", 1440], ["light", 390], ["light", 1024], ["dark", 390]] as const) {
    test(`everybody can read it and press it: ${colorScheme}, ${width}`, () => {
      const chats = saying(), { view } = chats.add(["What is in it?", "Two files."], { provider: "ollama", model: QWEN.model, setup: "Read notes", ...FOLDER });
      chats.folder = true;
      return withChat(browser, async ({ page, console }) => {
        const { AxeBuilder } = await import("@axe-core/playwright"), wrong: string[] = [];
        const look = async (state: string) => {
          await page.mouse.move(3, 3);
          await page.waitForTimeout(300);
          await picture(page, `tune-${state.replaceAll(" ", "-")}-${width}-${colorScheme}`);
          const { violations } = await new AxeBuilder({ page }).analyze();
          wrong.push(...[...violations.map(({ id, nodes }) => `axe ${id} ${nodes.map(({ target }) => target.join(" ")).join(", ")}`), ...(await tooSmall(page)).map((what) => `small ${what}`),
            ...(await cutOff(page)).map((what) => `cut off ${what}`), ...(await faint(page)).map((what) => `faint ${what}`), ...(await outOfReach(page)).map((what) => `out of reach ${what}`)].map((what) => `${state}: ${what}`));
        };
        await openBox(page);
        await chooseLevel(page, "off", "No thinking");
        await look("a choice");
        await shut(page);
        await expect.poll(() => levelOnBar(page)).toEqual(["No thinking"]);
        await look("the level");
        await pick(page, /^Which AI answers/, /^Claude Opus/);
        await page.locator("#toast").getByText(`Claude does not have “No thinking” for “${EFFORT}”.`).waitFor();
        await page.locator("#toast").waitFor({ state: "hidden" }); // it goes by itself, and would lie over the box
        await openBox(page);
        expect(await choices(page)).not.toContain("No thinking");
        await look("Claude levels");
        await shut(page);
        await page.goto(`${console}/chat?chat=${view.taskId}`);
        await page.locator(".c-turn").first().waitFor();
        await openBox(page);
        await box(page).getByText("This chat keeps the settings it started with.").waitFor();
        expect(await levels(page).isDisabled()).toBe(true);
        await look("a fixed chat");
        expect(wrong).toEqual([]);
      }, { chats, knows: [QWEN, CLAUDE], at: "?chat=new", options: { colorScheme, viewport: { width, height: { 390: 844, 1024: 700, 1440: 900 }[width] } } });
    });
  }
});

test("the page of the chat has the style of the rows", () => {
  expect(readFileSync("src/console/pages/chat.html", "utf8")).toContain("./assets/look/parts/rows.css");
});

test.each([true, false])("Use for all new chats keeps the sizes of other AIs with account %s", async account => {
  const { tuneActs } = await import("../../../src/console/assets/chat/tune.js");
  const api = await import("../../../src/console/assets/api.js");
  const choices = await import("../../../src/console/assets/choices.js");
  const size = "ai.memory-size", before = { small: "16000", other: "48000" };
  const server = vi.spyOn(api, "apiNativeRequest").mockResolvedValue({ settings: [{ id: size, value: before }] });
  const save = vi.spyOn(api, "keepChoices").mockResolvedValue(undefined);
  const user: () => { settings?: object } = () => account ? { settings: {} } : {};
  const reader: { getCurrentUser: () => ReturnType<typeof user> | null } = api;
  vi.spyOn(reader, "getCurrentUser").mockImplementation(user);
  vi.spyOn(choices, "chosenHere").mockReturnValue(account ? {} : { [size]: before });
  const state = { tune: { [size]: { small: "32000" } } };
  const page = { state, shut: vi.fn(), toast: vi.fn() };
  try {
    await tuneActs["tune-keep"]("", null, page);
    expect(server).toHaveBeenCalledTimes(account ? 1 : 0);
    if (account) expect(server).toHaveBeenCalledWith("/api/v1/settings");
    expect(save).toHaveBeenCalledExactlyOnceWith({ [size]: { small: "32000", other: "48000" } });
    expect(state.tune[size]).toEqual({ small: "32000" });
    expect(page.toast).toHaveBeenCalledWith("New chats start with these settings now.");
  } finally { vi.restoreAllMocks(); }
});
