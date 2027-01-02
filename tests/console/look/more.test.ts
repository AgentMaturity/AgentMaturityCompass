import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { USUAL_STEPS } from "../../../src/agent/answerSteps.js";
import { canChange } from "../../../src/console/assets/chat/turns.js";
import { CLAUDE, GPT, HOURS, MEDICINE, QWEN, SHORT, clinic, withChat } from "./clinic.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** What a person can do with an answer and with a chat, beside asking the next question. */
const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const last = (page: Page) => page.locator(".c-turn.is-last");
const box = (page: Page) => page.getByRole("dialog");
const complete = (page: Page) => page.locator(".is-busy").waitFor({ state: "detached" });
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" }).click();
const more = async (page: Page, name: RegExp) => { await last(page).getByRole("button", { name: /^More for answer/ }).click(); await box(page).getByRole("button", { name }).click(); };
const lamp = { id: "line-7", kind: "work", text: "Runs a clinic in the north of the town." };
/** A picture of one pixel. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

pageIsThere("chat");

test("a person can change each question of a quiet chat, including one with pictures or a folder", () => {
  const turn = (n: number, more = {}) => ({ n, you: "Words", files: [], pictures: [], say: "Yes.", steps: [], ...more });
  const view = { task: { taskId: "a", title: "A chat", tools: "none" }, turns: [turn(1), turn(2, { pictures: [{}] }), turn(3)], busy: false, two: null, readOnly: false, stale: false, pending: null };
  expect([0, 1, 2].map((index) => canChange(view, index))).toEqual([true, true, true]);
  expect(canChange({ ...view, task: { ...view.task, tools: "workspace" } }, 1)).toBe(true);
  for (const patch of [{ readOnly: true }, { busy: true }, { stale: true }, { two: {} }, { pending: {} }, { task: null },
    ...["terminal", "trial", "queue", "helperId"].map((name) => ({ task: { ...view.task, [name]: "x" } }))])
    expect(canChange({ ...view, ...patch }, 0), JSON.stringify(patch)).toBe(false);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("with an answer and with a chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("Shorter asks in plain words, and a question to remember it is answered with yes", () => {
    const chats = clinic({ say: () => ({ text: SHORT }), about: { used: [], ask: { id: "ask-1", kind: "answers", text: "Short answers first.", chats: 3 } } });
    return withChat(browser, async ({ page }) => {
      await press(page, "Shorter");
      await complete(page);
      expect(await last(page).locator(".c-you").innerText()).toContain("Make it shorter.");
      await page.getByText("“Short answers first.”").waitFor();
      await picture(page, "asked-1440-dark");
      await press(page, "Yes, remember it");
      await page.locator(".c-every").waitFor({ state: "detached" });
      expect(chats.sent.filter(({ path }) => path.includes("about-you")).map(({ path, body }) => [path.split("about-you/")[1], body.signal ?? body.answer]))
        .toEqual([["signals", "answers.shorter"], ["asked/ask-1", "yes"]]);
    }, { chats });
  });

  test("what the AI knew about the person stands under the answer, and one press forgets a line", () => {
    const chats = clinic(), id = [...chats.chats.keys()].at(-1)!;
    chats.about = { used: [{ chat: id, turn: 2, lines: [lamp] }], ask: null };
    return withChat(browser, async ({ page }) => {
      await press(page, "Used: your work");
      expect(await box(page).innerText()).toContain(lamp.text);
      await picture(page, "used-1440-dark");
      await box(page).getByRole("button", { name: "Forget" }).click();
      await page.locator("#toast").getByText("Forgotten. This chat keeps the words it was given.").waitFor();
      expect(await page.locator(".c-used").count()).toBe(0);
      expect(chats.sent.map(({ path }) => path.split("/v1/")[1])).toEqual([`about-you/lines/${lamp.id}`]);
    }, { chats });
  });

  test("Copy takes the answer with its form, and as text", () => withChat(browser, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await last(page).getByRole("button", { name: "Copy answer 2" }).click();
    const read = (type: string) => page.evaluate(async (kind) => (await (await navigator.clipboard.read())[0]!.getType(kind)).text(), type);
    await expect.poll(() => read("text/plain")).toBe(MEDICINE);
    expect(await read("text/html")).toContain("<table");
  }));

  test("another language is a wish like the others, in words that a person reads in the chat", () => {
    const chats = clinic({ say: () => ({ text: "Medikamente gibt es am 24. Dezember bis 12:30 Uhr." }) });
    return withChat(browser, async ({ page }) => {
      await more(page, /^In another language/);
      await box(page).getByRole("button", { name: "German" }).click();
      await complete(page);
      expect(await last(page).locator(".c-you").innerText()).toContain("Say it in German.");
    }, { chats });
  });

  for (const colorScheme of ["dark", "light"] as const) test(`an answer opens as a page, to print and to save: ${colorScheme}`, () => withChat(browser, async ({ page }) => {
    await page.evaluate(() => { document.querySelector(".c-scroll")!.scrollTop = 0; });
    await page.getByRole("button", { name: "More for answer 1" }).click();
    expect(await box(page).getByRole("button").locator("strong").allInnerTexts()).toEqual([
      "Let an agent do this", "Read it aloud", "Open as a page", "Save as a Word file", "What was this AI told?", "Start a new chat from here"
    ]);
    await box(page).getByRole("button", { name: /^Open as a page/ }).click();
    expect(await box(page).getByRole("article").innerText()).toContain("Our holiday opening hours");
    await page.waitForTimeout(400);
    await picture(page, `page-1440-${colorScheme}`);
    const [file] = await Promise.all([page.waitForEvent("download"), box(page).getByRole("button", { name: "Save as a file" }).click()]);
    expect(file.suggestedFilename()).toBe("Holiday opening hours.md");
    await box(page).getByRole("button", { name: "Close" }).click();
    expect(await box(page).count()).toBe(0);
  }, { options: { colorScheme } }));

  test("a new chat from an answer has the words up to there, and the old one stays", () => {
    const chats = clinic();
    return withChat(browser, async ({ page }) => {
      await page.evaluate(() => { document.querySelector(".c-scroll")!.scrollTop = 0; });
      await page.getByRole("button", { name: "More for answer 1" }).click();
      await box(page).getByRole("button", { name: /^Start a new chat from here/ }).click();
      await page.getByText("A new chat from here. The old one stays as it is.").waitFor();
      expect(await page.locator(".c-turn").count()).toBe(1);
      expect(await page.locator(".c-open").count()).toBe(6);
      expect(chats.sent[0]!.body).toMatchObject({ words: true, upTo: 1 });
    }, { chats });
  });

  test("Change goes away while an answer is written, and nothing jumps then", () => withChat(browser, async ({ page }) => {
    const place = () => page.locator(".c-text").last().evaluate((answer) => (answer as HTMLElement).offsetTop);
    await page.getByRole("button", { name: /^Change question/ }).first().waitFor();
    const before = await place();
    await page.locator(".c-change").evaluateAll((all) => { for (const one of all) one.remove(); });
    expect(await place()).toBe(before);
  }, { chats: clinic() }));

  /* ---- after a break, and after a reload ---- */

  test("after three hours one press asks for a recap, once, and not before", () => {
    const hour = 3_600_000, talk = ["One", "First.", "Two", "Second.", "Three", "Third."];
    const chats = clinic({ say: () => ({ text: "You wanted three things." }) });
    const old = chats.add(talk, { at: Date.now() - 4 * hour, title: "This morning" }), young = chats.add(talk, { at: Date.now() - 2 * hour, title: "At noon" });
    const short = chats.add(talk.slice(0, 4), { at: Date.now() - 4 * hour, title: "Two only" });
    const button = (page: Page) => page.getByRole("button", { name: "Ask the AI for more" });
    return withChat(browser, async ({ page, console: base }) => {
      expect(await page.locator(".c-recap").innerText()).toContain("you asked “Three”");
      expect(chats.sent.filter(({ path }) => path.endsWith("/turn"))).toHaveLength(0);
      await picture(page, "recap-1440-dark");
      await field(page).fill("My own words");
      await button(page).click();
      await complete(page);
      expect(await last(page).locator(".c-you").innerText()).toContain("What happened here? In at most five short lines");
      expect(chats.sent.filter(({ path }) => path.endsWith("/turn"))).toHaveLength(1);
      expect(await button(page).count()).toBe(0);
      expect(await field(page).inputValue()).toBe("My own words");
      for (const { view } of [young, short]) {
        await page.goto(`${base}/chat?chat=${view.taskId}`);
        await last(page).waitFor();
        await page.waitForTimeout(300);
        expect(await button(page).count()).toBe(0);
      }
    }, { chats, at: `?chat=${old.view.taskId}` });
  });

  test("switching AI and reloading keep the steps. A new chat keeps the folder and resets the steps", () => {
    const settings = new SettingsStandIn({ values: { "look.depth": "pro" } });
    const chats = clinic({ folder: true, settings, say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await press(page, /^What it may use/);
      await box(page).getByRole("button", { name: /^A folder/ }).click();
      await press(page, /^How the AI works in this chat/);
      const steps = box(page).getByRole("spinbutton", { name: "Steps for one answer" });
      await steps.fill("5");
      await steps.press("Enter");
      await expect.poll(() => page.locator("#live").textContent()).toBe("Steps for one answer: 5.");
      await page.keyboard.press("Escape");
      await field(page).fill("Read the notes");
      await press(page, /^Which AI answers/);
      await box(page).getByRole("button", { name: /^GPT-5\.5/ }).click();
      await page.getByRole("button", { name: "Which AI answers: GPT-5.5" }).waitFor();
      await page.reload();
      await page.getByRole("button", { name: "What it may use: a folder" }).waitFor();
      expect(await page.locator(".c-pill.who").innerText()).toContain("GPT-5.5");
      await field(page).press("Enter");
      await expect.poll(() => chats.sent.find(({ path }) => path.endsWith("/native-tasks"))?.body).toMatchObject({ provider: "openai-responses", tools: "workspace", settings: { "chat.steps": 5 }, prompt: "Read the notes" });
      await complete(page);
      await press(page, "New chat");
      await page.waitForURL(url => url.searchParams.get("chat") === "new");
      await page.getByRole("button", { name: "What it may use: a folder", exact: true }).waitFor();
      await press(page, /^How the AI works in this chat/);
      expect(await steps.inputValue()).toBe(String(USUAL_STEPS));
    }, { chats, at: "?chat=new" });
  });

  /* ---- change a question ---- */

  const LONG = Array.from({ length: 300 }, (_, at) => `12:0${at % 10} line ${at} of a log`).join("\n");
  const four = () => {
    const chats = clinic();
    chats.add(["One", "First answer.", "Two", "Second answer.", "Three", "Third answer.", "Four", "Fourth answer."], { at: Date.now(), title: "Four questions", provider: "anthropic", model: CLAUDE.model });
    return chats;
  };

  test("a changed question goes on in a copy with the turns before it, and nothing is sent by itself", () => {
    const chats = four();
    return withChat(browser, async ({ page }) => {
      await picture(page, "change-1440-dark");
      await press(page, "Change question 3");
      await page.getByText("What stands before it goes into a new chat. This chat stays as it is.", { exact: true }).waitFor();
      expect(await page.locator(".c-turn").count()).toBe(4);
      await expect.poll(() => field(page).inputValue()).toBe("Three");
      expect(await field(page).evaluate((one) => one === document.activeElement)).toBe(true);
      expect(chats.sent).toEqual([]);
      expect(await page.locator(".c-open").count()).toBe(6);
      await field(page).fill("Three, but better");
      await page.keyboard.press("Enter");
      await expect.poll(() => chats.sent.map(({ path, body }) => [path.split("/").at(-1), body.words, body.upTo, body.replaces, body.prompt]))
        .toEqual([["fork", true, 2, undefined, undefined], ["turn", undefined, undefined, undefined, "Three, but better"]]);
      await complete(page);
      expect(await page.locator(".c-open").count()).toBe(7);
      expect(await page.locator(".c-you").allInnerTexts()).toEqual(["One", "Two", "Three, but better"].map(text => expect.stringContaining(text)));
    }, { chats });
  });

  test("the first question changes in a new chat with the same AI", () => {
    const chats = four();
    return withChat(browser, async ({ page }) => {
      await page.evaluate(() => { document.querySelector(".c-scroll")!.scrollTop = 0; });
      await press(page, "Change question 1");
      await page.getByText("It begins a new chat. This chat stays as it is.", { exact: true }).waitFor();
      await expect.poll(() => field(page).inputValue()).toBe("One");
      expect(await page.locator(".c-pill.who").innerText()).toContain("Claude Opus 5.6");
      expect(chats.sent).toEqual([]);
      await page.reload();
      await expect.poll(() => field(page).inputValue()).toBe("One");
      expect(chats.sent).toEqual([]);
      await field(page).fill("");
      await press(page, "Change question 1");
      await field(page).fill("One again");
      await field(page).press("Enter");
      await expect.poll(() => chats.sent.map(({ path }) => path.split("/").at(-1))).toEqual(["fork", "turn"]);
      expect(chats.sent[0]!.body).toMatchObject({ words: true, upTo: 0, provider: CLAUDE.provider, model: CLAUDE.model });
      expect(chats.sent[0]!.body.replaces).toBeUndefined();
      await complete(page);
      expect(await page.locator(".c-you").allInnerTexts()).toEqual([expect.stringContaining("One again")]);
    }, { chats, knows: [GPT, CLAUDE] });
  });

  test("a question that had a file comes back without it, and says so", () => {
    const chats = clinic();
    chats.add(["One", "First.", "Read this" + "\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n" + JSON.stringify([{ name: "hours.txt", text: "x" }]), "Read."], { at: Date.now(), title: "A file" });
    return withChat(browser, async ({ page }) => {
      await press(page, "Change question 2");
      await page.getByRole("group", { name: "You change an earlier question" }).getByText("Add the file again: AMC does not keep files for a second try.").waitFor();
      expect(chats.sent).toEqual([]);
      expect(await field(page).inputValue()).toBe("Read this");
    }, { chats });
  });

  test("questions wait while the AI writes and can be edited after folder work", async () => {
    const chats = clinic({ say: () => ({ text: "A slow answer.", waitAt: 3 }), folder: true }), hours = [...chats.chats.keys()].at(-1)!;
    const work = chats.add(["Compare the files", "Done.", "And now?", "Nothing."], { at: Date.now() - 1000, title: "Work", tools: "workspace", toolsDigest: "f".repeat(64) });
    work.events.splice(1, 0, { kind: "tool", cursor: 9, toolCallId: "r", text: "fs.read", status: "completed", evidence: "committed" } as never);
    work.events.forEach((event, at) => { (event as { cursor: number }).cursor = at + 1; });
    work.view = { ...work.view, nextCursor: work.events.length };
    const change = (page: Page) => page.getByRole("button", { name: /^Change question/ });
    await withChat(browser, async ({ page }) => {
      expect(await change(page).count()).toBe(2);
      await field(page).fill("Go");
      await page.keyboard.press("Enter");
      await page.locator(".is-busy").waitFor();
      expect(await change(page).count()).toBe(0);
    }, { chats, at: `?chat=${hours}` });
    await withChat(browser, async ({ page }) => {
      await page.getByText("Nothing.").waitFor();
      expect(await change(page).count()).toBe(2);
      await press(page, "Change question 2");
      await page.getByText("This chat stays as it is, and so do the files in the folder.").waitFor();
      expect(await field(page).inputValue()).toBe("And now?");
      await press(page, "Leave it as it was");
      expect(await field(page).inputValue()).toBe("");
      await last(page).getByRole("button", { name: /^More for answer/ }).click();
      expect(await box(page).getByRole("button", { name: /^Start a new chat from here/ }).innerText())
        .toContain("It gets the words up to here, with the text of attached files. Steps and pictures stay in this one");
      chats.instead = (action, body) => {
        if (action !== "fork") return;
        const copy = chats.add(["Compare the files", "Done.", "And now?", "Nothing."], { title: "Copy of Work" });
        Object.assign(copy.view, { stepsStayed: true, forkedFrom: work.view.taskId, clientRequestId: body.clientRequestId });
        return { status: 202, body: { ok: true, data: copy.view } };
      };
      await box(page).getByRole("button", { name: /^Start a new chat from here/ }).click();
      const transcript = page.locator("#nativeTaskTranscript");
      await transcript.getByRole("button", { name: "Open the old chat" }).waitFor();
      expect(await transcript.getByRole("button", { name: "Open the old chat" }).count()).toBe(1);
      expect(await transcript.innerText()).toContain("The steps stayed in the old chat.");
    }, { chats, at: `?chat=${work.view.taskId}` });
  });

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`a pasted log is folded, its answer stands in the window, and a new drawing leaves it open: ${width}`, () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await field(page).fill(LONG);
      await page.keyboard.press("Enter");
      await complete(page);
      await last(page).getByText("Show all of it").waitFor();
      const answer = (await last(page).locator(".c-text").boundingBox())!;
      expect(answer.y + answer.height).toBeLessThan(844);
      await picture(page, `folded-${width}-${colorScheme}`);
      await last(page).getByText("Show all of it").click();
      await last(page).getByText("line 299 of a log").waitFor();
      await press(page, "Shorter");
      await complete(page);
      expect(await page.locator("details.c-long").evaluate((one) => (one as HTMLDetailsElement).open)).toBe(true);
      await press(page, "Change question 3");
      await expect.poll(async () => (await field(page).inputValue()).length).toBe(LONG.length);
    }, { chats, options: { viewport: { width, height: 844 }, colorScheme } });
  });

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`each answer says how long it took and what it cost, and the menu what the chat cost: ${width} ${colorScheme}`, () => {
    const usage = { scope: "recorded-session", status: "recorded", issueCount: 0, requests: 2, syntheticRequests: 0, reportedRequests: 2, completeRequests: 2, unreportedRequests: 0, pendingRequests: 0,
      totals: Object.fromEntries([["inputTokens", 12_000], ["outputTokens", 2300], ["cacheReadTokens", 0], ["cacheWriteTokens", 0], ["reasoningTokens", 0]].map(([field, observedTokens]) => [field, { reportedRequests: 2, observedTokens }])) };
    const chats = clinic({ say: () => ({ text: "A made-up answer.", costUsd: 0.04 }) });
    chats.add(["How many letters?", "Twelve."], { provider: "anthropic", model: "claude-opus-5-6", usage: usage as never });
    return withChat(browser, async ({ page }) => {
      const meta = (at: number) => page.locator(".c-turn").nth(at).locator(".c-meta");
      await expect.poll(() => meta(0).innerText()).toMatch(/\d\d:\d\d\s*1 second\s*Recorded/);
      for (const text of ["And tomorrow?", "And on Sunday?"]) {
        await field(page).fill(text);
        await field(page).press("Enter");
        await complete(page);
      }
      await expect.poll(() => meta(2).innerText()).toMatch(/(?:under a second|\d seconds?)\s*about \$0\.04\s*Recorded/);
      expect(await meta(1).innerText()).toContain("about $0.04");
      expect(await meta(0).innerText()).not.toContain("$");
      await picture(page, `line-cost-${width}-${colorScheme}`);
      await press(page, "Name, save or remove this chat");
      expect(await box(page).locator(".c-sum").innerText()).toBe("This chat so far: at least about $0.08.");
      await picture(page, `menu-cost-${width}-${colorScheme}`);
      await page.keyboard.press("Escape");
      await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
      await press(page, "Name, save or remove this chat");
      expect(await box(page).locator(".c-sum").innerText()).toBe("This chat so far: at least about $0.08. 12,000 tokens in, 2,300 out.");
    }, { chats, options: { viewport: { width, height: 844 }, colorScheme } });
  });

  for (const [id, gone, stays] of [["look.line-time", ".c-took", ".c-cost"], ["look.line-cost", ".c-cost", ".c-took"]] as const) test(`the setting ${id} takes its part out of the line`, () => withChat(browser, async ({ page }) => {
    await field(page).fill("And tomorrow?");
    await field(page).press("Enter");
    await complete(page);
    await last(page).locator(stays).waitFor();
    expect(await last(page).locator(gone).isVisible()).toBe(false);
    expect(await last(page).locator(gone).count()).toBe(1);
  }, { chats: clinic({ say: () => ({ text: "A made-up answer.", costUsd: 0.04 }), settings: new SettingsStandIn({ values: { [id]: false } }) }) }));

  test("the chat menu opens this chat in another window", () => withChat(browser, async ({ page }) => {
    await press(page, "Name, save or remove this chat");
    const [other] = await Promise.all([page.context().waitForEvent("page"), press(page, "Open in a new window")]);
    try {
      await last(other).waitFor();
      expect(await last(other).locator(".c-you").innerText()).toBe(await last(page).locator(".c-you").innerText());
      expect(await other.evaluate(() => window.opener === null)).toBe(true);
    } finally { await other.close(); }
  }));

  test("another name stands in the head and in the list", () => withChat(browser, async ({ page }) => {
    await press(page, "Name, save or remove this chat");
    await picture(page, "chatmenu-1440-dark");
    await box(page).getByRole("button", { name: /^Give it another name/ }).click();
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("c-new-name");
    await page.locator("#c-new-name").fill("Hours over the holidays");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { level: 1, name: "Hours over the holidays" }).waitFor();
    expect(await page.locator(".c-open[aria-current] strong").innerText()).toBe("Hours over the holidays");
    expect(await box(page).count()).toBe(0);
  }));

  test("Delete says what stays, asks first, and opens the next chat", () => {
    const chats = clinic({ copies: ["The garden in winter"] }), id = [...chats.chats.keys()].at(-1)!;
    return withChat(browser, async ({ page }) => {
      await press(page, "Name, save or remove this chat");
      await box(page).getByRole("button", { name: /^Delete this chat/ }).click();
      await box(page).getByRole("button", { name: "Delete it" }).waitFor();
      expect(await box(page).innerText()).toContain("AMC keeps a record that a chat took place, without the words.");
      expect(await box(page).innerText()).toContain("because one was copied from the other: “The garden in winter”.");
      await picture(page, "delete-1440-dark");
      expect(chats.chats.get(id)!.gone).toBeUndefined();
      await box(page).getByRole("button", { name: "Delete it" }).click();
      await page.getByRole("heading", { level: 1, name: "Explain the new vaccine rules" }).waitFor();
      expect(chats.chats.get(id)!.gone).toBe(true);
      expect(await page.locator(".c-open").count()).toBe(4);
      expect(chats.sent.slice(-2).map(({ path }) => path)).toEqual([`/api/v1/native-tasks/${id}/archive`, `/api/v1/chats/${id}/delete-words`]);
    }, { chats });
  });

  test("a chat that AMC has to keep says why and stays open, and a hold that comes later leaves it closed with its words", () => {
    const held = "This chat is kept because of a legal hold. AMC deleted nothing.", chats = clinic({ keeps: { ask: held } }), id = [...chats.chats.keys()].at(-1)!;
    return withChat(browser, async ({ page }) => {
      const wish = async (): Promise<void> => { await press(page, "Name, save or remove this chat"); await box(page).getByRole("button", { name: /^Delete this chat/ }).click(); };
      await wish();
      await box(page).getByText(held).waitFor();
      await picture(page, "delete-kept-1440-dark");
      expect(await box(page).getByRole("button", { name: "Delete it" }).count()).toBe(0);
      expect(chats.chats.get(id)!.view.archived).toBe(false);
      await box(page).getByRole("button", { name: "Close" }).first().click();
      chats.keeps = { yes: held };
      await wish();
      await box(page).getByRole("button", { name: "Delete it" }).click();
      await expect.poll(() => page.locator("#toast").innerText()).toContain(`The chat is closed for good. ${held}`);
      expect(chats.chats.get(id)!).toMatchObject({ view: { archived: true } });
      expect(chats.chats.get(id)!.gone).toBeUndefined();
    }, { chats });
  });

  test("an AMC that cannot copy, name or delete words offers none of it, and takes a chat out of the list", () => {
    const chats = clinic({ later: false, marks: null }), id = [...chats.chats.keys()].at(-1)!;
    return withChat(browser, async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: /^Write a short text for our patients/ }).waitFor(); // the first words name the chat
      await last(page).getByRole("button", { name: /^More for answer/ }).click();
      expect(await box(page).getByRole("button").locator("strong").allInnerTexts()).toEqual([
        "In another language", "Try again", "Let an agent do this", "Read it aloud", "Open as a page", "Save as a Word file", "What was this AI told?"
      ]);
      await page.keyboard.press("Escape");
      await press(page, "Name, save or remove this chat");
      expect(await box(page).getByRole("button", { name: /name/ }).count()).toBe(0);
      await box(page).getByRole("button", { name: /^Close for good/ }).click();
      expect(await box(page).innerText()).toContain("AMC keeps its words in the record on this computer.");
      await box(page).getByRole("button", { name: "Close it for good" }).click();
      await expect.poll(() => page.locator("#toast").innerText()).toContain("The chat is closed for good.");
      expect(chats.chats.get(id)!.view.archived).toBe(true);
    }, { chats });
  });

  test("a chat that broke off with AMC stays in the list, and the page says why", () => {
    const chats = clinic(), id = [...chats.chats.keys()].at(-1)!, { view } = chats.chats.get(id)!;
    chats.chats.get(id)!.view = { ...view, state: "closed", canResume: false, turnEndReason: "cancelled", error: "The prior submission may have started." };
    return withChat(browser, async ({ page }) => {
      await press(page, "Name, save or remove this chat");
      await box(page).getByRole("button", { name: /^Close for good/ }).click();
      await box(page).getByRole("button", { name: "Close it for good" }).click();
      await expect.poll(() => page.locator("#toast").innerText()).toContain("This chat stays in the list.");
      expect(await page.locator(".c-open").count()).toBe(5);
      expect(await box(page).count()).toBe(0);
    }, { chats });
  });

  test("an AMC that names chats but cannot delete their words offers the name, and promises no deleting", () => withChat(browser, async ({ page }) => {
    await press(page, "Name, save or remove this chat");
    expect(await box(page).getByRole("button").locator("strong").allInnerTexts()).toEqual([
      "Give it another name", "Open in a new window", "Pin it to the top", "Project", "Make an agent from this chat", "Mark as unread",
      "Find words in this chat", "Copy a link to this chat", "Save it as a file", "Put it away", "Close for good"
    ]);
  }, { chats: clinic({ marks: null }) }));

  test("Find hides what does not fit, and leads to the chat", () => withChat(browser, async ({ page }) => {
    await page.getByRole("searchbox", { name: "Search your chats" }).fill("contract");
    expect(await page.locator(".c-open:visible strong").allInnerTexts()).toEqual(["The supplier contract in ten lines"]);
    await page.getByRole("searchbox", { name: "Search your chats" }).fill("nothing like this");
    await page.getByText("No chat has these words in its name.").waitFor();
    await page.getByRole("searchbox", { name: "Search your chats" }).fill("contract");
    await page.locator(".c-open:visible").click();
    await page.getByRole("heading", { level: 1, name: "The supplier contract in ten lines" }).waitFor();
  }));

  test("another AI goes on: it is said in the chat, and where the words go changes", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) }), id = [...chats.chats.keys()].at(-1)!;
    return withChat(browser, async ({ page }) => {
      await press(page, /^Which AI answers/);
      await picture(page, "who-1440-dark");
      await box(page).getByRole("button", { name: /^GPT-5\.5/ }).click();
      await page.getByText("From here GPT answers. OpenAI gets the chat up to this point.").waitFor();
      expect(await page.locator(".c-goes").innerText()).toBe("Your words go to OpenAI. The record stays on this computer.");
      expect(chats.sent).toEqual([]); // nothing goes out before the next question
      await field(page).fill("Shorter, for the door.");
      await field(page).press("Enter");
      await complete(page);
      expect(chats.sent.map(({ path, body }) => [path.split("/").at(-1), body.provider, body.replaces])).toEqual([["fork", "openai-responses", true], ["turn", undefined, undefined]]);
      expect(await page.locator(".c-open").count()).toBe(5);
      expect(chats.chats.get(id)!.view.continuedBy).toBeTruthy();
      expect(await page.locator(".c-mark").innerText()).toContain("From here GPT answers. OpenAI got the chat up to this point.");
    }, { chats });
  });

  test("a chat of this computer asks before a company gets it, and a new chat is the other way", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) }), local = [...chats.chats.values()].find(({ view }) => view.provider === "ollama")!;
    return withChat(browser, async ({ page }) => {
      await press(page, /^Which AI answers/);
      await box(page).getByRole("button", { name: /^Claude Opus/ }).click();
      await box(page).getByRole("heading", { name: "The whole chat goes to Anthropic" }).waitFor();
      await picture(page, "local-1440-dark");
      await box(page).getByRole("button", { name: "Start a new chat with Claude" }).click();
      await page.getByRole("heading", { level: 1, name: /^What do you need/ }).waitFor();
      expect(await page.locator(".c-goes").innerText()).toContain("Your words go to Anthropic.");
      expect(chats.sent).toEqual([]);
    }, { chats, knows: [QWEN, CLAUDE], at: `?chat=${local.view.taskId}` });
  });

  test("a folder: the chat says what the AI may do, and a chat keeps what it began with", () => {
    const settings = new SettingsStandIn({ values: { "look.depth": "pro" } });
    const chats = clinic({ folder: true, settings, say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await press(page, /^What it may use/);
      await picture(page, "may-1440-dark");
      await box(page).getByRole("button", { name: /^A folder/ }).click();
      await field(page).fill("Read the price list");
      await field(page).press("Enter");
      await complete(page);
      expect(chats.sent.at(-1)!.body).toMatchObject({ tools: "workspace", toolsDigest: "f".repeat(64), prompt: "Read the price list" });
      await press(page, /^What it may use/);
      expect(await box(page).getByRole("button", { name: /^Only this chat/ }).isDisabled()).toBe(true);
      expect(await box(page).getByRole("button", { name: "Start a new chat" }).count()).toBe(1);
    }, { chats, at: "?chat=new" });
  });

  test("a text file and a picture go along, and stand with the question", () => {
    const chats = clinic({ say: () => ({ text: SHORT }) });
    return withChat(browser, async ({ page }) => {
      await page.locator("#c-file").setInputFiles([{ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from("thing,price\ngloves,4") }, { name: "door.png", mimeType: "image/png", buffer: PIXEL }]);
      await page.getByRole("button", { name: "Take prices.csv out" }).waitFor();
      await field(page).fill("What does this cost?");
      await picture(page, "files-1440-dark");
      await field(page).press("Enter");
      await complete(page);
      const { input, prompt } = chats.sent.at(-1)!.body as { input: { parts: { type: string; text?: string }[] }; prompt?: string };
      expect(prompt).toBeUndefined();
      expect(input.parts.map(({ type }) => type).sort()).toEqual(["image", "text"]);
      expect(input.parts.find(({ type }) => type === "text")!.text).toContain("gloves,4");
      expect(await last(page).locator(".c-files").innerText()).toMatch(/prices\.csv[\s\S]*A picture, 1 KB/);
      expect(await page.locator(".c-bar .c-files li").count()).toBe(0);
    }, { chats, knows: [{ ...CLAUDE }, GPT] });
  });

  test("an AI that cannot see pictures says so before anything goes out", () => withChat(browser, async ({ page, chats }) => {
    await page.locator("#c-file").setInputFiles([{ name: "door.png", mimeType: "image/png", buffer: PIXEL }]);
    await expect.poll(() => page.locator("#toast").innerText()).toContain("qwen3:4b cannot see pictures. “door.png” does not go along.");
    expect(await page.locator(".c-bar .c-files li").count()).toBe(0);
    expect(chats.sent).toEqual([]);
  }, { knows: [QWEN], at: "?chat=new" }));

  test("a slash opens the accepted skills, and the chosen one goes in front of the words", () => {
    const chats = clinic({ say: () => ({ text: SHORT }), skills: [{ name: "door-notice", about: "Writes a notice for the door", from: "you", state: "ready" }, { name: "later", about: "Not accepted yet", from: "you", state: "waiting" }] });
    return withChat(browser, async ({ page }) => {
      await field(page).press("/");
      await box(page).getByRole("button", { name: /^door-notice/ }).waitFor();
      expect(await box(page).getByRole("button", { name: /^later/ }).count()).toBe(0);
      await picture(page, "add-1440-dark");
      await page.keyboard.type("nothing");
      expect(await box(page).getByRole("button", { name: /^door-notice/ }).count()).toBe(0);
      await page.keyboard.press("Escape"); // clears the search field
      await page.keyboard.press("Escape"); // closes the box
      await box(page).waitFor({ state: "hidden" });
      expect(await field(page).inputValue()).toBe("/");
      await field(page).fill("");
      await field(page).press("/");
      await box(page).getByLabel("Find a name").waitFor();
      await page.keyboard.type("notice");
      await page.keyboard.press("Enter");
      await expect.poll(() => field(page).inputValue()).toBe("/door-notice ");
      await field(page).fill("");
      await field(page).press("/");
      await box(page).getByLabel("Find a name").waitFor();
      await page.keyboard.type("door-notice closed on Friday");
      await expect.poll(() => field(page).inputValue()).toBe("/door-notice closed on Friday");
      await page.keyboard.press("Enter");
      await complete(page);
      expect(chats.sent.at(-1)!.body.prompt).toBe("/door-notice closed on Friday");
    }, { chats });
  });

  test("words that may be a password wait for the complete answer, and the page says so", () => {
    const chats = clinic({ say: () => ({ text: SHORT, heldAt: 24, pace: 60 }) });
    return withChat(browser, async ({ page }) => {
      await field(page).fill("Where do they fetch it?");
      await field(page).press("Enter");
      await page.getByText("AMC shows the rest when the answer is complete. This part may hold a password.").waitFor();
      expect(SHORT.startsWith((await page.locator("#c-live").innerText()).trim())).toBe(true);
      await complete(page);
      expect(await last(page).locator(".c-text").innerText()).toBe(SHORT);
      expect(await page.locator("#c-held").count()).toBe(0);
    }, { chats });
  });

  test("a chat with 100 messages opens at its end, and only the last answer changes while words arrive", () => {
    const chats = clinic({ say: () => ({ text: `${HOURS}\n\n${HOURS}`, pace: 25 }) });
    const { view } = chats.add(Array.from({ length: 100 }, (_, index) => (index % 2 === 0 ? `Question ${index / 2 + 1}` : `${HOURS}\n\n${MEDICINE}`)), { title: "A long one" });
    return withChat(browser, async ({ page }) => {
      await page.getByRole("heading", { level: 1, name: "A long one" }).waitFor();
      expect(await page.locator(".c-turn").count()).toBe(50);
      await field(page).fill("And now?");
      await field(page).press("Enter");
      await expect.poll(() => page.locator("#c-live").innerText()).not.toBe("");
      const [slowest, changed] = await page.evaluate(async () => {
        const seen = new Set<Element>(), live = document.getElementById("c-live")!;
        const watcher = new MutationObserver((all) => { for (const { target } of all) if (target.isConnected && !live.contains(target)) seen.add(target.parentElement!); });
        watcher.observe(document.querySelector(".c-turns")!, { subtree: true, childList: true, characterData: true });
        let before = performance.now(), most = 0;
        for (let frame = 0; frame < 60; frame += 1) {
          await new Promise(requestAnimationFrame);
          most = Math.max(most, performance.now() - before);
          before = performance.now();
        }
        watcher.disconnect();
        return [most, seen.size];
      });
      expect(changed).toBe(0);
      console.info(`the longest frame with 100 messages: ${Math.round(slowest)} ms`);
      await complete(page);
      expect(await page.locator(".c-turn").count()).toBe(51);
    }, { chats, at: `?chat=${view.taskId}` });
  });

  for (const menu of ["You and your settings", "Name, save or remove this chat"])
    for (const height of [900, 760]) test(menu + " shows its last line at " + height, () => withChat(browser, async ({ page }) => {
      await press(page, menu);
      const list = box(page).locator(".pop-in"), lastLine = list.locator("button, a").last();
      await lastLine.waitFor();
      const fade = () => list.evaluate(el => Number(getComputedStyle(el, "::after").opacity));
      const room = () => lastLine.evaluate(el => el.closest(".pop-in")!.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom);
      if (height === 760) {
        await expect.poll(fade).toBe(1);
        const lines = list.locator("button:visible:enabled, a:visible");
        for (const line of await lines.all()) {
          await line.focus();
          await expect.poll(() => line.evaluate(el => {
            const menu = el.closest(".pop-in")!, bounds = menu.getBoundingClientRect(), row = el.getBoundingClientRect();
            const edge = getComputedStyle(menu, "::after");
            const covered = Number(edge.opacity) > 0 ? parseFloat(edge.height) + parseFloat(edge.bottom) : 0;
            return row.top >= bounds.top && row.bottom <= bounds.bottom - covered;
          })).toBe(true);
        }
        await expect.poll(fade).toBe(0);
        expect(await lastLine.evaluate(el => document.activeElement === el)).toBe(true);
      } else expect(await list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
      expect(await room()).toBeGreaterThanOrEqual(0);
    }, { options: { viewport: { width: 1440, height } } }));

  for (const ready of [true, false]) test("the slash list checks for an answer before translating " + ready, () =>
    withChat(browser, async ({ page }) => {
      await field(page).fill("/");
      const menu = page.getByRole("dialog", { name: "What do you want to do?" });
      const search = menu.locator("[data-seek]");
      await search.fill("translate");
      expect(await menu.locator('.c-offer[data-val="language"]:visible').count()).toBe(ready ? 1 : 0);
      await search.press("Escape");
      expect(await search.inputValue()).toBe("");
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      await page.keyboard.press("Control+k");
      await page.locator("#find-in").fill("translate");
      await page.locator("#hit-in-chat-language").waitFor();
      expect(await page.locator("#hit-in-chat-language").getAttribute("data-act")).toBe(ready ? "slash" : null);
    }, { at: ready ? "" : "?chat=new" }));

  for (const from of ["answer menu", "open page"]) test("save one answer as a Word file from its " + from, () => {
    const chats = clinic(), { view } = chats.add(["First question", "First answer", "Second question", "Second answer"], { title: "Notes /July?" });
    return withChat(browser, async ({ page }) => {
      await page.getByRole("button", { name: "More for answer 1" }).click();
      if (from === "open page") await box(page).getByRole("button", { name: /^Open as a page/ }).click();
      const [file] = await Promise.all([page.waitForEvent("download"), box(page).getByRole("button", { name: /^Save as a Word file/ }).click()]);
      expect(file.suggestedFilename()).toBe("Notes July.docx");
      const { partsOf } = await import("../../../src/console/assets/officeText.js");
      const { readFileSync } = await import("node:fs");
      const parts = partsOf(readFileSync(await file.path()), file.suggestedFilename());
      const document = new TextDecoder().decode(parts.find(part => part.name === "word/document.xml")!.data);
      expect(document).toContain("First answer");
      expect(document).not.toMatch(/question|Second answer/);
    }, { chats, at: "?chat=" + view.taskId });
  });
});
