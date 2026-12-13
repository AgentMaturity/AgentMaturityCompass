import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { selfReportedLevel } from "../src/diagnostic/selfReportedLevel.js";

test("the browser and Action copies match the survey rule, including the boundary", () => {
  execFileSync(process.execPath, ["scripts/sync-self-report.mjs"]);
  for (const percent of [0, 19.9, 20, 80, 100]) {
    const actual = execFileSync(process.execPath, ["amc-action/self-reported-level.cjs", String(percent)], { encoding: "utf8" });
    expect(actual).toBe(selfReportedLevel(percent));
  }
  expect(readFileSync("website/playground.html", "utf8")).toContain('src="self-reported-level.js"');
  expect(readFileSync("action.yml", "utf8")).not.toContain("--answers");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("the playground displays and shares self-reported L1 even for full points", async () => {
  const { chromium } = await import("@playwright/test");
  const browser = await chromium.launch({ headless: true, executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.route("**/*", route => route.request().url().startsWith("file:") ? route.continue() : route.abort());
    await page.goto(pathToFileURL(resolve("website/playground.html")).href);
    const choices = page.locator("#questions .levels button:last-child");
    expect(await choices.count()).toBe(15);
    for (const choice of await choices.all()) await choice.click();
    expect(await page.locator("#compositeNum").textContent()).toBe("100");
    expect(await page.locator("#compositeScore").textContent()).toBe("L1");
    await page.locator('[onclick="shareResults()"]').click();
    const shared = await page.locator("#shareText").inputValue();
    expect(shared).toMatch(/self-reported score: L1/i);
    expect(shared).not.toMatch(/\bL[2-5]\b/);
  } finally { await browser.close(); }
}, 60_000);
