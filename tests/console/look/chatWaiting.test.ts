import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { turnFailureWords } from "../../../src/studio/nativeResidency.js";
import type { ChatStandIn, Say } from "./chatStandIn.js";
import { clinic, withChat, type Chatting } from "./clinic.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** The next message while an AI still writes: it waits in a list, and goes out when the answer is complete. */
pageIsThere("chat");

const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const list = (page: Page) => page.getByRole("group", { name: "Messages that wait" });
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
const write = async (page: Page, words: string, key = "Enter") => { await field(page).fill(words); await field(page).press(key); };
const complete = (page: Page) => page.locator(".is-busy").waitFor({ state: "detached" });
/** The words of every question that AMC got, in their order. */
const asked = (chats: ChatStandIn) => chats.sent.filter(({ path }) => /\/(?:turn|native-tasks)$/.test(path)).map(({ body }) => body.prompt);
/** An AI whose answers stop in the middle, until the test lets them go on. */
const slow = (more: Partial<Say> = {}, patch: Partial<ChatStandIn> = {}) => clinic({ say: (question) => ({ text: `This is the answer to: ${question}`, waitAt: 12, ...more }), ...patch });
const answering = (chats: ChatStandIn) => [...chats.chats.values()].find(({ view }) => view.state === "running")!;
const goOn = async (chats: ChatStandIn) => { await expect.poll(() => typeof answering(chats)?.goOn).toBe("function"); const chat = answering(chats); chat.goOn!(); chat.goOn = undefined; };
const begin = async (page: Page, words = "One") => { await write(page, words); await page.locator("#c-live").getByText("This is").waitFor(); };

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("messages that wait", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const chat = (chats: ChatStandIn, run: (look: Chatting) => Promise<void>, more: Parameters<typeof withChat>[2] = {}) => withChat(browser, run, { chats, ...more });

  test("a chat that fills up while the AI writes opens the copy question just once", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      const full = answering(chats);
      chats.instead = (action, _, subject) => action === "read" && subject === full
        ? { status: 409, body: { ok: false, code: "NATIVE_CHAT_TOO_LONG", error: "This chat is full." } } : undefined;
      await goOn(chats);
      const box = page.getByRole("dialog");
      await box.getByText("This chat is full.", { exact: true }).waitFor();
      expect(await box.getByRole("button", { name: "Go on in a copy" }).count()).toBe(1);
      await page.keyboard.press("Escape");
      await box.waitFor({ state: "hidden" });
      expect(new URL(page.url()).searchParams.get("chat")).not.toBe(full.view.taskId);
      await field(page).fill("Words for another chat");
      expect(await box.count()).toBe(0);
      expect(chats.sent.filter(row => row.path.endsWith("/fork"))).toEqual([]);
    }, { options: { viewport: { width: 1440, height: 900 } } });
  });

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`two messages go out one after the other, each once: ${width}`, () => {
    const chats = slow();
    return chat(chats, async ({ page, trouble }) => {
      await begin(page);
      expect(await page.locator(".c-goes").first().innerText()).toBe("Enter keeps your message until this answer is complete. Then it goes out.");
      expect(await page.getByRole("button", { name: "Send it now" }).count()).toBe(0);
      await write(page, "Two");
      expect(await field(page).inputValue()).toBe("");
      expect(await list(page).innerText()).toContain("1 message waits");
      await field(page).fill("Three, with a long sentence about the opening hours of the clinic in the north of the town, for everybody who asks.");
      await press(page, "After this answer");
      expect(await list(page).innerText()).toMatch(/2 messages wait\s+The first one goes out after this answer\.[^]*Not sent yet\. Only this window has these words\./);
      await field(page).fill("I am still typing");
      await picture(page, `waiting-${width}-${colorScheme}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await goOn(chats);
      await expect.poll(() => asked(chats).length).toBe(2);
      expect(await field(page).inputValue()).toBe("I am still typing");
      await goOn(chats);
      await expect.poll(() => asked(chats).length).toBe(3);
      await goOn(chats);
      await complete(page);
      await page.waitForTimeout(300);
      expect(asked(chats).map((words) => String(words).slice(0, 5))).toEqual(["One", "Two", "Three"]);
      expect(chats.sent.filter(({ path }) => path.endsWith("/turn")).map(({ body }) => body.byItself)).toEqual([undefined, true, true]);
      expect(await list(page).count()).toBe(0);
      expect(await field(page).inputValue()).toBe("I am still typing");
      expect(await page.locator(".c-you").last().innerText()).toContain("Three");
      expect(trouble).toEqual([]);
    }, { options: { viewport: { width, height: 844 }, colorScheme } });
  });

  test("a message written during the first question of a new chat goes into that chat", () => {
    const chats = slow({}, { startTakes: 700 });
    return chat(chats, async ({ page }) => {
      await write(page, "One");
      await write(page, "Two");
      await list(page).waitFor();
      await goOn(chats);
      await expect.poll(() => asked(chats)).toEqual(["One", "Two"]);
      expect(chats.sent.filter(({ path }) => path.endsWith("/native-tasks"))).toHaveLength(1);
      await goOn(chats);
      await complete(page);
    }, { at: "?chat=new" });
  });

  for (const folder of [false, true]) for (const later of [false, true]) {
    const place = folder ? "with a folder" : "in a plain chat";
    test(`a refused ${later ? "later" : "first"} question returns for editing ${place}`, () => {
      const chats = clinic({ folder, say: () => ({ text: "This is a made-up answer." }) });
      return chat(chats, async ({ page }) => {
        if (later) {
          await write(page, "First");
          await expect.poll(() => asked(chats)).toEqual(["First"]);
          await page.getByText("This is a made-up answer.").waitFor();
          await complete(page);
        }
        chats.promptRefusal = turnFailureWords({ kind: "hook", code: "AMC_PROMPT_HOOK_REFUSED", revision: later ? 2 : 1 });
        await write(page, "Keep these words");
        await page.getByRole("heading", { name: "One of your hooks refused this question." }).waitFor();
        await press(page, "Change my words");
        expect(await field(page).inputValue()).toBe("Keep these words");
        expect(asked(chats)).toEqual([...(later ? ["First"] : []), "Keep these words"]);
      }, { at: folder ? "?chat=new&folder=1" : "?chat=new" });
    });
  }

  test("an open chat follows a pause and its end even when the chat stays at rest", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      const current = answering(chats);
      await goOn(chats);
      await complete(page);
      const note = page.getByText("You paused this chat. It goes on when you send a message.");
      const refresh = () => page.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
      const revision = current.view.revision;
      current.view = { ...current.view, state: "released", pausedByPerson: true };
      await refresh();
      await note.waitFor();
      current.view = { ...current.view, pausedByPerson: undefined };
      await refresh();
      await note.waitFor({ state: "detached" });
      current.view = { ...current.view, pausedByPerson: true };
      await refresh();
      await note.waitFor();
      expect(current.view).toMatchObject({ state: "released", revision });
      expect(asked(chats)).toEqual(["One"]);
    });
  });

  test("a pause in another window keeps the waiting message until its person sends it", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "Two");
      await list(page).waitFor();
      const current = answering(chats);
      current.view = { ...current.view, pausedByPerson: true };
      await goOn(chats);
      await complete(page);
      await page.getByText("You paused this chat. It goes on when you send a message.").waitFor();
      await page.getByText("It waits for you.").waitFor();
      expect(asked(chats)).toEqual(["One"]);
      expect(await list(page).innerText()).toContain("Two");
      await press(page, "Send it");
      await expect.poll(() => asked(chats)).toEqual(["One", "Two"]);
      expect(chats.sent.find(({ body }) => body.prompt === "Two")?.body.byItself).toBeUndefined();
      await goOn(chats);
      await complete(page);
      expect(await list(page).count()).toBe(0);
    });
  });

  test("nothing goes by itself after a stop. The person sends the first one, and the rest follows", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "Two");
      await write(page, "Three");
      await press(page, "Stop");
      await complete(page);
      await page.getByText("These wait for you.").waitFor();
      await page.waitForTimeout(300);
      expect(asked(chats)).toEqual(["One"]);
      await picture(page, "waiting-stopped-1440-dark");
      await press(page, "Send the first one");
      await goOn(chats);
      await expect.poll(() => asked(chats)).toEqual(["One", "Two", "Three"]);
    });
  });

  for (const [how, say] of [["the answer reached its limit", { end: "max_tokens" }], ["the answer failed", { end: "error", code: "AI_FAILED" as never }]] as [string, Partial<Say>][])
    test(`nothing goes by itself when ${how}`, () => {
      const chats = slow(say);
      return chat(chats, async ({ page }) => {
        await begin(page);
        await write(page, "Two");
        await goOn(chats);
        await complete(page);
        await page.getByText("It waits for you.").waitFor();
        await page.waitForTimeout(300);
        expect(asked(chats)).toEqual(["One"]);
      });
    });

  test("nothing goes out from another chat, and the list is there when the person comes back", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "Two");
      await page.getByRole("button", { name: /^Explain the new vaccine rules/ }).click();
      await page.getByRole("heading", { name: "Explain the new vaccine rules" }).waitFor();
      expect(await list(page).count()).toBe(0);
      await goOn(chats);
      await page.waitForTimeout(500);
      expect(asked(chats)).toEqual(["One"]);
      await page.getByRole("button", { name: /^Holiday opening hours/ }).click();
      await page.getByText("It waits for you.").waitFor();
      expect(asked(chats)).toEqual(["One"]);
    });
  });

  test("another window that asks in the same chat stops the list", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "Two");
      const open = answering(chats);
      // The answer ends, and another window has asked before this page looks again.
      open.view = { ...open.view, revision: open.view.revision + 1, lastClientRequestId: "another-window" };
      await page.getByText("Another window changed this chat.").waitFor();
      await goOn(chats);
      await complete(page);
      await page.getByText("It waits for you.").waitFor();
      await page.waitForTimeout(300);
      expect(asked(chats)).toEqual(["One"]);
    });
  });

  test("a reload keeps the words and not the file, says so, and sends nothing by itself", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await page.locator("#c-file").setInputFiles({ name: "hours.txt", mimeType: "text/plain", buffer: Buffer.from("Open until 13:00") });
      await page.getByText("hours.txt").waitFor();
      await write(page, "Read this");
      await write(page, "Three");
      expect(await list(page).innerText()).toContain("With hours.txt");
      await page.reload();
      await list(page).getByText("Add this again: hours.txt").waitFor();
      await goOn(chats);
      await complete(page);
      await page.getByText("These wait for you.").waitFor();
      expect(asked(chats)).toEqual(["One"]);
      await press(page, "Send the first one");
      await page.locator("#toast").getByText("Add the file again").waitFor();
      expect(await field(page).inputValue()).toBe("Read this");
      expect(asked(chats)).toEqual(["One"]);
      await field(page).fill("");
      await press(page, "Send it");
      await expect.poll(() => asked(chats)).toEqual(["One", "Three"]);
    });
  });

  test("Change, Move up and Take out, an eleventh message, and an empty one", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "");
      await page.locator("#toast").getByText("Write something first.").waitFor();
      for (let at = 2; at <= 11; at += 1) await write(page, `Message ${at}`);
      await write(page, "One too many");
      await page.locator("#toast").getByText("Ten messages wait already. Let some go out first.").waitFor();
      expect(await field(page).inputValue()).toBe("One too many");
      await press(page, "Move up waiting message 2");
      expect((await list(page).locator("li > p").allInnerTexts()).slice(0, 2)).toEqual(["Message 3", "Message 2"]);
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.act)).not.toBeUndefined();
      await press(page, "Take out waiting message 1");
      await press(page, "Change waiting message 1");
      expect(await field(page).inputValue()).toBe("Message 2\n\nOne too many");
      expect(await field(page).evaluate((box) => box === document.activeElement)).toBe(true);
      expect(await list(page).innerText()).toContain("8 messages wait");
    });
  });

  test("Up brings back a waiting message first, then the earlier questions. Down goes the other way", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await field(page).press("ArrowUp");
      expect(await field(page).inputValue()).toBe("Add when they can fetch their medicine, as a small table.");
      await field(page).press("ArrowUp");
      expect(await field(page).inputValue()).toMatch(/^Write a short text/);
      await field(page).press("ArrowUp");
      expect(await field(page).inputValue()).toMatch(/^Write a short text/);
      await field(page).press("ArrowDown");
      await field(page).press("ArrowDown");
      expect(await field(page).inputValue()).toBe("");
      await field(page).fill("My own words");
      await field(page).press("ArrowUp");
      expect(await field(page).inputValue()).toBe("My own words");
      await begin(page);
      await write(page, "Two");
      await field(page).press("ArrowUp");
      expect(await field(page).inputValue()).toBe("Two");
      expect(await list(page).count()).toBe(0);
    });
  });

  test("in a chat with a folder a second button sends the words into the running work, and Enter does what the person chose", () => {
    const steered: unknown[] = [];
    const folder = (values: Record<string, string> | null) => {
      const chats = slow({}, { folder: true, settings: new SettingsStandIn({ values }) });
      const one = chats.add(["Compare"], { tools: "workspace", provider: "stub", toolsDigest: "f".repeat(64), state: "running", title: "Work" });
      return { chats, at: `?chat=${one.view.taskId}` };
    };
    const steer = async (page: Page) => page.route("**/steer?*", (route) => { steered.push(route.request().postDataJSON().text); return route.fulfill({ json: { ok: true, data: { status: "consumed", turn: 1 } } }); });
    const usual = folder(null), other = folder({ "keys.while-busy": "now" });
    return chat(usual.chats, async ({ page }) => {
      await steer(page);
      const apple = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.platform));
      expect(await page.locator(".c-goes").first().innerText()).toBe(`Enter keeps your message until this answer is complete. ${apple ? "Cmd" : "Ctrl"}+Enter sends it into the running work.`);
      await write(page, "Later");
      await list(page).waitFor();
      expect(steered).toEqual([]);
      await write(page, "At once", apple ? "Meta+Enter" : "Control+Enter");
      await page.getByText("The AI took your words into this answer.").waitFor();
      await field(page).fill("With the button");
      await picture(page, "waiting-folder-1440-dark");
      await press(page, "Send it now");
      await expect.poll(() => steered).toEqual(["At once", "With the button"]);
      await page.locator("#c-file").setInputFiles({ name: "hours.txt", mimeType: "text/plain", buffer: Buffer.from("Open until 13:00") });
      await page.getByText("hours.txt").first().waitFor();
      await field(page).fill("Read this");
      await press(page, "Send it now");
      await page.locator("#toast").getByText("A file can only go along after this answer.").waitFor();
      expect(await field(page).inputValue()).toBe("Read this");
    }, { at: usual.at }).then(() => chat(other.chats, async ({ page }) => {
      await steer(page);
      await write(page, "Into the work");
      await expect.poll(() => steered.at(-1)).toBe("Into the work");
      expect(await list(page).count()).toBe(0);
      await write(page, "Later", "Meta+Enter");
      await list(page).waitFor();
      expect(steered).toHaveLength(3);
    }, { at: other.at }));
  });

  test("nothing goes while AMC waits for a yes", () => {
    const chats = slow();
    return chat(chats, async ({ page }) => {
      await begin(page);
      await write(page, "Two");
      const open = answering(chats);
      open.view = { ...open.view, approvals: [{ approvalRequestId: "apprreq_one", toolName: "fs.write" }] as never };
      await page.waitForTimeout(4500); // the page reads the chat every four seconds
      expect(asked(chats)).toEqual(["One"]);
      expect(await list(page).innerText()).toContain("The first one goes out after this answer.");
    });
  });
});
