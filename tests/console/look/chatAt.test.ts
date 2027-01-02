import type { Browser, Page } from "@playwright/test";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import type { ChatStandIn } from "./chatStandIn.js";
import { clinic, withChat, type Chatting } from "./clinic.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser } from "./standIn.js";

/** `@` in a message: the files of the folder, to pick one. */
pageIsThere("chat");
const field = (page: Page) => page.getByRole("textbox", { name: "Your message" });
const search = (page: Page) => page.getByRole("searchbox", { name: "Find a file" });
const words = (page: Page) => field(page).inputValue();
const FILES = ["src/app.ts", "docs/app/readme.md", "my notes.md", "R&D <b>plan</b>.txt", ...Array.from({ length: 70 }, (_, at) => `data/table-${at}.csv`)];
const folder = (patch: Partial<ChatStandIn> = {}) => clinic({ folder: true, files: FILES, ...patch });

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a file of the folder", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());
  const chat = (chats: ChatStandIn, run: (look: Chatting) => Promise<void>, more: Parameters<typeof withChat>[2] = {}) => withChat(browser, run, { chats, ...more });
  const inFolder = { at: "?chat=new&folder=1" };

  for (const [width, colorScheme] of [[1440, "dark"], [390, "light"]] as const) test(`an @ behind a space opens the list, and Enter takes the first file: ${width}`, () => chat(folder(), async ({ page, trouble }) => {
    await field(page).pressSequentially("Read @");
    await page.locator("#c-names").getByText("74 files. The first 50 stand here. Type more of the name.").waitFor();
    await picture(page, `files-${width}-${colorScheme}`);
    expect(await page.locator('#pop [data-act="at-take"]').count()).toBe(50);
    await expect.poll(() => page.locator("#live").innerText()).toContain("74 files.");
    await page.keyboard.type("app");
    expect(await page.locator('#pop [data-act="at-take"] strong').allInnerTexts()).toEqual(["app.ts", "readme.md"]);
    await page.keyboard.press("Enter");
    expect(await words(page)).toBe("Read @src/app.ts ");
    await page.keyboard.type("and @");
    await search(page).waitFor();
    await page.locator("#c-names").getByText("74 files.").waitFor();
    await page.keyboard.type("notes");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    expect(await words(page)).toBe('Read @src/app.ts and @"my notes.md" ');
    expect(trouble.filter((one) => !one.includes("404"))).toEqual([]); // the stand-in has no other agents
  }, { ...inFolder, options: { viewport: { width, height: 844 }, colorScheme } }));

  test("an e-mail address opens nothing, and Escape leaves the words as they were", () => chat(folder(), async ({ page }) => {
    await field(page).pressSequentially("Write to anna@example.com ");
    expect(await search(page).count()).toBe(0);
    await field(page).pressSequentially("@");
    await search(page).waitFor();
    await page.keyboard.press("Escape");
    expect(await words(page)).toBe("Write to anna@example.com @");
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("c-in"); // the caret is back in the message
    await page.keyboard.type("home");
    expect(await words(page)).toBe("Write to anna@example.com @home");
  }, inFolder));

  test("after a press beside the list the next letters go into the message", () => chat(folder(), async ({ page }) => {
    await field(page).pressSequentially("Look @");
    await search(page).waitFor();
    await page.mouse.click(3, 3);
    await page.locator("#c-names").waitFor({ state: "detached" }); // hidden at once, taken out when the message has its caret back
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("c-in");
    await page.keyboard.type("home");
    expect(await words(page)).toBe("Look @home");
  }, inFolder));

  test("the plus button leads there too, a name is text, and nothing found says what is left out", () => chat(folder({ moreFiles: true }), async ({ page }) => {
    await field(page).fill("Compare");
    await page.getByRole("button", { name: "Add a file, a picture or a skill" }).click();
    await page.getByRole("button", { name: /^A file of the folder/ }).click();
    await page.locator("#c-names").getByText("AMC did not list every file of this folder.").waitFor();
    await search(page).fill("nothing like it");
    await page.locator("#c-names").getByText("No file with this name. AMC leaves out files with keys or passwords").waitFor();
    await search(page).fill("plan");
    const one = page.locator('#pop [data-act="at-take"]');
    expect(await one.locator("strong").innerText()).toBe("b>.txt");
    await one.click();
    expect(await words(page)).toBe('Compare @"R&D <b>plan</b>.txt" ');
  }, inFolder));

  test("a failed search says so, and a second try works", () => {
    const chats = folder();
    let fail = true;
    chats.instead = (action) => action.endsWith("/files") && fail ? { status: 503, body: { ok: false, error: "words of the server", code: "FILES_UNREADABLE" } } : undefined;
    return chat(chats, async ({ page }) => {
      await field(page).pressSequentially("@");
      await page.locator("#c-names").getByText("AMC could not read the names of the files.").waitFor();
      fail = false;
      await page.getByRole("button", { name: "Try again" }).click();
      await page.locator("#c-names").getByText("74 files.").waitFor();
    }, inFolder);
  });

  test("a chat without a folder says so in one short note, and the plus button leads to the choice", () => chat(folder(), async ({ page }) => {
    await field(page).pressSequentially("Ask @");
    await page.locator("#toast").getByText("This chat has no folder, so the AI cannot read files.").waitFor();
    expect(await words(page)).toBe("Ask @");
    await page.getByRole("button", { name: "Add a file, a picture or a skill" }).click();
    await page.getByRole("button", { name: /^A file of the folder/ }).click();
    await picture(page, "files-no-folder-1440-dark");
    await page.getByRole("button", { name: "Choose a folder" }).click();
    await page.getByRole("button", { name: /^A folder/ }).click();
    await field(page).press("End");
    await field(page).pressSequentially(" @");
    await page.locator("#c-names").getByText("74 files.").waitFor();
  }, { at: "?chat=new" }));
});

