import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { Browser } from "@playwright/test";
import { expect } from "vitest";

export async function checkOfflinePilot(browser: Browser, checker: string, file: string, code: string, matched: number,
    expected: Record<string, string> = {}) {
  const { expect: check } = await import("@playwright/test");
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 375, height: 812 } });
  const page = await context.newPage(), traffic: string[] = [], errors: string[] = [];
  try {
    page.on("request", req => { if (req.url().startsWith("http")) traffic.push(req.url()); });
    page.on("pageerror", error => errors.push(error.message));
    // Playwright's WebKit offline flag blocks file:// and File.arrayBuffer(). Deny HTTP explicitly in both engines.
    await context.route(/^https?:/, route => route.abort("blockedbyclient"));
    await page.goto(pathToFileURL(checker).href);
    if (browser.browserType().name() !== "webkit") await context.setOffline(true);
    const status = page.getByRole("status");
    const fileInput = page.getByLabel("Evidence file");
    const verify = async (key: string) => {
      await page.getByLabel("Run check code").fill(key);
      await page.getByRole("button", { name: "Check this run" }).click();
    };
    await fileInput.setInputFiles(file);
    await verify(code);
    await check(status).toContainText("Signature and exercise match");
    await check(page.locator("#facts")).toContainText(`${matched} of 2`);
    await check(page.locator("#facts")).toContainText("For review after round 2");
    await check(page.locator("#facts")).toContainText("Held after round 2");
    for (const [label, value] of Object.entries(expected)) {
      const row = page.locator("#facts dt").filter({ hasText: label });
      await check(row.locator("xpath=following-sibling::dd[1]")).toHaveText(value);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await verify(code.slice(0,70) + "0".repeat(64));
    await check(status).toContainText("record and code do not match");
    const changed = JSON.parse(await readFile(file, "utf8"));
    changed.envelope.signatures[0].sig = "a".repeat(86) + "==";
    await fileInput.setInputFiles({ name: "changed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(changed)) });
    await verify(code);
    await check(status).toContainText("could not be verified");
    await check(page.locator("#report")).toBeHidden();
    expect(errors).toEqual([]);
    expect(traffic).toEqual([]);
  } finally { await context.close(); }
}
