import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BUSY_MAC, picture, SAFARI, startBrowser, withLook, type Look } from "./standIn.js";

const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

/** The middle of an element, and the middle of the light behind it, in pixels of the window. */
const middles = (page: Page) => page.evaluate(() => {
  const world = document.querySelector<HTMLElement>(".world")!;
  const [outer, lamp] = [world.getBoundingClientRect(), document.querySelector("[data-lamp]")!.getBoundingClientRect()];
  const zoom = outer.width / world.offsetWidth;
  const light = (name: string) => Number.parseFloat(world.style.getPropertyValue(name)) * zoom;
  return { lamp: [lamp.x + lamp.width / 2, lamp.y + lamp.height / 2], light: [outer.x + light("--lx"), outer.y + light("--ly")] };
});
/** How far the page can move to the side and down. The start of a chat fits into the window, so it cannot move at all. */
const canMove = (page: Page) => page.evaluate(() => {
  const { scrollWidth, clientWidth, scrollHeight, clientHeight } = document.documentElement;
  return [scrollWidth - clientWidth, scrollHeight - clientHeight];
});

test("the command that the page shows for the terminal is a command of AMC", () => {
  const [, command] = /cmd\("amc ([^"]+)"/.exec(readFileSync("src/console/assets/chat.js", "utf8"))!;
  const { commands } = JSON.parse(readFileSync("src/surface.json", "utf8")) as { commands: Record<string, string[]> };
  expect(Object.values(commands).flat()).toContain(command);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the start of a chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  for (const [size, viewport] of [["1440", WIDE], ["390", PHONE]] as const) for (const colorScheme of ["dark", "light"] as const) {
    test(`asks what the person needs, with one light behind the message bar: ${colorScheme}, ${size} px`, () => withLook(browser, async ({ page, console: at, trouble }) => {
      await page.goto(`${at}/chat`);
      await page.getByRole("heading", { level: 1, name: "What do you need?" }).waitFor();
      await page.waitForTimeout(400);
      const { lamp, light } = await middles(page);
      expect(Math.abs(lamp[0]! - light[0]!)).toBeLessThan(2);
      expect(Math.abs(lamp[1]! - light[1]!)).toBeLessThan(2);
      expect(await canMove(page)).toEqual([0, 0]);
      expect(await page.locator(".btn.go, .c-send").count()).toBe(1);
      expect(trouble).toEqual([]);
      await picture(page, `start-${size}-${colorScheme}`);
    }, { viewport, colorScheme }, { waiting: 2 }));
  }

  test("a large window shows the same page larger, with the light where it belongs and nothing past the edge", async () => {
    for (const [width, height, zoom] of [[1920, 1080, 1.2], [2560, 1440, 1.55]] as const) {
      await withLook(browser, async ({ page, console: at }) => {
        await page.goto(`${at}/chat`);
        const bar = page.locator(".c-bar");
        await bar.waitFor();
        await page.waitForTimeout(400);
        const box = (await bar.boundingBox())!;
        expect(box.width).toBeCloseTo(780 * zoom, 0);
        const { lamp, light } = await middles(page);
        expect(Math.hypot(lamp[0]! - light[0]!, lamp[1]! - light[1]!)).toBeLessThan(3);
        expect(await canMove(page)).toEqual([0, 0]);
        expect(await page.evaluate(() => document.querySelector<HTMLCanvasElement>(".field")!.width)).toBe(width); // sharp
        await picture(page, `start-${width}-dark`);
      }, { viewport: { width, height } });
    }
  });

  const open = (run: (look: Look) => Promise<void>, viewport = WIDE) => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/chat`);
    await look.page.locator("#c-in").waitFor();
    await run(look);
  }, { viewport });

  test("the person can write at once, and an idea fills the message bar", () => open(async ({ page, trouble }) => {
    await page.keyboard.type("Hello");
    const field = page.getByRole("textbox", { name: "Your message" });
    expect(await field.inputValue()).toBe("Hello");
    await page.getByRole("button", { name: "Plan my week" }).click();
    expect(await field.inputValue()).toBe("Plan my week");
    await page.keyboard.type(", from Monday");
    expect(await field.inputValue()).toBe("Plan my week, from Monday");
    expect(trouble).toEqual([]);
  }));

  test("Enter sends, and the page says honestly that it cannot send yet and keeps the words", () => open(async ({ page, context, trouble }) => {
    if (!SAFARI) await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const field = page.getByRole("textbox", { name: "Your message" });
    await field.fill("Compare two offers");
    await field.press("Enter");
    const box = page.getByRole("dialog", { name: "This page cannot send yet" });
    await box.waitFor();
    await page.waitForTimeout(200);
    await picture(page, "cannot-send-1440-dark");
    expect(await box.getByRole("link", { name: "Open Run a task" }).getAttribute("href")).toBe("./native-tasks");
    await box.getByRole("button", { name: "Copy my words" }).click();
    await expect.poll(() => page.locator("#live").textContent()).toBe("Copied");
    if (!SAFARI) expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Compare two offers");
    await page.keyboard.press("Escape");
    await box.waitFor({ state: "hidden" });
    expect(await field.inputValue()).toBe("Compare two offers");
    expect(trouble).toEqual([]);
  }));

  test("Shift and Enter starts a new line, and an Enter that ends a composed word sends nothing", () => open(async ({ page }) => {
    const field = page.getByRole("textbox", { name: "Your message" });
    await field.fill("One");
    await field.press("Shift+Enter");
    await page.keyboard.type("Two");
    expect(await field.inputValue()).toBe("One\nTwo");
    // Chromium marks the key with isComposing, Safari with the old code 229.
    for (const mark of [{ isComposing: true }, { keyCode: 229 }]) {
      const stopped = await field.evaluate((element, how) => !element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...how })), mark);
      expect(stopped).toBe(false);
    }
    expect(await page.getByRole("dialog").count()).toBe(0);
  }));

  test("nothing written is no message: a short note says so and the field has the focus", () => open(async ({ page }) => {
    await page.getByRole("button", { name: "Send" }).click();
    expect((await page.locator("#toast").innerText()).trim()).toBe("Write something first."); // Safari ends it with a new line
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("c-in");
    expect(await page.getByRole("dialog").count()).toBe(0);
    await page.waitForTimeout(150);
    await picture(page, "note-390-dark");
  }, PHONE));

  test("a long message makes the bar grow, then scrolls inside it", () => open(async ({ page }) => {
    const height = async () => (await page.locator("#c-in").boundingBox())!.height;
    const before = await height();
    await page.locator("#c-in").fill(Array.from({ length: 4 }, (_, at) => `Line ${at}`).join("\n"));
    expect(await height()).toBeGreaterThan(before);
    await page.locator("#c-in").fill(Array.from({ length: 60 }, (_, at) => `Line ${at}`).join("\n"));
    expect(await height()).toBeLessThanOrEqual(200);
    const send = (await page.getByRole("button", { name: "Send" }).boundingBox())!;
    expect(send.y + send.height).toBeLessThanOrEqual(900);
  }));

  test("with Pro the command for the terminal stands below, and it is one that AMC has", () => open(async ({ page }) => {
    const command = page.locator(".cmd.pro");
    expect(await command.isVisible()).toBe(false);
    await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
    await page.reload();
    await command.waitFor();
    expect(await command.locator("code").innerText()).toBe("amc agent-loop chat");
    await page.waitForTimeout(400);
    await picture(page, "start-pro-1440-dark");
  }));
});
