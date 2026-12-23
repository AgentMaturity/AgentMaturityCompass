import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, picture } from "./standIn.js";

/** The page Chat in the real Studio, after a real sign-in, beside the old pages. The other files use a stand-in server. */
const NEW_PAGE = "src/console/pages/chat.html";

test("the page asks for the four sheets of the frame, then for the parts, then for its own", () => {
  const sheets = [...readFileSync(NEW_PAGE, "utf8").matchAll(/look\/([\w/]+)\.css/g)].map(([, name]) => name);
  expect(sheets.slice(0, 4)).toEqual(["tokens", "base", "frame", "boxes"]);
  expect(sheets.slice(4, -1).every((name) => name!.startsWith("parts/"))).toBe(true);
  expect(sheets.at(-1)).toBe("chat");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("Chat in the real Studio", { timeout: BUSY_MAC }, () => {
  /** Skills and About you are built in other copies. An AMC without them answers 404, and the page then shows nothing of them. */
  const comesLater = (url: string) => /\/api\/v1\/(?:skills|about-you)/.test(url);
  const watch = (page: Page): string[] => {
    const trouble: string[] = [];
    page.on("pageerror", (error) => trouble.push(`error: ${error.message}`));
    page.on("console", (message) => {
      // The helper blocks service workers, and Playwright says so on every old page.
      const known = message.text().includes("blocked by Playwright") || comesLater(message.location().url);
      if (["error", "warning"].includes(message.type()) && !known) trouble.push(`${message.type()}: ${message.text()}`);
    });
    page.on("response", (response) => { if (response.status() >= 400 && !comesLater(response.url())) trouble.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    return trouble;
  };
  /** What a person sees of a page: is its main part there, and is it not left half faded? */
  const seen = (page: Page) => page.evaluate(() => {
    const main = document.querySelector<HTMLElement>("main")!;
    const box = main.getBoundingClientRect();
    return {
      theme: document.documentElement.dataset.theme,
      menu: Boolean(document.querySelector(".nav a[href='./chat'], nav a[href='./chat']")?.checkVisibility()),
      main: box.width > 300 && box.height > 200 && main.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    };
  });

  test("draws the frame and nothing of the old page, and every request gets its answer", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/chat`);
    await page.locator("#c-in").waitFor();
    await page.waitForLoadState("networkidle");
    expect(await page.title()).toBe("Chat · AMC");
    const parts = (selector: string) => page.locator(selector).evaluateAll((all) => all.map((element) => element.id || element.classList[0] || element.tagName));
    expect(await parts("body > *:not(script)")).toEqual(["skip", "world", "pop", "toast", "live"]);
    expect(await parts(".world > *")).toEqual(["sky", "field", "top", "main", "tabs"]);
    expect(await parts("main > *")).toEqual(["stop-band", "page"]);
    expect(await page.locator(".stop-band").isVisible()).toBe(false); // nothing is stopped in a new workspace
    expect(await page.locator(".me").innerText()).toBe("O");
    expect(await page.locator(".count").count()).toBe(0); // nothing waits in a new workspace
    expect(trouble).toEqual([]);
    await picture(page, "studio-1440-light");
  }));

  test("from an old page to Chat and back: the look stays, the menu leads there, and nothing stays faded", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("amc-theme", "light"));
    await page.goto(`${base}/console/score.html`);
    expect(await page.locator("link[href*='assets/look/']").count()).toBe(0);
    await page.locator("nav a[href='./chat']").first().click();
    await page.waitForURL(/\/console\/chat$/);
    await page.locator("#c-in").waitFor();
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    expect(await page.locator("#c-in").evaluate((field) => field === document.activeElement)).toBe(true);

    await page.locator(".nav").getByRole("link", { name: "Agents" }).click();
    await page.waitForURL(/\/console\/fleet$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    await page.locator("link[href='./assets/look/agents.css']").waitFor({ state: "attached" });
    await page.locator(".a-page h1").waitFor();

    await page.goBack();
    await page.waitForURL(/\/console\/chat$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    expect(await page.locator("h1").innerText()).toBe("What do you need?");
    await page.goBack();
    await page.waitForURL(/\/console\/score\.html$/);
    await expect.poll(() => seen(page)).toEqual({ theme: "light", menu: true, main: true });
    expect(await page.locator("link[href*='assets/look/']").count()).toBe(0);
    expect(trouble).toEqual([]);
  }));

  test("when AMC has stopped, Chat still opens for a person who was here before, and says what is wrong", () => withStudio(async (page, base) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/home`);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await page.goto(`${base}/console/chat`);
    await page.locator("#c-in").waitFor();
    await page.context().setOffline(true);
    await page.reload();
    await page.getByText("AMC is not running.").waitFor();
    expect(await page.locator(".nav").getByRole("link").count()).toBe(6);
    await expect.poll(() => seen(page)).toEqual({ theme: undefined, menu: true, main: true });
    await picture(page, "studio-stopped-1440-light");
  }, "allow"));

  test("Sign out ends the sign-in on the server, and Chat then says so", () => withStudio(async (page, base) => {
    await page.goto(`${base}/console/chat`);
    await page.locator("#c-in").waitFor();
    await page.locator(".me").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.waitForURL(/\/console\/login/);
    expect((await page.request.get(`${base}/auth/me`)).status()).toBe(401);
    await page.goto(`${base}/console/chat`);
    await page.getByText("You are signed out.").waitFor();
    expect(await page.locator("#c-in").count()).toBe(0);
  }));
});
