import { deflateSync } from "node:zlib";
import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { decode, edges, words } from "./measure.js";
import { BUSY_MAC, picture, SAFARI, startBrowser, TAB, withLook, type Answers, type Look } from "./standIn.js";

/** The new look for everybody: weak eyes, no mouse, a finger, a large type size, less motion, a system with its own colours. */
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

test("the pixels of a picture are read as they were written", () => {
  const chunk = (name: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length);
    head.write(name, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const size = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  // Two lines of two pixels: the first says "as the left neighbour, plus", the second "as the pixel above, plus".
  const lines = Buffer.from([1, 10, 20, 30, 5, 5, 5, 2, 1, 1, 1, 250, 0, 0]);
  const picture = decode(Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", size), chunk("IDAT", deflateSync(lines)), chunk("IEND", Buffer.alloc(0))]));
  expect([picture.at(0, 0), picture.at(1, 0), picture.at(0, 1), picture.at(1, 1)]).toEqual([[10, 20, 30], [15, 25, 35], [11, 21, 31], [9, 25, 35]]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("a page of the new look can be used", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(() => browser.close());

  const open = (run: (look: Look) => Promise<void>, options: BrowserContextOptions = {}, first: Partial<Answers> = { waiting: 2 }) =>
    withLook(browser, async (look) => {
      await look.page.goto(`${look.console}/chat`);
      await look.page.locator("h1").waitFor({ state: "attached" });
      await look.page.waitForTimeout(400);
      await run(look);
    }, { viewport: WIDE, ...options }, first);

  /** Everything that can stand on the screen, one after the other. */
  async function everyState(page: Page, visit: (name: string) => Promise<void>): Promise<void> {
    await page.evaluate(() => localStorage.setItem("amc-depth", "pro"));
    await page.reload();
    await page.locator("#c-in").waitFor();
    await page.waitForTimeout(400);
    await visit("the start");
    const boxes: [string, () => Promise<void>][] = [
      ["the menu of the person", () => page.locator(".me").click()],
      ["Find", () => page.locator(".find").click()],
      ["a question", async () => { await page.locator("#c-in").fill("Hello"); await page.locator("#c-in").press("Enter"); }]
    ];
    if (await page.locator(".tabs").isVisible()) boxes.push(["More", () => page.getByRole("button", { name: "More", exact: true }).click()]);
    for (const [name, show] of boxes) {
      await show();
      await page.mouse.move(3, 3);
      await page.waitForTimeout(250);
      await visit(name);
      await page.keyboard.press("Escape");
      await page.locator("#pop").waitFor({ state: "hidden" });
    }
    await page.locator("#c-in").fill("");
    await page.getByRole("button", { name: "Send" }).click();
    await visit("a note");
  }

  for (const [size, viewport] of [["wide", WIDE], ["phone", PHONE]] as const) for (const colorScheme of ["dark", "light"] as const) {
    test(`words have 4.5 to 1 and edges of controls 3 to 1 on the real pixels: ${colorScheme}, ${size}`, () => open(async ({ page }) => {
      const weak: string[] = [];
      let seen = 0;
      await everyState(page, async (state) => {
        const all = await words(page);
        seen += all.length;
        weak.push(...all.filter((word) => word.ratio < (word.large ? 3 : 4.5)).map((word) => `${state}: ${word.what} ${word.ratio}`));
        const box = state === "the start" || state === "a note" ? "" : "dialog ";
        weak.push(...(await edges(page, `${box}:is(.btn, .pill, .seg, .find, .c-bar, .c-send)`)).filter((edge) => edge.ratio < 3).map((edge) => `${state}: edge of ${edge.what} ${edge.ratio}`));
      });
      expect(weak).toEqual([]);
      expect(seen).toBeGreaterThan(60);
    }, { viewport, colorScheme }));
  }

  test("Axe finds nothing, in both looks, on a phone and on a laptop", async () => {
    const { AxeBuilder } = await import("@axe-core/playwright");
    const found: string[] = [];
    for (const [viewport, colorScheme] of [[WIDE, "dark"], [PHONE, "light"]] as const) {
      await open(({ page }) => everyState(page, async (state) => {
        const { violations } = await new AxeBuilder({ page }).analyze();
        for (const rule of violations) found.push(`${state}, ${colorScheme}: ${rule.id} ${rule.nodes.slice(0, 3).map((node) => node.target.join(" ")).join(", ")}`);
      }), { viewport, colorScheme });
    }
    await open(async ({ page }) => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      found.push(...violations.map((rule) => `signed out: ${rule.id}`));
    }, {}, { me: null });
    expect(found).toEqual([]);
  });

  test("everything that can be pressed is at least 44 pixels wide and high", async () => {
    const small: string[] = [];
    for (const viewport of [WIDE, PHONE]) await open(({ page }) => everyState(page, async (state) => {
      small.push(...await page.locator("a[href]:not(.skip), button, input, textarea, [role=option]").evaluateAll((all, where) => all
        .filter((element) => element.checkVisibility() && (!document.querySelector("dialog[open]") || element.closest("dialog")))
        .map((element) => ({ element, box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width < 44 || box.height < 44)
        .map(({ element, box }) => `${where}: ${element.textContent!.trim() || element.getAttribute("aria-label")} ${box.width} x ${box.height}`), state));
    }), { viewport });
    expect(small).toEqual([]);
  });

  /** The field of the page has the focus already. This goes back to where a person enters the page with the keyboard. */
  async function atTheTop(page: Page): Promise<void> {
    await page.locator(".skip").focus();
    await page.keyboard.press(`Shift+${TAB}`);
  }
  /** Presses Tab until the page starts again, and writes down where the focus stands. */
  async function walk(page: Page): Promise<{ name: string; ring: boolean; free: boolean; y: number }[]> {
    const stops = [];
    for (let step = 0; step < 60; step += 1) {
      await page.keyboard.press(TAB);
      await page.waitForTimeout(60);
      const stop = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement;
        if (!element || element === document.body) return null;
        const box = element.getBoundingClientRect();
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const top = document.elementFromPoint(x, y);
        const { outlineStyle, outlineWidth } = getComputedStyle(element);
        return {
          name: element.getAttribute("aria-label") ?? (element.textContent!.trim().split("\n")[0] || element.id),
          ring: element.id === "c-in" || (outlineStyle !== "none" && Number.parseFloat(outlineWidth) >= 2), // the bar around the field gets the brighter edge
          free: x >= 0 && y >= 0 && x <= innerWidth && y <= innerHeight && Boolean(top && (element.contains(top) || top.contains(element))),
          y: Math.round(y + scrollY)
        };
      });
      if (!stop) return stops;
      if (stops.length && stops[0]!.name === stop.name) return stops;
      stops.push(stop);
    }
    return stops;
  }

  test("the keyboard alone reaches everything, in the order of the page, and always sees where it is", async () => {
    // A laptop, 200 percent on a small window, and 400 percent.
    for (const viewport of [WIDE, { width: 640, height: 400 }, { width: 320, height: 512 }]) await open(async ({ page }) => {
      await atTheTop(page);
      const stops = await walk(page);
      const names = stops.map((stop) => stop.name);
      const bar = viewport.width > 860 ? ["Home", "Chat", "Agents", "Approvals, 2 waiting", "Evidence", "Connections"] : [];
      const below = viewport.width > 860 ? [] : ["Home", "Chat", "Agents", "Approvals, 2 waiting", "More"];
      expect(names).toEqual(["Skip to main content", "AMC, home", ...bar, "Find", "You and your settings", "c-in", "Send",
        "Explain what an AI agent is", "Write a short mail", "Plan my week", ...below]);
      expect(stops.filter((stop) => !stop.ring || !stop.free), `${viewport.width}`).toEqual([]);
      await picture(page, `keyboard-${viewport.width}-dark`);
    }, { viewport });
  });

  test("Skip to main content leads past the bars", () => open(async ({ page }) => {
    await atTheTop(page);
    await page.keyboard.press(TAB);
    await page.keyboard.press("Enter");
    await page.keyboard.press(TAB);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("c-in");
  }));

  test("at 320 pixels, and with wide letters and lines, nothing is cut and nothing runs past the edge", async () => {
    const cut = (page: Page) => page.evaluate(() => {
      const wrong = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => element.checkVisibility() && !element.closest(".sr, .world > .field, .found") &&
        element.scrollWidth > element.clientWidth + 1 && getComputedStyle(element).overflowX !== "visible").map((element) => element.className || element.tagName);
      return [...wrong, ...(document.documentElement.scrollWidth > innerWidth ? ["the page"] : [])];
    });
    for (const [viewport, css] of [[{ width: 320, height: 640 }, ""], [PHONE, "wide"], [WIDE, "wide"]] as const) await open(({ page }) => everyState(page, async (state) => {
      if (css) await page.addStyleTag({ content: "* { line-height: 1.5 !important; letter-spacing: .12em !important; word-spacing: .16em !important; } p { margin-bottom: 2em !important; }" });
      expect(await cut(page), `${viewport.width} ${state}`).toEqual([]);
      if (state === "the start") await picture(page, `spacing-${viewport.width}${css}-dark`);
    }), { viewport });
  });

  test("less motion: nothing moves, and the two waiting lines still wait", () => open(async ({ page }) => {
    const times = await page.evaluate(() => {
      const [wait, boot] = ["wait-note", "boot-note"].map((name) => Object.assign(document.createElement("p"), { className: name }));
      document.querySelector(".page")!.append(wait!, boot!);
      const seconds = (text: string) => Math.max(...text.split(",").map((part) => Number.parseFloat(part) * (part.trim().endsWith("ms") ? 0.001 : 1)));
      const moving = [...document.querySelectorAll("*")].filter((element) => { const style = getComputedStyle(element); return seconds(style.transitionDuration) > 0.001 || (style.animationName !== "none" && seconds(style.animationDuration) > 0.001); });
      return { moving: moving.length, wait: getComputedStyle(wait!).animationDelay, boot: getComputedStyle(boot!).animationDelay };
    });
    expect(times).toEqual({ moving: 0, wait: "0.5s", boot: "8s" });
  }, { reducedMotion: "reduce" }));

  if (!SAFARI) test("less transparency and more contrast: solid grounds instead of glass, and strong edges", () => open(async ({ page, context }) => {
    const tool = await context.newCDPSession(page);
    const glass = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".nav, .c-bar, .tabs, .find")].map((element) => getComputedStyle(element)).map((style) => `${style.backdropFilter} ${style.backgroundImage} ${style.backgroundColor}`));
    await tool.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: "reduce" }] });
    expect(new Set(await glass())).toEqual(new Set(["none none rgb(15, 20, 18)"]));
    await picture(page, "solid-1440-dark");
    await tool.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-contrast", value: "more" }] });
    expect(await page.evaluate(() => getComputedStyle(document.querySelector(".c-bar")!).borderColor)).toBe("rgb(243, 247, 244)");
    expect(await page.locator(".field").isVisible()).toBe(false);
    await picture(page, "contrast-1440-dark");
  }));

  test("a system with its own colours: the chosen place, the chosen look and every button keep an edge", () => open(async ({ page }) => {
    await page.locator(".me").click();
    const edge = (selector: string) => page.locator(selector).evaluate((element) => { const { borderTopStyle, borderTopWidth } = getComputedStyle(element); return `${borderTopWidth} ${borderTopStyle}`; });
    expect(await edge(".seg [aria-pressed=true] >> nth=0")).toBe("2px solid");
    expect(await edge(".nav [aria-current]")).toBe("2px solid");
    await page.waitForTimeout(250);
    await picture(page, "forced-1440-dark");
  }, { forcedColors: "active" }));
});
