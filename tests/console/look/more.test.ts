import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CLAUDE, GPT, HOURS, MEDICINE, QWEN, SHORT, clinic, withChat } from "./clinic.js";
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
      await page.getByText("Forgotten. This chat keeps the words it was given.").waitFor();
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
    expect(await box(page).getByRole("button").count()).toBe(2); // an AI changes only its last answer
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
      expect(await box(page).getByRole("button").allInnerTexts()).toHaveLength(3);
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
    expect(await box(page).getByRole("button").locator("strong").allInnerTexts()).toEqual(["Give it another name", "Pin it to the top", "Project", "Mark as unread", "Save it as a file", "Put it away", "Close for good"]);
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
      expect(chats.sent.map(({ path, body }) => [path.split("/").at(-1), body.provider, body.replaces])).toEqual([["fork", "openai", true], ["turn", undefined, undefined]]);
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
    const chats = clinic({ folder: true, say: () => ({ text: SHORT }) });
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
});
