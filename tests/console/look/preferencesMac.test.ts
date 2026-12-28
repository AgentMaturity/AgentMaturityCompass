// The part of the settings page that belongs to the Mac app. A stand-in answers for the app (scripts/desktop/StudioChoices.h).
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mac } from "../../../src/console/assets/preferences/parts/mac.js";
import { data, ok } from "./selfBrowser.js";
import { ChatStandIn } from "./chatStandIn.js";
import { cutOff, faint, outOfReach, tooSmall } from "./measure.js";
import { SettingsStandIn } from "./settingsStandIn.js";
import { BUSY_MAC, picture, startBrowser, withLook } from "./standIn.js";

const COMPUTER: Record<string, ReturnType<typeof ok>> = {
  "/api/v1/health": ok({ version: "2.0", status: "ok", uptime: 1, dbStatus: "ok" }), "/api/v1/config/status": data({ workspace: "clinic", vault: { unlocked: true }, fleet: { initialized: false } })
};

test("a browser has no part for the Mac app", async () => {
  expect(await mac.load()).toEqual({});
  expect(mac.lines({}, {})).toEqual([]);
  expect(mac.more({})).toBe(false);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the settings page in the Mac app", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  /** The app: five choices, and macOS that waits for a yes in its own settings. */
  const app = () => {
    const now: Record<string, string> = { "start.at-login": "off", "start.on-quit": "ask", "computer.keep-awake": "off", "window.menu-bar": "on", "window.on-top": "off" };
    const asked: unknown[] = [];
    const postMessage = async (body: { name?: string; value?: string }) => {
      asked.push(body);
      if (body.name === "start.at-login") throw new Error("macOS asks you to allow this in System Settings, General, Login Items.");
      if (body.name) now[body.name] = body.value!;
      return { ...now };
    };
    Object.assign(globalThis, { asked, webkit: { messageHandlers: { amcMac: { postMessage } } } });
  };
  const open = (run: (page: Page, trouble: unknown[]) => Promise<void>, { width = 1440, there = true, userAgent = "AMCStudio/1", colorScheme = "dark" as "dark" | "light" } = {}) =>
    withLook(browser, async ({ page, console, trouble }) => {
      if (there) await page.addInitScript(app);
      await page.goto(`${console}/settings#computer`);
      await page.locator("#set-part").waitFor();
      await run(page, trouble);
    }, { viewport: { width, height: 900 }, colorScheme, userAgent },
    { instead: (path) => COMPUTER[path] ?? false, chat: new ChatStandIn({ about: { used: [], ask: null }, skills: [], settings: new SettingsStandIn() }) });
  const changes = (page: Page) => page.evaluate(() => (globalThis as unknown as { asked: { name?: string }[] }).asked.filter(({ name }) => name));
  const lines = (page: Page) => page.locator("#set-part h3:visible").allInnerTexts();

  test("a person changes how the app starts and quits, and Pro shows the rest", () => open(async (page) => {
    await page.getByRole("button", { name: "Ask me", exact: true, pressed: true }).waitFor();
    const visible = await lines(page);
    expect(visible.slice(0, 3)).toEqual(["Version", "What is new", "Check this AMC"]);
    expect(visible.filter(title => title.includes("Mac") || title === "When you quit AMC")).toEqual(["Start AMC with this Mac", "When you quit AMC"]);
    expect(visible).not.toContain("Show AMC in the menu bar");
    await page.getByRole("button", { name: "Keep it running" }).click();
    await page.getByRole("button", { name: "Keep it running", pressed: true }).waitFor();
    await expect.poll(() => page.locator("#live").textContent()).toContain("When you quit AMC: Keep it running.");

    // macOS decides about the start, so the switch stays off and the page says where to allow it.
    await page.getByRole("switch", { name: "Start AMC with this Mac" }).click();
    await page.getByText("macOS asks you to allow this in System Settings, General, Login Items.").first().waitFor();
    await page.getByRole("switch", { name: "Start AMC with this Mac", checked: false }).waitFor();

    await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
    // A person who uses the keyboard stays on the switch, so a second press takes the choice back.
    await page.getByRole("switch", { name: "Show AMC in the menu bar", checked: true }).focus();
    await page.keyboard.press("Space");
    await page.getByRole("switch", { name: "Show AMC in the menu bar", checked: false }).waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe("Show AMC in the menu bar");
    expect(await changes(page)).toEqual([{ name: "start.on-quit", value: "keep" }, { name: "start.at-login", value: "on" }, { name: "window.menu-bar", value: "off" }]);
  }));

  test("the search finds a line for Pro, and it works there", () => open(async (page) => {
    await page.getByRole("button", { name: "Ask me", exact: true }).waitFor();
    await page.getByRole("searchbox", { name: "Look for a setting" }).fill("caffeinate");
    await page.getByRole("switch", { name: "Keep this Mac awake" }).click();
    await page.getByRole("switch", { name: "Keep this Mac awake", checked: true }).waitFor();
  }));

  test("an app that does not answer gets a sentence, and a browser gets nothing", async () => {
    await open(async (page) => { await page.getByText("The app did not say how it is set.").waitFor(); }, { there: false });
    await open(async (page) => {
      await page.getByRole("heading", { name: "Version", exact: true }).waitFor();
      expect(await page.getByText("Start AMC with this Mac").count()).toBe(0);
    }, { userAgent: "test" });
  });

  for (const width of [1440, 390]) for (const colorScheme of ["dark", "light"] as const) test(`everything can be read and pressed, ${width} ${colorScheme}`, () => open(async (page, trouble) => {
    await page.getByRole("button", { name: "Ask me", exact: true }).waitFor();
    await page.evaluate(() => { document.documentElement.dataset.depth = "pro"; });
    await picture(page, `settings-mac-${width}-${colorScheme}`);
    expect(trouble).toEqual([]); // before the measuring, which has a warning of its own
    expect([await faint(page), await tooSmall(page), await cutOff(page), await outOfReach(page)]).toEqual([[], [], [], []]);
  }, { width, colorScheme }));
});
