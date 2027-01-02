import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { SettingControl } from "../../../src/settings/settingTypes.js";
import { settingsNow } from "../../../src/console/assets/preferences/rows.js";
import { ChatStandIn } from "./chatStandIn.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { data, ok, press, screen } from "./selfBrowser.js";
import { SettingsStandIn, type Row } from "./settingsStandIn.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

test("the first paint has the whole look of the person", () => {
  const head = readFileSync("src/console/assets/pageTransition.js", "utf8");
  for (const kept of ["amc-motion", "amc-glass", "amc-settings"]) expect(head).toContain(kept);
});

const COMPUTER: Record<string, ReturnType<typeof ok>> = {
  "/api/v1/health": ok({ version: "2.0", status: "ok", uptime: 1, dbStatus: "ok" }),
  "/ops/maintenance/stats": ok({ dbSizeBytes: 700, blobs: { bytes: 200 }, archive: { bytes: 90 }, logsBytes: 10 }),
  "/ops/backup/status": ok({ lastBackupTs: null, backupAgeDays: null, warning: true, warningThresholdDays: 7 }),
  "/api/v1/config/status": data({ workspace: "clinic", vault: { unlocked: true }, fleet: { initialized: false } }),
  "/api/v1/computer/repairs": data({ repairs: [] }),
  "/api/v1/config/doctor": data({ ok: true, checks: [{ id: "a", status: "WARN", message: "Check again" }], text: "Check again" })
};
const instead = (path: string) => COMPUTER[path] ?? false;
const part = (page: Page, name: string) => page.getByRole("navigation", { name: "Parts of the settings" }).getByRole("link", { name, exact: true }).click();

