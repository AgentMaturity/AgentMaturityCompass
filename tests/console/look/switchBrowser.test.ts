import type { Browser, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { studioProject } from "../../a4/studioProject.js";
import { cleanupGovernanceFixtures } from "../../governor/governanceFixture.js";
import { inWorld, kept, signedRules, switchWorlds, type Worlds } from "./planWorld.js";
import { BUSY_MAC, pageIsThere, picture, startBrowser, withLook } from "./standIn.js";

pageIsThere("a4Project", "make");

async function throughPaper(page: Page, strict: boolean): Promise<void> {
  await page.locator('.m-q [data-act="m-switch"]').click();
  const box = page.locator("#pop .switch-on");
  await box.waitFor();
  expect(await box.getByRole("button", { name: "Not now" }).count()).toBe(strict ? 0 : 1);
  const next = () => box.locator('[data-act="switch-next"]').click();
  await next();
  await box.locator('[data-val="place:US"]').click();
  await next();
  for (const name of ["anthropic", "practice"]) expect(await box.locator("#sw-" + name).isChecked()).toBe(true);
  await box.locator('[data-val="anthropic:where:US"]').click();
  await next();
  await box.getByText("Is this right?").waitFor();
  expect(await box.innerText()).toContain("Anthropic");
  await box.getByRole("button", { name: "Back" }).click();
  expect(await box.locator('[data-val="anthropic:where:US"]').getAttribute("aria-pressed")).toBe("true");
  await next();
  expect(await box.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
}

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("switching on the workspace plan", { timeout: BUSY_MAC }, () => {
  let browser: Browser, worlds: Worlds;
  beforeAll(async () => {
    worlds = await kept("switch", switchWorlds);
    browser = await startBrowser();
  }, 6 * BUSY_MAC);
  afterAll(async () => {
    await browser?.close();
    cleanupGovernanceFixtures();
  });

  for (const name of ["optional", "strict", "approver", "agreed", "switched"]) for (const width of [720, 1440]) {
    test(`${name} at ${width}`, () => {
      const world = worlds[name]!;
      return withLook(browser, async ({ page, console: base }) => {
        await page.goto(`${base}/a4Project?project=${world.id}`);
        await page.locator("#a4StartTitle").waitFor();
        if (name === "optional" || name === "strict") await throughPaper(page, name === "strict");
        if (name === "approver") {
          const paper = page.locator(".m-q .switch-paper");
          await paper.waitFor();
          expect(await paper.innerText()).toContain("Anthropic");
          expect(await paper.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.m-q [name="engine-reason"]')!) &
            Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
        }
        if (name === "agreed") await page.locator(".m-q").getByText("Switch the rules on for every agent").waitFor();
        if (name === "switched") expect(await page.locator('[data-act="m-switch"]').count()).toBe(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        await picture(page, `switch-${name}-${width}`);
      }, { viewport: { width, height: 900 }, colorScheme: width === 720 ? "light" : "dark" },
      { me: world.me, instead: inWorld(world) });
    });
  }

  test("a real local owner signs exactly the paper, then opens the matching request", async () => {
    await studioProject(await signedRules(true), null, async (page, check) => {
      await throughPaper(page, true);
      const opened = page.waitForResponse(r => r.url().endsWith("/effects/a4.adapt.activate_plan/open"));
      await page.getByRole("button", { name: "I checked this. Save it and ask the others" }).click();
      check((await opened).status()).toBe(201);
      await check(page.locator("#pop")).toBeHidden();
      await page.goto(new URL("./house-rules", page.url()).href);
      await check(page.locator("#allowed-ais")).toContainText("Anthropic");
      await page.locator("#allowed-ais").getByRole("button", { name: "Change" }).click();
      await page.locator("#sw-anthropic").uncheck();
      await page.locator('#pop [data-act="switch-next"]').click();
      await page.getByRole("button", { name: "I checked this. Save it", exact: true }).click();
      await check(page.locator("#pop")).toContainText("Two people are deciding about these settings.");
    });
  }, 5 * BUSY_MAC);
});
