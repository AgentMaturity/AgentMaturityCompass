import { expect, test } from "vitest";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";

test("the guided browser test uses the packaged Studio fixture", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a new owner edits a Health example, reviews, runs, verifies and reopens the saved trial", async () => {
  const { chromium, expect: check } = await import("@playwright/test");
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: !!process.env.AMC_A4_LLAMA_MODEL });
  const browser = await chromium.launch({ headless: true,
    ...(process.env.AMC_TEST_BROWSER_EXECUTABLE ? { executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 864 }, serviceWorkers: "block" });
    const errors: string[] = [], dispatches: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", req => { if (req.url().endsWith("/trial/run")) dispatches.push(req.method()); });
    await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort("blockedbyclient"));
    const see = async (label: string) => {
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + label + ".png", fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 10_000 });
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click({ timeout: 12_000 });
    await page.locator("#loginUser").fill(f.identities.owner.username);
    await page.locator("#loginPass").fill(f.identities.owner.password);
    await page.locator("#loginBtn").click();
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    await page.goto(f.base + "/console/home");
    await page.locator("#homeBuildTile").click({ timeout: 15_000 });
    await check(page).toHaveURL(/a4\?try=1/);
    await check(page.locator("[data-trial-station]")).toHaveCount(8, { timeout: 10_000 });
    await page.locator('[data-trial-station="health"]').click();
    await page.locator("#trialPack").selectOption("digital-health-record");
    await see("choose");
    await click("Use this example");
    await page.locator("#trialName").fill("Health records desk");
    await page.locator("#trialJob").fill("List missing permission fields. Flag anything unclear for review.");
    await see("brief");
    await click("Save and choose a model");
    await check(page.locator("#trialProvider")).toBeVisible({ timeout: 15_000 });
    await page.locator("#trialProvider").selectOption("chatgpt");
    await click("Connect ChatGPT");
    const signIn = page.getByRole("link", { name: "Continue with ChatGPT" });
    await check(signIn).toBeVisible();
    const auth = new URL((await signIn.getAttribute("href"))!);
    expect(auth.origin).toBe("https://auth.openai.com");
    await see("chatgpt");
    // Supply a cancelled sign-in locally, without opening a real provider account.
    const cancel = new URL(auth.searchParams.get("redirect_uri")!);
    cancel.search = new URLSearchParams({ state: auth.searchParams.get("state")!, error: "access_denied" }).toString();
    expect((await fetch(cancel)).ok).toBe(true);
    await check(page.locator("#trialConnectionFields")).toContainText("Sign-in was cancelled");
    await page.locator("#trialProvider").selectOption("anthropic");
    await check(page.locator("#trialModel")).toBeVisible();
    await page.locator("#trialProvider").selectOption("stub");
    await see("choose-model");
    await click("Review this run");
    await check(page.locator("#trialPrompt")).toContainText("List missing permission fields.");
    await see("review");
    expect(dispatches).toEqual([]);
    await click("Run sample");
    await check(page.locator("#trialResult")).toContainText("Sample reply", { timeout: 40_000 });
    await check(page.locator("#trialReceipt")).toContainText("Signature checked");
    await see("receipt");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await check(page.locator("#trialReceipt")).toBeVisible({ timeout: 15_000 });
    await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
    await see("mobile-receipt");
    expect(dispatches).toEqual(["POST"]);
    if (process.env.AMC_A4_LLAMA_MODEL) {
      await click("Try another run");
      await page.locator("#trialProvider").selectOption("llamacpp");
      await click("Find local models");
      await page.locator("select#trialModel").selectOption(process.env.AMC_A4_LLAMA_MODEL);
      await click("Review this run");
      await click("Send and run once");
      await check(page.locator("#trialResult")).toContainText("Model reply", { timeout: 90_000 });
      await check(page.locator("#trialReceipt")).toContainText("4 of 4 run checks passed");
      await page.setViewportSize({ width: 1360, height: 900 });
      await see("live-receipt");
      await click("Needs changes");
      await check(page.locator("#trialResult")).toContainText("Saved as a personal assessment");
      expect(dispatches).toEqual(["POST", "POST"]);
    }
    await page.goto(f.base + "/console/a4?try=1");
    await check(page.locator("#trialPack")).toBeVisible();
    await see("mobile-first");
    await page.goto(f.base + "/console/a4");
    await page.getByRole("link", { name: "Try this draft" }).first().click();
    await check(page.locator("#trialProvider")).toBeVisible();
    await page.goto(f.base + "/console/a4?try=1&project=a4p_" + "0".repeat(32));
    await check(page.locator("#trialAlert")).toBeVisible();
    await check(page.locator("#trialPack")).toHaveCount(0);
    await page.getByRole("link", { name: "Start a new example" }).click();
    await check(page.locator("#trialPack")).toBeVisible();
    expect(errors).toEqual([]);
  } finally { await browser.close(); await f.close(); }
}, 120_000);