import { atActs, atSign, findFile } from "../../../src/console/assets/chat/atFile.js";

const { choice, request, box, draft } = vi.hoisted(() => ({
  choice: vi.fn(), request: vi.fn(), draft: vi.fn(),
  box: { value: "Before @ after", selectionStart: 8, focus: vi.fn(), setSelectionRange: vi.fn() }
}));
vi.mock("../../../src/console/assets/api.js", async original => ({ ...await original<object>(), apiNativeRequest: request }));
vi.mock("../../../src/console/assets/chat/tune.js", async original => ({ ...await original<object>(), mayUseHelpers: choice }));
vi.mock("../../../src/console/assets/chat/server.js", async original => ({ ...await original<object>(), fileNames: async () => ({ files: ["notes.txt", "review list.md"] }) }));
vi.mock("../../../src/console/assets/chat/flow.js", async original => ({ ...await original<object>(), now: () => ({ folder: true }) }));
vi.mock("../../../src/console/assets/chat/menus.js", async original => ({ ...await original<object>(), menu: vi.fn() }));
vi.mock("../../../src/console/assets/chat/offers.js", async original => ({ ...await original<object>(), pageLines: () => [] }));
vi.mock("../../../src/console/assets/chat/bar.js", async original => ({
  ...await original<object>(), field: () => box, write: (text: string) => { box.value = text; }, keepDraft: draft
}));
vi.mock("../../../src/console/assets/look/cover.js", async original => ({ ...await original<object>(), coverActs: {}, coverPerson: vi.fn(), startCover: vi.fn(), coverLine: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

async function menu(why = "") {
  const list = { innerHTML: "", dataset: {} }, search = { value: "" };
  vi.stubGlobal("document", { getElementById: () => list, querySelector: () => search });
  box.value = "Before @ after";
  choice.mockResolvedValue(why !== "off");
  if (why === "refused") request.mockRejectedValueOnce(new Error("refused"));
  else request.mockResolvedValue({ used: why !== "untrusted", kinds: [
    { name: "reviewer", on: true }, { name: "inactive", on: false }, { name: "broken", on: true, problem: "missing" }
  ] });
  const api = { me: { roles: why === "reader" ? [] : ["OWNER"] }, state: { open: "one" }, say: vi.fn(), set: vi.fn(), shut: vi.fn() };
  atSign({ data: "@" }, box, api);
  await new Promise<void>(resolve => setImmediate(resolve));
  return { api, list, search };
}

test.each(["reader", "off", "refused", "untrusted"])("files remain available at @ when helpers are %s", async why => {
  const { list } = await menu(why);
  expect(list.innerHTML).toContain("notes.txt");
  expect(list.innerHTML).not.toContain("at-helper");
  expect(request).toHaveBeenCalledTimes(["reader", "off"].includes(why) ? 0 : 1);
});

test.each([["review", true, true], ["reviewer", true, false], ["notes", false, true]] as const)("the @ search for %s shows each matching kind", async (value, helper, file) => {
  const { api, list } = await menu();
  expect(list.innerHTML).not.toMatch(/inactive|broken/);
  findFile({ value }, api);
  expect(list.innerHTML.includes('data-act="at-helper"')).toBe(helper);
  expect(list.innerHTML.includes('data-act="at-take"')).toBe(file);
});

test.each([
  ["at-helper", "reviewer", "Use the helper reviewer for this:"], ["at-take", "review list.md", '@"review list.md"']
] as const)("a choice from %s replaces only the @", async (act, name, words) => {
  const { api } = await menu();
  atActs[act](name, undefined, api);
  expect(box.value).toBe("Before " + words + " after");
  expect(draft).toHaveBeenCalledWith("one", box.value);
  expect(box.setSelectionRange).toHaveBeenCalledWith(7 + words.length, 7 + words.length);
});

test.each([
  ["reader", "Only an owner sees the helpers"],
  ["off", "the AI may not use helpers"],
  ["untrusted", "This folder has no helpers of its own"]
])("the @ list explains why helpers are absent for %s", async (reason, words) => {
  expect((await menu(reason)).list.innerHTML).toContain(words);
});
