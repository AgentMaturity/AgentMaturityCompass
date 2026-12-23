import { describe, expect, test } from "vitest";
import type { Page } from "@playwright/test";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook, type Look } from "./standIn.js";
import { fixture, layout } from "./homeFixture.js";

export function screen(name: string, exercise: (look: Look) => Promise<void>, real: (page: Page) => Promise<void>): void {
  if (process.env.AMC_PUBLIC_TASK_BROWSER !== "1") return;
  describe(name, { timeout: BUSY_MAC }, () => {
    for (const colorScheme of ["dark","light"] as const) test(colorScheme, async () => {
      const browser = await startBrowser();
      try {
        await withLook(browser, async look => {
          const f = fixture();
          f.inventory.agents.push(f.agent);
          look.answers.instead = f.answer;
          const errors: string[] = [];
          look.page.on("pageerror", error => errors.push(error.message));
          await exercise(look);
          await layout(look.page, name + "-" + colorScheme);
          expect(errors).toEqual([]);
          look.answers.me = null;
          await look.page.reload();
          await look.page.waitForLoadState("networkidle");
          expect(await look.page.locator("main form").count()).toBe(0);
        }, { colorScheme });
      } finally { await browser.close(); }
    });
    test("real Studio", () => withStudio(async (page, base) => {
      await page.goto(base + "/console/" + name + "?agent=default");
      await real(page);
    }));
  });
}

export const ok = (data: unknown, status = 200): { status: number; body: unknown } => ({ status, body: { ok: true, data } });
