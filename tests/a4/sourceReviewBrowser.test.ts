import { expect, test, vi } from "vitest";
import { DEFAULT_REGULATORY_FEEDS } from "../../src/compliance/regulatory/feeds.js";
import { submitFixtureLogin } from "../e2e/fixture-login.mjs";
import { publicTaskHttpFixture } from "../helpers/publicTaskHttpFixture.js";

test("source checking uses only the workspace's configured official feeds", () => {
  expect(DEFAULT_REGULATORY_FEEDS.filter(feed => feed.enabled && !feed.official)).toEqual([]);
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("a pack user explicitly checks official sources and resumes the comparison", async () => {
  const { chromium, webkit, expect: check } = await import("@playwright/test");
  const engine = process.env.AMC_SOURCE_WEBKIT === "1" ? webkit : chromium;
  const f = await publicTaskHttpFixture("success", "sqlite", { pinNewMonitor: true });
  const calls: string[] = [];
  const real = globalThis.fetch;
  const intercept = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (String(url).startsWith(f.base + "/")) return real(url, init);
    const feed = DEFAULT_REGULATORY_FEEDS.find(row => row.enabled && row.url === String(url));
    if (!feed) throw new Error("Unexpected source destination");
    calls.push(feed.id);
    expect(init?.body).toBeUndefined();
    return new Response(feed.type === "api" ? '{"results":[{"title":"AI news"}]}' :
      "<rss><channel><item><title>AI news</title></item></channel></rss>");
  });
  try {
    const browser = await engine.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 360, height: 780 }, serviceWorkers: "block" });
      const errors: string[] = [], posted: string[] = [];
      page.setDefaultTimeout(9_000);
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", req => {
        if (req.url().endsWith("/regulatory/check")) posted.push(req.postData() ?? "");
      });
      await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort("blockedbyclient"));
      const target = f.base + "/console/a4?try=1&pack=digital-health-record";
      await page.goto(target);
      await page.locator('a[href*="login?next="]').click();
      await submitFixtureLogin(page, f.identities.owner);
      await page.waitForURL(url => !url.pathname.endsWith("login"));
      const open = async () => {
        await page.goto(target);
        await page.locator("#trialSources > summary").click();
        await page.locator("#trialUpdates > summary").click();
      };
      await open();
      const panel = page.locator("#trialUpdates");
      await check(panel).toContainText("No saved checks");
      expect(calls).toEqual([]);
      await panel.getByRole("button", { name: "Check 6 public sources" }).click();
      await check(panel).toContainText("First reading saved");
      await check(panel).toContainText("5 sources need manual review");
      expect(calls.sort()).toEqual(DEFAULT_REGULATORY_FEEDS.filter(f => f.enabled).map(f => f.id).sort());
      expect(posted).toEqual(["{}"]);
      await check(page.locator("#trialPack")).toHaveValue("digital-health-record");
      await open();
      await check(panel).toContainText("First reading saved");
      await check(panel.getByRole("button", { name: "Check 6 public sources" })).toHaveCount(0);
      await panel.getByText("See each source", { exact: true }).click();
      await check(panel).toContainText("FCA");
      await check(panel.getByRole("link").first()).toHaveAttribute("referrerpolicy", "no-referrer");
      expect(calls).toHaveLength(6);
      for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        await panel.scrollIntoViewIfNeeded();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
        const shots = process.env.AMC_TRIAL_SHOTS;
        if (shots) await panel.screenshot({ path: shots + "/updates-" + width + ".png", animations: "disabled" });
      }
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { intercept.mockRestore(); await f.close(); }
}, 110_000);
