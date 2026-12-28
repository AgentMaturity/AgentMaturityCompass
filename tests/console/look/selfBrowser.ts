import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

export const ok = (body: unknown) => ({ status: 200, body });
export const data = (value: unknown) => ok({ ok: true, data: value });
export const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();

export function screen(path: string, ready: string, setup: () => Partial<Answers>, exercise: (look: Look) => Promise<void>,
  real: (page: Page) => Promise<void>): void {
  if (process.env.AMC_PUBLIC_TASK_BROWSER !== "1") return;
  describe(path, { timeout: BUSY_MAC }, () => {
    let browser: Browser;
    beforeAll(async () => { browser = await startBrowser(); });
    afterAll(async () => { await browser.close(); });
    for (const colorScheme of ["dark", "light"] as const) {
      test(`${colorScheme} by keyboard and pointer`, () => withLook(browser, async look => {
        const { page } = look;
        await page.goto(`${look.console}/${path}`);
        await page.locator(ready).first().waitFor();
        for (const [width, height] of [[1440, 900], [1366, 768], [1920, 1080], [1024, 768], [720, 900]] as const) {
          await page.setViewportSize({ width, height });
          expect(await page.locator("main h1").count()).toBe(1);
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          if (width === 1440 || width === 720) await picture(page, `${path}-${colorScheme}-${width}`);
        }
        await page.setViewportSize({ width: 1440, height: 900 });
        await exercise(look);
        expect(look.trouble).toEqual([]);
      }, { colorScheme }, setup()));
    }
    test("signed out, then no answer", () => withLook(browser, async look => {
      const url = `${look.console}/${path}`;
      await look.page.goto(url);
      await look.page.getByText("You are signed out.", { exact: false }).first().waitFor();
      look.answers.instead = route => ["/auth/me", "/healthz"].includes(route) ? "gone" : false;
      await look.page.reload();
      await look.page.getByText("AMC is not running.").waitFor();
    }, {}, { me: null }));
    test("an approver has no account or limit controls", () => withLook(browser, async look => {
      const { page } = look;
      const asked: string[] = [];
      page.on("request", request => asked.push(new URL(request.url()).pathname));
      await page.goto(`${look.console}/${path}`);
      const selectors: Record<string, string> = {
        "ai-rules": ".i-rows", users: ".y-foot", "house-rules": ".y-text", settings: ".s-rows", profile: ".y-badge", toolbox: "#yFind"
      };
      await page.locator(selectors[path]!).first().waitFor();
      expect(asked.filter(route => ["/users", "/budgets", "/ops/backup/status"].includes(route))).toEqual([]);
      for (const act of ["invite", "add", "roles", "reset", "revoke", "limit", "setup", "measure"])
        expect(await page.locator(`main [data-act="${act}"]`).count()).toBe(0);
      if (path === "ai-rules") {
        await page.getByText("Only an owner can change them.").waitFor();
        expect(await page.locator('main [data-act="switch"]').count()).toBe(0);
      }
      if (path === "users") await page.getByText("An owner can see who is here.").waitFor();
      if (path === "house-rules") await page.locator('.y-pill[data-val="asks"]').waitFor();
    }, {}, { ...setup(), me: { userId: "reader", username: "reader", roles: ["APPROVER"] } }));
  });
  test(`${path} in Studio`, { timeout: BUSY_MAC }, async () => {
    const { withStudio } = await import("../withStudio.js");
    await withStudio(async (page, base) => {
      await page.goto(`${base}/console/${path}`);
      await page.locator(ready).first().waitFor();
      await real(page);
    });
  });
}