screen("settings", ".y-win", () => ({ instead }), async ({ page }) => {
  for (const choice of ["Dark", "Light", "Auto"]) {
    await press(page, choice);
    await expect.poll(() => page.locator(".y-side[aria-pressed=true]").innerText()).toContain(choice);
  }
  await press(page, "Pro");
  for (const name of ["See-through panels", "Pictures may move"]) {
    await page.getByRole("switch", { name }).click();
    await page.getByRole("switch", { name, checked: false }).waitFor();
  }
  await page.reload();
  await page.locator("html[data-solid][data-calm][data-depth=pro] .y-win").waitFor();
  await part(page, "Records and copies");
  await page.locator("#set-part").getByText("There is no copy yet.").waitFor();
  await press(page, "Make a copy");
  const copy = page.getByRole("dialog", { name: "Make a copy" });
  await copy.getByLabel("Password for this copy").waitFor();
  await copy.getByLabel("The same password again").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#set-over summary").click();
  await page.locator("#set-over").getByText(/last 500 seals/).waitFor();
  await press(page, "How to make a copy");
  await page.getByRole("dialog").getByText("amc backup create", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await part(page, "This computer");
  await page.getByText("clinic", { exact: true }).waitFor();
  await press(page, "Check this AMC");
  await page.locator("#set-part").getByText("One check needs a look.").waitFor();
  await part(page, "The workspace");
  await page.getByRole("heading", { name: "The workspace" }).waitFor();
  expect(await page.locator("#set-part .y-lines a").evaluateAll((links) => links.map((link) => link.getAttribute("href"))))
    .toEqual(["./house-rules", "./fleet", "./users", "./integrations", "./budgets", "./leases", "./trust", "./ops"]);
}, async (page) => {
  // A real AMC keeps the change in the account, so a browser that knows nothing about it shows it too.
  await part(page, "Chat");
  await page.getByRole("combobox", { name: "How hard the AI thinks" }).selectOption("Hard");
  await page.getByRole("button", { name: "Put back: How hard the AI thinks" }).waitFor();
  await page.evaluate(() => { localStorage.clear(); });
  await page.reload();
  await expect.poll(() => page.locator("#set-chat-effort").inputValue()).toBe("high");
  await press(page, "What I changed 1");
  await press(page, "Put everything back");
  await page.getByRole("dialog").getByRole("button", { name: "Put everything back" }).click();
  await page.getByRole("button", { name: "What I changed 0" }).waitFor();
  await part(page, "This computer");
  await press(page, "Check this AMC");
  await page.locator("[data-result]").waitFor();
  expect(await page.locator("[data-result]").innerText()).not.toContain("did not finish");
});

/* ---- what a person does there ---- */

const APPROVER = { userId: "reader", username: "reader", roles: ["APPROVER"] };
/** The person at this computer before there is an account. */
const NOBODY = { userId: "this-computer", username: "this-computer", roles: ["OPERATOR"], thisComputer: true, account: false };
test("only a person with an account can set when AMC locks", () => {
  const settings = new SettingsStandIn();
  const ids = (me: { thisComputer: boolean }) => settingsNow({ me, view: settings.view(!me.thisComputer), here: {} }).map(({ id }: Row) => id);
  expect(ids(NOBODY)).not.toContain("privacy.lock-after");
  expect(ids({ thisComputer: false })).toContain("privacy.lock-after");
});

/** A row that AMC does not have yet. */
const row = (id: string, control: SettingControl, more: Partial<Row> = {}): Row => ({
  id, group: "chat", title: id, help: `What ${id} does.`, takesEffect: "At once", control, value: control.default, from: "default", ...more
});
const MORE = [
  row("chat.minutes", { kind: "number", min: 1, max: 60, unit: "minutes", default: 10 }),
  row("chat.greeting", { kind: "text", longest: 60, default: "" }),
  row("chat.words", { kind: "list", most: 9, longest: 40, default: [] }),
  row("chat.keys", { kind: "map", most: 9, longest: 40, default: {} })
];
const PRO = row("chat.budget", { kind: "switch", default: false }, { title: "Count the tokens", pro: true });

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the settings page", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  type Open = Look & { settings: SettingsStandIn };
  const open = (run: (look: Open) => Promise<void>, { at = "", settings = {}, width = 1440, colorScheme = "dark", ...first }:
  { at?: string; settings?: Partial<SettingsStandIn>; width?: number; colorScheme?: "dark" | "light" } & Partial<Answers> = {}) => {
    const kept = new SettingsStandIn(settings);
    return withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/settings${at}`);
      await look.page.locator("#set-part").waitFor();
      await run({ ...look, settings: kept });
    }, { viewport: { width, height: width < 500 ? 844 : 900 }, colorScheme }, { instead, ...first, chat: new ChatStandIn({ about: { used: [], ask: null }, skills: [], settings: kept }) });
  };
  const heading = (page: Page) => page.locator("#set-part h2").allInnerTexts();
  const rows = (page: Page) => page.locator("#set-part .s-row h3:visible").allInnerTexts();
  const current = (page: Page) => page.locator(".s-parts [aria-current]").allInnerTexts();
  const focused = (page: Page) => page.evaluate(() => { const now = document.activeElement!; return now.id || now.getAttribute("aria-label") || now.textContent!.trim(); });
  const count = (page: Page) => page.locator("[data-act=set-mine] b").innerText();
  const said = (page: Page) => page.locator("#live").textContent();

  test("each part and each setting has an address, and an unknown one opens the first part", () => open(async ({ page, console, trouble }) => {
    expect([await heading(page), await current(page), (await rows(page))[0]]).toEqual([["Chat"], ["Chat"], "How hard the AI thinks"]);
    await part(page, "This computer");
    await expect.poll(() => heading(page)).toEqual(["This computer"]);
    expect([new URL(page.url()).hash, await current(page), await focused(page)]).toEqual(["#computer", ["This computer"], "set-head"]);
    await page.goBack();
    await expect.poll(() => heading(page)).toEqual(["Chat"]);

    await page.evaluate(() => { location.hash = "look.glass"; });
    await expect.poll(() => focused(page)).toBe("set-look-glass-row");
    expect([await heading(page), await current(page)]).toEqual([["Look and reading"], ["Look and reading"]]);
    await page.goto("about:blank");
    await page.goto(`${console}/settings#look.motion`);
    await expect.poll(() => focused(page)).toBe("set-look-motion-row");
    expect(await page.locator("#set-look-motion-row").evaluate((element) => { const { top, bottom } = element.getBoundingClientRect(); return top > 90 && bottom < innerHeight; })).toBe(true);

    for (const unknown of ["#nothing", "#chat.nothing", "#%E0%A4%A"]) {
      await page.goto("about:blank");
      await page.goto(`${console}/settings${unknown}`);
      await page.locator("#set-part").waitFor();
      expect([unknown, await heading(page)]).toEqual([unknown, ["Look and reading"]]);
    }
    expect(trouble).toEqual([]);
  }, { at: "#chat" }));

  test("a new part starts with its heading, and on a phone the line of parts shows where the person is", () => open(async ({ page }) => {
    const inView = (selector: string) => page.locator(selector).evaluate((element) => {
      const { top, bottom, left, right } = element.getBoundingClientRect();
      return top > 60 && bottom < innerHeight && left >= 0 && right <= innerWidth + 1;
    });
    await page.getByText("AMC looked over your set-up.").waitFor(); // the page draws again when AMC has answered
    await page.locator("#set-look-motion-row").scrollIntoViewIfNeeded();
    await page.evaluate(() => { scrollTo(0, document.documentElement.scrollHeight); });
    await page.evaluate(() => { location.hash = "workspace"; });
    await expect.poll(() => heading(page)).toEqual(["The workspace"]);
    expect(await inView("#set-head")).toBe(true);
    await page.evaluate(() => { scrollTo(0, 0); });
    expect(await inView(".s-parts [aria-current]")).toBe(true);
    await picture(page, "settings-workspace-390-dark");
  }, { width: 390 }));

  test("a word finds a setting by its name, its help, its choices and what other programs call it", () => open(async ({ page }) => {
    const field = page.getByRole("searchbox", { name: "Look for a setting" });
    for (const [words, ...found] of [
      ["thinks", "How hard the AI thinks", "Thorough"],
      ["reasoning", "How hard the AI thinks", "Ask for a summary of the thinking", "Highest level of thinking", "How hard helpers think", "How much of the work you see"],
      ["blur", "See-through panels"], ["simple", "How much you see"]
    ]) {
      await field.fill(words!);
      await expect.poll(() => page.locator("#set-part h3:visible").allInnerTexts()).toEqual(found);
      expect([await current(page), await page.locator("#set-part [role=status]").innerText()]).toEqual([[], `${found.length} found`]);
    }
    expect(await focused(page)).toBe("set-find");
    await field.fill("the");
    await expect.poll(async () => (await heading(page))[0]).toBe("Chat"); // the best hit stands first
    await field.fill("xyzzy");
    await page.getByText("No setting has the words “xyzzy”. Try one word, such as “text”, “thinking” or “sound”.").waitFor();
    await part(page, "Chat");
    await expect.poll(() => heading(page)).toEqual(["Chat"]);
    expect(await field.inputValue()).toBe("");
    // Also back to the part where the person was, although the address stays the same.
    await field.fill("blur");
    await expect.poll(() => heading(page)).toEqual(["Look and reading"]);
    await part(page, "Chat");
    await expect.poll(() => heading(page)).toEqual(["Chat"]);
    expect([await field.inputValue(), await current(page)]).toEqual(["", ["Chat"]]);
    await field.fill("motion");
    await field.fill("");
    await expect.poll(() => heading(page)).toEqual(["Chat"]);
    expect(await current(page)).toEqual(["Chat"]);
  }));

  test("what the person changed stands together, and goes back one by one or all at once, after a question", () => open(async ({ page, settings, trouble }) => {
    await press(page, "What I changed 0");
    await page.getByText("You changed nothing yet. AMC works with what it came with.").waitFor();
    expect(await page.getByRole("button", { name: "Put everything back" }).count()).toBe(0);
    await press(page, "What I changed 0");
    // Every way to change something counts: the picture of both looks, a switch and a pick list.
    await press(page, "Light");
    await expect.poll(() => count(page)).toBe("1");
    await page.getByRole("searchbox", { name: "Look for a setting" }).fill("blur");
    await page.getByRole("switch", { name: "See-through panels" }).click();
    await expect.poll(() => count(page)).toBe("2");
    await expect.poll(() => said(page)).toBe("See-through panels: Off. Saved.");
    await part(page, "Chat");
    await page.getByRole("combobox", { name: "How hard the AI thinks" }).selectOption("Hard");
    await expect.poll(() => count(page)).toBe("3");
    expect(settings.values).toEqual({ "look.theme": "light", "look.glass": false, "chat.effort": "high" });

    await press(page, "What I changed 3");
    await expect.poll(() => rows(page)).toEqual(["Dark or light", "See-through panels", "How hard the AI thinks"]);
    await picture(page, "settings-mine-1440-dark");
    await press(page, "Put back: See-through panels");
    await expect.poll(() => rows(page)).toEqual(["Dark or light", "How hard the AI thinks"]);
    expect(await page.locator("html[data-solid]").count()).toBe(0);

    await press(page, "Put everything back");
    const box = page.getByRole("dialog", { name: "Put everything back?" });
    expect(await box.innerText()).toContain("Your chats, your agents and the rules of the workspace stay as they are.");
    await box.getByRole("button", { name: "Keep my settings" }).click();
    await box.waitFor({ state: "hidden" });
    expect(Object.keys(settings.values!)).toEqual(["look.theme", "chat.effort"]);
    await press(page, "Put everything back");
    await box.getByRole("button", { name: "Put everything back" }).click();
    await page.getByRole("button", { name: "What I changed 0" }).waitFor();
    expect(settings.asked.at(-1)).toEqual({ method: "DELETE" });
    expect([settings.values, await page.evaluate(() => ({ ...localStorage })), await page.locator("html").getAttribute("data-theme")]).toEqual([
      {}, { "amc-left": "settings", "amc-visit / owner": expect.stringMatching(/^\{"seen":\d+\}$/) }, "dark"
    ]);
    expect(trouble).toEqual([]);
  }));

  test("the focus stays at the setting, whatever stood there before", () => open(async ({ page }) => {
    const effort = page.getByRole("combobox", { name: "How hard the AI thinks" });
    await effort.focus();
    await effort.selectOption("Medium");
    await page.getByRole("button", { name: "Put back: How hard the AI thinks" }).waitFor();
    expect(await focused(page)).toBe("set-chat-effort");
    await page.getByRole("button", { name: "Put back: How hard the AI thinks" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => count(page)).toBe("0");
    expect(await focused(page)).toBe("set-chat-effort");
    await part(page, "Look and reading");
    await page.getByRole("button", { name: "Pro", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => count(page)).toBe("1");
    expect(await focused(page)).toBe("Pro");
    await page.getByRole("button", { name: "Put back: How much you see" }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => count(page)).toBe("0");
    expect(await focused(page)).toBe("Simple");
  }, { at: "#chat" }));

  test("the menu of the person changes the look too, and the page follows", () => open(async ({ page }) => {
    await press(page, "You and your settings");
    await page.getByRole("dialog").getByRole("button", { name: "Pro" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Light" }).click();
    await page.keyboard.press("Escape");
    await expect.poll(() => count(page)).toBe("2");
    expect(await page.locator("#set-look-depth-row [aria-pressed=true]").innerText()).toBe("Pro");
    expect(await page.locator(".y-side[aria-pressed=true]").innerText()).toContain("Light");
  }));

  test("Simple keeps the settings for experts back and says how many there are", () => open(async ({ page, console, settings }) => {
    const simple = await rows(page);
    expect(simple).toContain("How hard the AI thinks");
    expect(simple).not.toContain("Count the tokens");
    await page.getByText(/^\d+ more settings are shown with Pro\./).waitFor();
    await picture(page, "settings-chat-1440-dark");
    // Who looks for it finds it, and its address opens it.
    await page.getByRole("searchbox").fill("count the tokens");
    await expect.poll(() => rows(page)).toEqual(["Count the tokens", "Stop a chat at a number of tokens", "How long one answer may get", "How much my own AIs can hold"]);
    await part(page, "Chat");
    await expect.poll(() => rows(page)).toEqual(simple);
    await press(page, "Show Pro");
    await expect.poll(() => rows(page)).toEqual(expect.arrayContaining([...simple, "Longest time of a command", "How much of an output the AI sees", "Count the tokens"]));
    expect(await page.getByText("shown with Pro").isVisible()).toBe(false);
    await expect.poll(() => settings.values).toEqual({ "look.depth": "pro" });
    settings.values = null;
    await page.evaluate(() => { localStorage.clear(); });
    await page.goto("about:blank");
    await page.goto(`${console}/settings#chat.budget`);
    await expect.poll(() => focused(page)).toBe("set-chat-budget-row");
    await page.getByRole("switch", { name: "Count the tokens" }).click();
    await expect.poll(() => count(page)).toBe("1");
    await page.reload();
    await press(page, "What I changed 1");
    await expect.poll(() => rows(page)).toEqual(["Count the tokens"]);
  }, { at: "#chat", settings: { more: [PRO] } }));

  test("each kind of field sends what the person means, by keyboard too", () => open(async ({ page, settings }) => {
    const field = (name: string) => page.locator(`#set-chat-${name}`);
    await field("minutes").fill("25");
    await field("minutes").press("Enter");
    await expect.poll(() => count(page)).toBe("1");
    await expect.poll(() => said(page)).toBe("chat.minutes: 25 minutes. Saved.");
    await field("minutes").fill("99");
    await field("minutes").press("Tab");
    expect(await field("minutes").evaluate((element: HTMLInputElement) => element.validationMessage)).not.toBe("");
    await field("greeting").fill("Good <b>morning</b>");
    await field("greeting").press("Enter");
    await expect.poll(() => count(page)).toBe("2");
    await expect.poll(() => said(page)).toBe("chat.greeting. Saved.");
    await field("words").fill("gauze\n\n gloves ");
    await page.locator("#set-chat-words-row").getByRole("button", { name: "Save" }).click();
    await expect.poll(() => count(page)).toBe("3");
    await field("keys").fill("send = Enter\nstop = a = b");
    await page.locator("#set-chat-keys-row").getByRole("button", { name: "Save" }).click();
    await expect.poll(() => count(page)).toBe("4");
    expect(settings.values).toEqual({ "chat.minutes": 25, "chat.greeting": "Good <b>morning</b>", "chat.words": ["gauze", "gloves"], "chat.keys": { send: "Enter", stop: "a = b" } });
    await page.reload();
    expect([await field("greeting").inputValue(), await field("words").inputValue(), await field("keys").inputValue()]).toEqual(["Good <b>morning</b>", "gauze\ngloves", "send = Enter\nstop = a = b"]);
    await field("minutes").fill("");
    await field("minutes").press("Tab");
    await expect.poll(() => count(page)).toBe("3");
    expect([await field("minutes").inputValue(), await field("minutes").getAttribute("placeholder")]).toEqual(["10", "10"]);
  }, { at: "#chat", settings: { more: MORE } }));

  test("a change that AMC cannot keep goes back, and the person hears why", () => open(async ({ page, settings }) => {
    const refusal = { status: 503, code: "BUSY", error: "Another AMC window is saving your settings. Try again." };
    const refused = async () => {
      await page.locator("#toast").getByText(refusal.error).waitFor();
      await page.locator("#toast").getByRole("button", { name: "Close" }).click();
      expect([await count(page), settings.values]).toEqual(["0", null]);
    };
    settings.refusal = refusal;
    await page.locator("#set-chat-effort").selectOption("Hard");
    await refused();
    expect(await page.locator("#set-chat-effort").inputValue()).toBe("auto");
    settings.refusal = refusal;
    await page.locator("#set-chat-minutes").fill("25");
    await page.locator("#set-chat-minutes").press("Tab");
    await refused();
    expect(await page.locator("#set-chat-minutes").inputValue()).toBe("10");
    settings.refusal = refusal;
    await page.locator("#set-chat-greeting").fill("Good morning");
    await page.locator("#set-chat-greeting").press("Enter");
    await refused();
    expect(await page.locator("#set-chat-greeting").inputValue()).toBe("Good morning"); // the words stay, so nobody types them twice
    await page.locator("#set-chat-greeting").press("Enter");
    await expect.poll(() => settings.values).toEqual({ "chat.greeting": "Good morning" });
    await part(page, "Look and reading");
    settings.refusal = refusal;
    await page.getByRole("switch", { name: "Pictures may move" }).click();
    await page.locator("#toast").getByText(refusal.error).waitFor();
    expect([await page.getByRole("switch", { name: "Pictures may move" }).getAttribute("aria-checked"), await page.locator("html[data-calm]").count()]).toEqual(["true", 0]);
  }, { at: "#chat", settings: { more: MORE } }));

  test("without an account this browser keeps personal settings and leaves account and workspace controls out", () => open(async ({ page, settings, trouble }) => {
    expect(await page.locator(".s-parts a").allInnerTexts()).toEqual([
      "Look and reading", "Chat", "AIs and thinking", "What every AI is told", "Keyboard", "Sounds and messages",
      "Privacy and history", "What an AI may do", "Tools and connections", "Helpers and schedules", "This computer", "Sets and moving"
    ]);
    expect(await page.locator(".s-where").innerText()).toContain("This browser keeps your settings until you have an account.");
    await page.getByRole("button", { name: "Keep my work" }).waitFor();
    await part(page, "AIs and thinking");
    await page.locator("#set-part").getByRole("heading", { name: "Your AIs, keys and plans" }).waitFor();
    await picture(page, "guest-ais");
    await part(page, "Look and reading");
    await expect.poll(() => heading(page)).toEqual(["Look and reading"]);
    await page.getByRole("searchbox", { name: "Look for a setting" }).fill("blur");
    await page.getByRole("switch", { name: "See-through panels" }).click();
    await part(page, "Chat");
    await page.locator("#set-chat-effort").selectOption("A little");
    await expect.poll(() => count(page)).toBe("2");
    await page.reload();
    await expect.poll(() => page.locator("#set-chat-effort").inputValue()).toBe("low");
    expect([await count(page), await page.locator("html[data-solid]").count()]).toEqual(["2", 1]);
    await press(page, "What I changed 2");
    await press(page, "Put everything back");
    await page.getByRole("dialog").getByRole("button", { name: "Put everything back" }).click();
    await page.getByRole("button", { name: "What I changed 0" }).waitFor();
    expect([settings.asked, await page.evaluate(() => ({ ...localStorage }))]).toEqual([[], { "amc-left": "settings" }]);
    expect(trouble).toEqual([]);
  }, { me: NOBODY }));

  test("the first change of an account takes along what this browser held", () => open(async ({ page, settings }) => {
    await page.evaluate(() => { localStorage.setItem("amc-depth", "pro"); localStorage.setItem("amc-settings", '{"chat.effort":"low"}'); });
    await page.reload();
    await expect.poll(() => count(page)).toBe("2");
    await page.getByRole("switch", { name: "Pictures may move" }).click();
    await expect.poll(() => settings.values).toEqual({ "look.depth": "pro", "chat.effort": "low", "look.motion": false });
    await expect.poll(() => count(page)).toBe("3"); // the page draws the answer a moment after AMC has the choice
    expect(await page.locator(".s-where").innerText()).toContain("Your account keeps your settings.");
  }));

  test("a setting of the organisation can be read and not changed", () => open(async ({ page, settings }) => {
    expect(await page.locator("#set-chat-effort").isDisabled()).toBe(true);
    expect([await page.locator("#set-chat-effort").inputValue(), await page.locator("#set-chat-effort-row").innerText()]).toEqual(["low", expect.stringContaining("Your organisation set this for this computer.")]);
    expect(await count(page)).toBe("1");
    await press(page, "What I changed 1");
    await expect.poll(() => rows(page)).toEqual(["How much you see"]);
    await press(page, "Put everything back");
    await page.getByRole("dialog").getByRole("button", { name: "Put everything back" }).click();
    await expect.poll(() => count(page)).toBe("0");
    expect(settings.fixed).toEqual({ "chat.effort": "low" });
  }, { at: "#chat", settings: { fixed: { "chat.effort": "low" }, values: { "look.depth": "pro" } } }));

  test("a file that AMC cannot read is said once, with the way out", () => open(async ({ page }) => {
    const alert = page.getByRole("alert").filter({ hasText: "AMC cannot read the file with your settings" });
    await alert.getByRole("button", { name: "Put everything back" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Put everything back" }).click();
    await alert.waitFor({ state: "detached" });
    expect(await page.locator(".s-where").innerText()).toContain("Your account keeps your settings.");
  }, { settings: { values: {}, problem: "AMC cannot read the file with your settings, so it uses its own. Put everything back to start over." } }));

  test("an approver sees no size of the records and hears who may see the last copy", () => open(async ({ page }) => {
    await page.getByText("An owner or operator can check the last copy.").waitFor();
    expect(await page.locator("[data-act=copies-measure]").count()).toBe(0);
  }, { at: "#records", me: APPROVER }));

  test("an owner changes what counts for everybody, and says a second yes before AMC gets less strict", () => open(async ({ page, settings, trouble }) => {
    const days = page.locator("#set-records-copy-warning"), locked = page.getByRole("switch", { name: "Copies need a password" });
    expect(await rows(page)).toEqual(["When a copy is too old", "Copies need a password"]);
    expect(await page.locator("#set-records-copy-warning-row").innerText()).toContain("For everybody here");
    await days.fill("3");
    await days.press("Enter");
    await expect.poll(() => said(page)).toBe("When a copy is too old: 3 days. Saved for everybody here.");
    expect(settings.asked).toEqual([{ method: "POST", values: { "records.copy-warning": 3 }, seen: "a".repeat(64) }]);
    expect(await count(page)).toBe("0"); // what counts for everybody is no change of this person

    await locked.click();
    const box = page.getByRole("dialog", { name: "Make AMC less strict?" });
    expect(await box.innerText()).toContain("This makes AMC less strict. Copies need a password: from on to off.");
    await picture(page, "settings-weaker-1440-dark");
    await box.getByRole("button", { name: "Leave it" }).click();
    await box.waitFor({ state: "hidden" });
    expect([await locked.getAttribute("aria-checked"), settings.shared]).toEqual(["true", { "records.copy-warning": 3 }]);
    await locked.click();
    await box.getByRole("button", { name: "Make it less strict" }).click();
    await expect.poll(() => locked.getAttribute("aria-checked")).toBe("false");
    expect(settings.asked.at(-1)).toEqual({ method: "POST", values: { "records.copy-locked": false }, seen: "b".repeat(64), confirmed: true });

    // A number that makes AMC less strict stays as it was until the owner has said yes.
    await days.fill("30");
    await days.press("Enter");
    await box.waitFor();
    expect(await days.inputValue()).toBe("3");
    await page.keyboard.press("Escape");
    await press(page, "Put back: Copies need a password");
    await expect.poll(() => locked.getAttribute("aria-checked")).toBe("true");
    expect(trouble.filter((what) => !what.includes("409"))).toEqual([]); // the question about "less strict" is an answer of AMC
  }, { at: "#records" }));

  test("when somebody else was faster the owner sees what counts now, and nothing of theirs is lost", () => open(async ({ page, settings }) => {
    await page.waitForLoadState("networkidle"); // The record sections redraw the form as each reply arrives.
    settings.seen = "c".repeat(64);
    settings.shared = { "records.copy-warning": 5 };
    await page.locator("#set-records-copy-warning").fill("2");
    await page.locator("#set-records-copy-warning").press("Enter");
    await page.locator("#toast").getByText("Somebody changed these settings while you read them. Look at them again.").waitFor();
    expect(settings.asked).toEqual([{ method: "POST", values: { "records.copy-warning": 2 }, seen: "a".repeat(64) }]);
    expect([await page.locator("#set-records-copy-warning").inputValue(), settings.shared]).toEqual(["5", { "records.copy-warning": 5 }]);
  }, { at: "#records" }));

  test("others read what counts for everybody and hear who can change it", () => open(async ({ page }) => {
    await page.getByText("Only an owner can change what counts for everybody here.").waitFor();
    expect([await page.locator("#set-records-copy-warning").isDisabled(), await page.getByRole("switch", { name: "Copies need a password" }).isDisabled()]).toEqual([true, true]);
  }, { at: "#records", me: APPROVER }));

  test("a file whose signature AMC cannot check stays as it is, and the page says why once", () => open(async ({ page }) => {
    expect(await page.getByText("AMC cannot check the signature of .amc/ops-policy.yaml").count()).toBe(1);
    expect(await page.locator("#set-records-copy-warning").isDisabled()).toBe(true);
  }, { at: "#records", settings: { sharedProblem: "AMC cannot check the signature of .amc/ops-policy.yaml, so it changes nothing there. Run amc verify all to see what is wrong." } }));

  test("the search also finds what has a page or a button of its own, and what AMC does not have", () => open(async ({ page, trouble }) => {
    const field = page.getByRole("searchbox"), titles = () => page.locator("#set-part .y-lines h3").allInnerTexts();
    await field.fill("storage");
    await expect.poll(titles).toEqual(["Space for records", "Where the records are"]);
    await press(page, "Measure space");
    await page.locator("#set-part").getByText("Records, stored files, archives and logs use 1,000 bytes.").waitFor(); // the answer stands in the search too
    expect(await field.inputValue()).toBe("storage");
    await field.fill("yolo");
    await expect.poll(titles).toEqual(["Allow everything"]);
    expect(await heading(page)).toEqual(["What AMC does not have"]);
    expect(await page.getByRole("link", { name: "House rules" }).last().getAttribute("href")).toBe("./house-rules");
    await picture(page, "settings-never-1440-dark");
    expect(trouble).toEqual([]);
  }));

  test("the words in the small picture of both looks stay whole, or leave", () => open(async ({ page }) => {
    for (const width of [900, 1000, 1024, 1060, 1100, 1200, 1300]) {
      await page.setViewportSize({ width, height: 800 });
      const broken = await page.locator(".y-bartop > span:not(.word) b").evaluateAll((all) => all.filter((word) => word.checkVisibility({ visibilityProperty: true }) && word.getBoundingClientRect().height > 40).length);
      expect([width, broken]).toEqual([width, 0]);
    }
  }));

  for (const [colorScheme, width] of [["dark", 1440], ["light", 390], ["light", 1024], ["dark", 390]] as const) {
    test(`everybody can read it and press it: ${colorScheme}, ${width}`, () => open(async ({ page }) => {
      const { AxeBuilder } = await import("@axe-core/playwright"), wrong: string[] = [];
      for (const name of ["Look and reading", "Chat", "Records and copies", "This computer", "The workspace"]) {
        await part(page, name);
        await expect.poll(() => heading(page)).toContain(name);
        if (name === "Records and copies") await page.locator("#set-part").getByText("There is no copy yet.").waitFor(); // the page draws again when AMC has answered
        if (name === "This computer") await page.getByText("AMC 2.0.").waitFor();
        await page.mouse.move(3, 3);
        await page.waitForTimeout(300);
        await picture(page, `settings-${name.replaceAll(" ", "-").toLowerCase()}-pro-${width}-${colorScheme}`);
        const { violations } = await new AxeBuilder({ page }).analyze();
        wrong.push(...[...violations.map(({ id, nodes }) => `axe ${id} ${nodes.map(({ target }) => target.join(" ")).join(", ")}`), ...(await tooSmall(page)).map((what) => `small ${what}`),
          ...(await cutOff(page)).filter((what) => what !== "y-look").map((what) => `cut off ${what}`), // the picture of both looks is no text
          ...(await faint(page)).map((what) => `faint ${what}`), ...(await outOfReach(page)).map((what) => `out of reach ${what}`)].map((what) => `${name}: ${what}`));
      }
      expect(wrong).toEqual([]);
    }, { colorScheme, width, settings: { more: [...MORE, PRO], values: { "look.depth": "pro", "chat.effort": "high", "chat.words": ["gauze"] } } }));
  }

  test("the invitation link brings the devices line into focus in Simple", () => open(async ({ page }) => {
    const devices = page.locator("#set-devices-row");
    await devices.getByText("Open AMC from another computer", { exact: true }).waitFor();
    await expect.poll(() => focused(page)).toBe("set-devices-row");
    expect(await current(page)).toEqual(["This computer"]);
  }, { at: "#devices", settings: { values: { "look.depth": "simple" } } }));

  test.each(["helpers", "told", "tools", "sets"])("the address for %s opens the whole group", id => open(async ({ page }) => {
    await page.evaluate(value => { location.hash = value; }, id);
    await expect.poll(() => page.locator(".s-parts [aria-current]").getAttribute("href")).toBe("#" + id);
    await expect.poll(() => focused(page)).toBe("set-head");
  }, { at: "#chat" }));
});
