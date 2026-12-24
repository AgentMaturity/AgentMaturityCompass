import type { Page } from "@playwright/test";
import { expect, test } from "vitest";
import { BUSY_MAC, startBrowser, withLook, type Look } from "./standIn.js";

export function mineBrowser(title: string, visit: (look: Look) => Promise<void>): void {
  for (const colorScheme of ["dark", "light"] as const) test(title + " " + colorScheme, { timeout: BUSY_MAC }, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async look => {
        look.answers.instead = path => path === "/api/v1/a4/options"
          ? { status: 200, body: { ok: true, data: { workspace: { readOnly: false } } } } : false;
        await visit(look);
      }, { colorScheme });
    } finally { await browser.close(); }
  });
}

export async function fits(page: Page): Promise<void> {
  for (const width of [1920, 1366, 1024, 720, 1440]) {
    await page.setViewportSize({ width, height: width === 1366 ? 768 : 900 });
    await page.evaluate(pro => { document.documentElement.dataset.depth = pro ? "pro" : "simple"; }, width === 1024 || width === 1366);
    expect(await page.locator("main h1").count()).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    expect(await page.locator("main :is(button,a,input,textarea,select):visible").evaluateAll(nodes =>
      nodes.filter(node => !node.closest(".q-box")).every(node => {
        const rect = node.getBoundingClientRect();
        return rect.left >= -1 && rect.right <= innerWidth + 1;
      }))).toBe(true);
  }
}

export function failedReads(place: "about-you" | "skills" | "hooks" | "bring"): void {
  test(place + " covers busy, refused, expired and missing replies", { timeout: BUSY_MAC }, async () => {
    const browser = await startBrowser();
    try {
      await withLook(browser, async ({ page, console: base, answers }) => {
        for (const status of [403, 409, 429, 500, 0, 401]) {
          answers.instead = path => {
            if (path === "/api/v1/a4/options") return { status: 200, body: { ok: true, data: { workspace: { readOnly: false } } } };
            if (path !== "/api/v1/" + place) return false;
            return status ? { status, body: { ok: false, code: "REFUSED", error: "Cannot read." } } : "gone";
          };
          await page.goto(base + "/" + place);
          if (status === 401) await page.locator('body[data-session="none"]').waitFor();
          else await page.locator("main .lede, main .trouble").first().waitFor();
          expect(await page.locator(".v-pen, .q-card, .n-tick, [data-act=n-apply], [data-act=q-confirm]").count()).toBe(0);
        }
      });
    } finally { await browser.close(); }
  });
}
