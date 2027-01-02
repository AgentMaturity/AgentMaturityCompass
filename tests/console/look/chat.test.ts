import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clinic, firstDay } from "./clinic.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Look } from "./standIn.js";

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
  const [, command] = /cmd\(\["amc ([^"]+)"/.exec(readFileSync("src/console/assets/chat.js", "utf8"))!;
  const { commands } = JSON.parse(readFileSync("src/surface.json", "utf8")) as { commands: Record<string, string[]> };
  expect(Object.values(commands).flat()).toContain(command);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the start of a chat", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  test("readers can open an old chat without a message field or a skills request", async () => {
    for (const [roles, title, next] of [
      [["VIEWER", "AUDITOR", "APPROVER"], "Approver", "Approvals"],
      [["AUDITOR", "VIEWER"], "Auditor", "Evidence"], [["VIEWER"], "Viewer", "Evidence"]
    ] as const) await withLook(browser, async ({ page, console: at }) => {
      const skills: string[] = [];
      page.on("request", req => { if (req.url().endsWith("/skills")) skills.push(req.url()); });
      for (const path of ["?chat=new", ""]) {
        await page.goto(at + "/chat" + path);
        await page.getByText("Your role is " + title + ".", { exact: false }).waitFor();
        await page.getByRole("link", { name: "Open " + next, exact: true }).waitFor();
        if (!path) await page.locator(".c-turn").first().waitFor();
        expect(await page.locator('#c-in, [data-act="send"]').count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      }
      expect(skills).toEqual([]);
    }, { viewport: { width: 720, height: 900 } }, { chat: clinic(), me: { userId: "reader", username: "reader", roles: [...roles] } });
  });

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

  test("before there is an account one line below the bar keeps the work of the person, and with an account it is gone", () =>
    firstDay(browser, {}, async ({ page, trouble }) => {
      expect(await page.getByRole("heading", { level: 1 }).innerText()).toBe("What do you need?");
      const [bar, line] = [await page.locator(".c-bar").boundingBox(), await page.getByText("Kept on this computer.").boundingBox()];
      expect(line!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height);
      await page.getByRole("button", { name: "Keep my work" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByText("Type this in the terminal. AMC then opens a page for your name and a password.", { exact: true }).waitFor();
      expect(await dialog.locator("code").innerText()).toBe("amc account");
      expect(trouble).toEqual([]);
    }, { role: "FIRST" }).then(() => firstDay(browser, {}, async ({ page }) => {
      expect(await page.getByRole("button", { name: "Keep my work" }).count()).toBe(0);
    })));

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

  test("the person can write at once", () => open(async ({ page, trouble }) => {
    await page.keyboard.type("Hello");
    expect(await page.getByRole("textbox", { name: "Your message" }).inputValue()).toBe("Hello");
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

  test("the terminal command opens the agent of this chat", () => open(async ({ page, console: at, answers }) => {
    answers.chat.agent = "reader";
    await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
    await page.goto(at + "/chat?agent=reader&chat=new");
    const command = page.locator(".cmd.pro");
    await command.waitFor();
    expect(await command.innerText()).toContain("amc chat --agent reader");
  }));

  test("with Pro the command for the terminal stands below, and it is one that AMC has", () => open(async ({ page }) => {
    const command = page.locator(".cmd.pro");
    expect(await command.isVisible()).toBe(false);
    await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
    await page.reload();
    await command.waitFor();
    expect(await command.locator("code").innerText()).toBe("amc chat");
    await page.waitForTimeout(400);
    await picture(page, "start-pro-1440-dark");
  }));

  test.each(["OWNER", "APPROVER", "AUDITOR", "VIEWER"])("an unavailable chat link takes a %s to a new chat with a reason", role =>
    withLook(browser, async ({ page, console: at }) => {
      const id = "f".repeat(64);
      const error = "Nothing here for your account. Chats belong to the person who began them, and deleted ones are gone.";
      await page.route("**/api/v1/native-tasks/" + id + "*", route =>
        route.fulfill({ status: 404, json: { ok: false, code: "NATIVE_TASK_NOT_FOUND", error } }));
      await page.goto(at + "/chat?chat=" + id);
      await page.getByRole("alert").filter({ hasText: error }).waitFor();
      expect(new URL(page.url()).searchParams.get("chat")).toBe("new");
      if (role !== "OWNER") expect(await page.locator('#c-in, [data-act="send"]').count()).toBe(0);
    }, { viewport: WIDE }, { chat: clinic(), me: { userId: "reader", username: "reader", roles: [role] } }));
});
