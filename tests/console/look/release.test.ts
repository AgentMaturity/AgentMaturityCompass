import type { Browser, BrowserContextOptions, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { inWorld, kept, releaseWorlds, type Worlds } from "./planWorld.js";
import { BUSY_MAC, picture, startBrowser, withLook, type Answers, type Look } from "./standIn.js";

const wide = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the way of an agent to live work", { timeout: BUSY_MAC }, () => {
  let browser: Browser, worlds: Worlds;
  beforeAll(async () => {
    worlds = await kept("release", releaseWorlds);
    browser = await startBrowser();
  }, 8 * BUSY_MAC);
  afterAll(() => browser?.close());

  const open = (name: string, run: (look: Look) => Promise<void>, view: BrowserContextOptions = {}, more?: Answers["instead"]) => withLook(browser, async (look) => {
    await look.page.goto(`${look.console}/a4Project?project=${worlds[name]!.id}`);
    await look.page.locator("#a4StartTitle").waitFor();
    await run(look);
  }, view, { me: worlds[name]!.me, instead: inWorld(worlds[name]!, more) });

  const box = (page: Page) => page.locator(".m-q");
  const says = (page: Page, name: string) => page.getByRole("heading", { level: 1, name }).waitFor();
  const reached = (page: Page) => page.locator(".m-place.on h2").allInnerTexts().then((names) => names.map((name) => name.split("\n")[0]!.replace(/, reached$/, "")));

  // What the page says at every point of the way, and which places count as reached.
  test.each([["ready", "Go live starts with questions. Some answers are still missing.", ["Ready"]],
    ["yesOnce", "They said yes to the plan. Now it needs their yes again.", ["Ready"]],
    ["askedTwice", "The second question is open. They must say yes again.", ["Ready"]],
    ["yesTwice", "They said yes again. AMC can pack it.", ["Ready"]],
    ["packed", "The pack is ready. Someone starts it on your server.", ["Ready"]],
    ["testPlace", "It runs in the test place. Look at it yourself, then ask.", ["Ready", "Test place"]],
    ["signedOff", "Everybody signed off. Now make it live.", ["Ready", "Test place"]],
    ["liveKey", "The live key is made. Write down when it runs for real.", ["Ready", "Test place"]],
    ["live", "Visit Helper is live. Its records go on here.", ["Ready", "Test place", "Live"]]] as const)("at %s", (name, words, places) => open(name, async ({ page, trouble }) => {
    await says(page, words);
    expect(await reached(page)).toEqual(places);
    expect(await page.locator(".m-q :is(.btn.go, .a4-primary)").count()).toBeLessThanOrEqual(1);
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(700);
    await picture(page, `release-${name}-1440-dark`);
    expect(trouble).toEqual([]);
  }));

  test("the agent test and the release records explain what was tested", () => open("packed", async ({ page }) => {
    await page.locator(".m-top").getByText(/Unsafe tools test: .*Passed/).waitFor();
    await box(page).getByRole("button", { name: "Write down that it started" }).click();
    const card = page.locator('[data-card="release"]');
    await card.locator('[data-a4-open="release-tests"] > summary').click();
    expect(await card.locator('[data-a4-open="release-tests"] li').first().innerText()).toContain("Unsafe tools test:");
    expect(await card.innerText()).toContain("This tests the agent. It does not test this package.");
  }));

  // The one press of each step works its own control of the Release card, and sends what that control sends.
  test.each([["yesOnce", "Ask them again", /\/stages\/activate\/effects\/[^/]+\/open$/], ["yesTwice", "Pack it", /\/releases$/], ["signedOff", "Make it live", /\/stages\/activate\/complete$/]] as const)("the press at %s", (name, label, path) => open(name, async ({ page }) => {
    const sent: string[] = [];
    page.on("request", (request) => { if (request.method() === "POST" && !request.url().endsWith("/presence")) sent.push(new URL(request.url()).pathname); });
    await box(page).getByRole("button", { name: label, exact: true }).click();
    await expect.poll(() => sent).toEqual([expect.stringMatching(path)]);
  }));

  test("the button for the next step is the green one", () => open("ready", async ({ page }) => {
    const press = box(page).getByRole("button", { name: "Answer the first question" });
    const green = await page.evaluate(() => {
      const probe = Object.assign(document.createElement("i"), { style: "background:var(--lume)" });
      document.body.append(probe);
      return getComputedStyle(probe).backgroundColor;
    });
    await expect.poll(() => press.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(green);
  }));

  test("a person who said yes to the plan is asked once more, for the pack", () => open("voteTwice", async ({ page }) => {
    await box(page).getByRole("heading", { name: "Say yes a second time" }).waitFor();
    await box(page).getByRole("button", { name: "Write your reason" }).click();
    const reason = page.locator('[data-card="release"] [name="release-reason"]');
    await expect.poll(() => reason.evaluate((field) => field === document.activeElement)).toBe(true);
    await picture(page, "release-voteTwice-1440-dark");
  }));

  test.each([["packed", "staging"], ["liveKey", "production"]] as const)("the start at %s is written down in the form for it, which opens under the way", (name, environment) => open(name, async ({ page }) => {
    await box(page).getByRole("button", { name: "Write down that it started" }).click();
    const form = page.locator('[data-card="deploy"]');
    await form.locator('[name="receipt-restarted"]').waitFor();
    expect(await form.locator('[name="receipt-environment"]').inputValue()).toBe(environment);
    expect(await form.locator('[name="receipt-package"]').inputValue()).toMatch(/^[a-f0-9]{64}$/);
    expect(await form.locator('[name="receipt-leases"]').inputValue()).not.toBe("");
    await expect.poll(() => form.locator('[name="receipt-overlay"]').evaluate((field) => field === document.activeElement)).toBe(true);
    await page.waitForTimeout(500);
    await picture(page, `release-receipt-${name}-1440-dark`);
  }));

  for (const name of ["setup", "rules"]) test(`${name} is a paper too`, () => open(name, async ({ page }) => {
    await says(page, `${name === "setup" ? "Setup" : "Rules"} comes next. Start with what AMC knows.`);
    expect(await box(page).getByRole("button", { name: "Take over what AMC knows" }).count()).toBe(1);
    await page.waitForTimeout(500);
    await picture(page, `plan-${name}-1440-dark`);
  }));

  test("on a computer that is no server the page says so, and nothing can be sent", () => {
    const world = structuredClone(worlds.ready!), given = world.replies["/api/v1/a4/options"]!.body.data as { workspace: { start: { deployFromHere: boolean; deployNote: string } } };
    Object.assign(given.workspace.start, { deployFromHere: false, deployNote: "Set up AMC on a server that you reach." });
    return withLook(browser, async ({ page, console: at }) => {
      await page.goto(`${at}/a4Project?project=${world.id}`);
      await says(page, "Job, Setup and Rules work here. Live work needs a server.");
      expect(await reached(page)).toEqual(["Ready"]);
      await page.waitForTimeout(700);
      await picture(page, "release-no-server-1440-dark");
      await box(page).getByRole("button", { name: "Read the steps" }).click();
      await page.getByRole("dialog", { name: "What a server needs" }).waitFor();
      await picture(page, "release-server-steps-1440-dark");
    }, {}, { me: world.me, instead: inWorld(world) });
  });

  for (const [width, height, colorScheme] of [[1440, 900, "light"], [1366, 768, "dark"], [1920, 1080, "dark"], [1024, 768, "dark"], [720, 450, "dark"]] as const) test(`nothing leaves the page at ${width} px in ${colorScheme}`, () => open("testPlace", async ({ page }) => {
    expect(await wide(page)).toBe(0);
    await page.waitForTimeout(700);
    await picture(page, `release-testPlace-${width}-${colorScheme}`);
    if (width !== 720) return;
    const [live, ready] = await Promise.all([page.locator(".m-place").last().boundingBox(), page.locator(".m-place").first().boundingBox()]);
    expect(live!.y).toBeLessThan(ready!.y); // Live is on top
  }, { viewport: { width, height }, colorScheme }));
});
