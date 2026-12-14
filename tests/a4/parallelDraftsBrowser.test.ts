import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";

test("the two-draft browser test uses packaged Studio", () => {
  expect(typeof publicTaskHttpFixture).toBe("function");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test(process.env.AMC_TRY_STATION === "1"
  ? "the local model sorts two rounds on a phone and cannot replay the same approval"
  : "an owner reviews both examples and downloads the exact pair on a phone-width screen", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const model = process.env.AMC_A4_LLAMA_MODEL;
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true, localInference: !!model });
  const engine = process.env.AMC_DRAFT_WEBKIT === "1" ? webkit : chromium;
  const browser = await engine.launch({ headless: true }).catch(async error => { await f.close(); throw error; });
  try {
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, serviceWorkers: "block", acceptDownloads: true });
    const errors: string[] = [], sent: string[] = [];
    const requests: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("requestfailed", req => requests.push(new URL(req.url()).pathname + " " + req.failure()?.errorText));
    page.on("response", res => {
      const { pathname } = new URL(res.url());
      if (pathname === "/healthz" || pathname === "/approvals/requests") requests.push(res.status() + " " + pathname);
    });
    page.on("request", req => {
      if (req.url().includes("/trial/drafts/") && !req.url().endsWith("/read")) sent.push(req.url().split("/").at(-1)!);
    });
    await page.route(url => url.origin !== f.base && url.protocol !== "blob:", route => route.abort("blockedbyclient"));
    const shot = async (key: string) => {
      if (process.env.AMC_TRIAL_SHOTS) await page.screenshot({ path: process.env.AMC_TRIAL_SHOTS + "/" + key + ".png", fullPage: true, animations: "disabled" });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click({ timeout: 15_000 });
    await page.goto(f.base + "/console/a4?try=1");
    await page.locator('a[href*="login?next="]').click({ timeout: 15_000 });
    await submitFixtureLogin(page, f.identities.owner);
    await page.waitForURL(url => !url.pathname.endsWith("login"));
    if (!page.url().includes("/console/a4?try=1")) await page.goto(f.base + "/console/a4?try=1");
    await page.locator("#trialStation").selectOption("health", { timeout: 15_000 });
    await page.locator("#trialPack").selectOption("digital-health-record");
    await click("Use this example");
    await click("Save and choose a model");
    const provider = page.locator("#trialProvider");
    await check(provider).toBeVisible({ timeout: 20_000 });
    if (model) {
      await provider.selectOption("llamacpp");
      await page.locator("#trialModel").fill(model);
    }
    if (model && process.env.AMC_TRY_STATION === "1") {
      const { checkStationExercise } = await import("../helpers/stationBrowser.js");
      await checkStationExercise(page, shot, true);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      return;
    }
    await page.locator("#trialMode").selectOption("pair", { timeout: 6_000 });
    const second = page.getByRole("textbox", { name: "Second fictional input" });
    await second.fill("Record C lacks a date. Ask a reviewer to check the date. <img src=x>");
    await page.getByRole("checkbox", { name: "Offer to save both replies together" }).check();
    await shot("01-connect");
    await click("Review both drafts");
    const heading = async () => (await page.locator("#trialAlert").textContent()) || (await page.locator("#tryHeading").textContent());
    await expect.poll(heading, { timeout: 15_000 }).toBe("Review two requests");
    await check(page.locator(".try-forge img")).toHaveCount(0);
    await check(page.locator(".try-forge")).toContainText("<img src=x>");
    expect(sent).toEqual(["review"]);
    await shot("02-review");
    await click("Edit examples");
    await check(second).toHaveValue(/Record C/);
    await click("Review both drafts");
    await click("Make two drafts");
    await expect.poll(async () => ["Preparing both drafts", "Review two requests"].includes(await heading() ?? ""),
      { timeout: 150_000, interval: 1000 }).toBe(false);
    expect(await heading()).toBe("Check both drafts");
    await check(page.locator(".try-forge img")).toHaveCount(0);
    expect(sent).toEqual(["review", "review", "run"]);
    if (!model) {
      await check(page.locator(".try-forge")).toContainText("Sample only. No AI model ran.");
      await check(page.locator(".try-forge")).not.toContainText("stub provider:");
    }
    await shot("03-result");
    if (process.env.AMC_DRAFT_KEEP === "1") {
      await click("Keep replies separate");
      await check(page.locator(".try-forge")).toContainText("These drafts stay separate.");
      await check(page.getByRole("button", { name: "Combine and save both" })).toHaveCount(0);
      expect(sent).toEqual(["review", "review", "run", "keep"]);
      expect(errors, JSON.stringify(requests)).toEqual([]);
      await shot("04-separate");
      return;
    }
    const download = page.waitForEvent("download", { timeout: 45_000 });
    await click("Combine and save both");
    const result = await download;
    expect(result.suggestedFilename()).toBe("AMC-drafts.zip");
    const bytes = await readFile(await result.path());
    expect(bytes.subarray(0, 2).toString()).toBe("PK");
    await check(page.locator(".try-forge")).toContainText("Both files are ready");
    await shot("04-combined");
    expect(sent).toEqual(["review", "review", "run", "merge"]);
    expect(errors, JSON.stringify(requests)).toEqual([]);
  } finally { await browser.close(); await f.close(); }
}, 360_000);
