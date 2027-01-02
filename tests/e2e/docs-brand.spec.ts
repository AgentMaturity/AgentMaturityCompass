import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "./fixtures.js";

const here = dirname(fileURLToPath(import.meta.url));
const websiteDirectory = resolve(here, "../../website");
const docsUrl = `file://${resolve(websiteDirectory, "docs/index.html")}`;
const standaloneDocs = [
  "getting-started.html",
  "cli.html",
  "adapters.html",
  "compliance.html",
  "methodology.html"
];

test.describe("AMC Docs brand shell", () => {
  test("renders the curated Docs home at desktop width", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(docsUrl);

    await expect(page.locator(".o-home .word")).toHaveAttribute("aria-label", "AMC");
    await expect(page.locator(".o-foot .small")).toContainText("Evidence over claims.");
    await expect(page.locator("#sidebar-nav [data-doc='START_HERE']")).toHaveText("Start with AMC");
    await expect(page.locator(".sidebar-section summary")).toHaveText([
      /^Start \d+$/, /^Chat \d+$/, /^Work in a folder \d+$/, /^Connect AIs and tools \d+$/, /^Give rules \d+$/,
      /^Build an agent \d+$/, /^Show an auditor \d+$/, /^Run AMC for a firm \d+$/, /^Everything else \d+$/
    ]);
    await expect(page.locator(".sidebar-section summary").first()).toHaveCSS("border-top-width", "0px");
    await expect(page.locator("#o-start h1")).toHaveText("What do you want to do?");
    await page.locator("#doc-content > details > summary").click();
    await expect(page.getByRole("heading", { name: "Evidence & Receipts" })).toBeVisible();
    await expect(page.getByText("OSS Adoption Roadmap", { exact: true })).toHaveCount(0);

    const layout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      topbarHeight: document.querySelector(".o-top")?.getBoundingClientRect().height,
      mainLeft: document.querySelector(".main")?.getBoundingClientRect().left,
      publicGuideCount: Number(document.querySelector(".stat-card .num")?.textContent || "0"),
      sidebarGuideIds: Array.from(document.querySelectorAll("#sidebar-nav [data-doc]"), link => link.getAttribute("data-doc")),
      firstCategoryCount: Number(document.querySelector(".sidebar-section .sidebar-count")?.textContent || "0")
    }));
    expect(layout.documentWidth).toBe(layout.viewportWidth);
    expect(layout.topbarHeight).toBe(76);
    expect(layout.mainLeft).toBeGreaterThan(254);
    expect(layout.publicGuideCount).toBeGreaterThan(0);
    expect(new Set(layout.sidebarGuideIds).size).toBe(layout.sidebarGuideIds.length);
    expect(layout.publicGuideCount).toBe(layout.sidebarGuideIds.length);
    expect(layout.firstCategoryCount).toBeLessThanOrEqual(10);

    await page.screenshot({ path: testInfo.outputPath("amc-docs-desktop.png"), fullPage: true });
  });

  test("the guide menu stays reachable at 200 percent zoom on a 1440 pixel display", async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 450 });
    await page.goto(docsUrl);
    await page.locator("#menu-toggle").click();
    const group = page.locator(".sidebar-section").filter({ hasText: "Everything else" });
    await group.locator("summary").click();
    await expect(group.locator("[data-doc]").first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(720);
  });

  test("the missing page gives its heading room at desktop and zoom widths", async ({ page }) => {
    await page.route("https://amc.invalid/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/404.html" || path === "/brand.css" || /^\/look\/[a-z-]+\.css$/.test(path)) {
        return route.fulfill({ path: resolve(websiteDirectory, "." + path) });
      }
      return route.abort();
    });
    await page.goto("https://amc.invalid/404.html");
    for (const width of [1440, 720]) {
      await page.setViewportSize({ width, height: 900 });
      const gap = await page.locator("main h1").evaluate(h => h.nextElementSibling!.getBoundingClientRect().top - h.getBoundingClientRect().bottom);
      expect(gap).toBeGreaterThanOrEqual(14);
    }
  });

  test("keeps install commands and the sidebar usable on mobile", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(docsUrl);

    const menu = page.locator("#menu-toggle");
    await expect(menu).toBeVisible();
    await expect(page.locator("#sidebar")).not.toHaveClass(/open/);
    await menu.click();
    await expect(page.locator("#sidebar")).toHaveClass(/open/);
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await menu.click();
    await expect(page.locator("#sidebar")).not.toHaveClass(/open/);
    await expect(menu).toHaveAttribute("aria-expanded", "false");

    await page.locator("#doc-content > details > summary").click();
    const layout = await page.evaluate(() => ({
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      commands: Array.from(document.querySelectorAll<HTMLElement>(".welcome-command")).map(command => ({
        text: command.textContent?.trim() ?? "",
        clientWidth: command.clientWidth,
        scrollWidth: command.scrollWidth
      }))
    }));
    expect(layout.documentWidth).toBe(layout.viewportWidth);
    // The source build's one-line installer; the by-hand build and the older installers are named in sentences, not as commands.
    expect(layout.commands.map(command => command.text)).toEqual([
      "$ curl -fsSL https://agentmaturity.co/install-source.sh | sh"
    ]);
    for (const command of layout.commands) {
      expect(command.scrollWidth).toBeLessThanOrEqual(command.clientWidth);
    }

    await page.screenshot({ path: testInfo.outputPath("amc-docs-mobile.png"), fullPage: false });
  });

  test("fails closed for operator planning routes and search", async ({ page }) => {
    // An internal or unknown guide is never rendered: the page says there is no such public guide.
    await page.goto(`${docsUrl}#OSS_ADOPTION_ROADMAP`);
    await expect(page.locator(".welcome h1")).toHaveText("No guide called “OSS_ADOPTION_ROADMAP”");
    await expect(page.locator(".doc-article")).toHaveCount(0);
    await expect(page.getByText("OSS Adoption Roadmap", { exact: true })).toHaveCount(0);

    const search = page.getByRole("combobox", { name: "Search documentation" });
    await search.fill("OSS Adoption Roadmap");
    await expect(page.locator("#search-results")).toContainText("No results found");
  });

  test("no word of a command lies under its Copy button", async ({ page }) => {
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      // The CLI page shows its commands in tables, without a button.
      for (const file of standaloneDocs.filter(name => name !== "cli.html")) {
        await page.goto(`file://${resolve(websiteDirectory, `docs/${file}`)}`);
        const buttons = page.locator("pre > .copy-btn");
        expect(await buttons.count(), file).toBeGreaterThan(0);
        const covered = await buttons.evaluateAll(all => all.filter(button => {
          const box = button.getBoundingClientRect();
          const words = document.createRange();
          words.selectNodeContents(button.parentElement!.querySelector("code")!);
          return [...words.getClientRects()].some(line => line.right > box.left && line.left < box.right && line.bottom > box.top && line.top < box.bottom);
        }).map(button => button.parentElement!.textContent));
        expect(covered, `${file} at ${width} px`).toEqual([]);
        // The name of the framework stands at the end of the command in a card.
        const cut = await page.locator(".card pre").evaluateAll(all => all.filter(box => box.scrollWidth > box.clientWidth).map(box => box.textContent));
        expect(cut, `${file} at ${width} px`).toEqual([]);
      }
    }
  });

  for (const file of standaloneDocs) {
    test(`${file} uses the shared AMC shell without mobile overflow`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`file://${resolve(websiteDirectory, `docs/${file}`)}`);

      await expect(page.locator(".o-home .word")).toHaveAttribute("aria-label", "AMC");
      await expect(page.locator(".o-home")).toHaveAttribute("href", "../");
      await expect(page.locator(".o-foot .small")).toContainText("Evidence over claims.");
      const layout = await page.evaluate(() => ({
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth
      }));
      expect(layout.documentWidth).toBe(layout.viewportWidth);
    });
  }
});
