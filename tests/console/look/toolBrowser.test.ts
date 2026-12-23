import type { Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, startBrowser, withLook } from "./standIn.js";
import { facts, names, tools, type Tool } from "./toolData.js";

const ready: Partial<Record<Tool, string>> = {
  ...Object.fromEntries(names.map(name => [name, "#app .card"])),
  ops: "#ready .table-wrap", trust: "#app .table-wrap", signatures: "#app .empty-state",
  budgets: "#budgetFields input", leases: "#leaseFields", industrypacks: ".station-tile",
  benchmarks: "#benchPubReqBtn", assurance: "#assuranceRunNow", audit: "#auditRefreshCache", standard: "#standardGenerateBtn"
};
test("each tool has a visible point at which the browser checks it", () => {
  expect(Object.keys(ready).sort()).toEqual([...names].sort());
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("All tools in the signed-in frame", { timeout: BUSY_MAC }, () => {
  let browser: Browser;
  beforeAll(async () => { browser = await startBrowser(); });
  afterAll(async () => { await browser.close(); });
  test.each(names)("%s fits the window and keeps its controls reachable", async name => {
    await withLook(browser, async ({ page, console: base, trouble }) => {
      await page.goto(base + "/" + (name === "score" ? "score.html" : name));
      await page.locator(ready[name]!).first().waitFor();
      expect(await page.locator("h1").count()).toBe(1);
      expect(await page.locator(".nav [data-place]").count()).toBe(6);
      expect(await page.locator(".back").getAttribute("href")).toBe("./toolbox");
      expect(await page.locator(".page form[aria-label=Agent]").count()).toBeLessThanOrEqual(1);
      expect(await page.locator(".page .row").evaluateAll(rows => rows.every(row =>
        row.querySelectorAll(":scope > .go").length <= 1))).toBe(true);
      expect(await page.locator("#status").innerText()).not.toContain("Signed in as");
      expect(await page.locator(".empty-state thead:visible").count()).toBe(0);
      expect(await page.locator(".page [placeholder]").evaluateAll(fields => fields.filter(field =>
        !(field as HTMLInputElement).labels?.[0]?.textContent?.trim()).map(field => field.id))).toEqual([]);
      if (name === "runtime") {
        await page.locator(".project-trace-entry").waitFor();
        const gap = await page.locator(".project-trace-entry").evaluate(link =>
          link.getBoundingClientRect().left - link.previousElementSibling!.getBoundingClientRect().right);
        expect(gap).toBeCloseTo(14, 0);
      }
      for (const colorScheme of ["light", "dark"] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        for (const width of [1920, 1440, 1366, 1024, 720]) {
          await page.setViewportSize({ width, height: 900 });
          const issues = await page.evaluate(() => {
            const bad: string[] = [];
            if (document.documentElement.scrollWidth > innerWidth + 1) bad.push("page overflow");
            for (const el of document.querySelectorAll<HTMLElement>(".page .card, .page .table-wrap, .page .btn, .page summary")) {
              const rect = el.getBoundingClientRect();
              if (!rect.height) continue;
              if (rect.left < -1 || rect.right > innerWidth + 1) bad.push(el.className);
              if (el.matches(".btn, summary") && rect.height < 44) bad.push("small " + el.textContent);
              if (el.matches(".card") && parseFloat(getComputedStyle(el).paddingLeft) < 28) bad.push("padding");
            }
            return bad;
          });
          expect(issues, name + " " + colorScheme + " " + width).toEqual([]);
        }
      }
      await page.locator(".back").focus();
      await page.keyboard.press("Tab");
      expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible"))).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event("amc-session-ended")));
      expect(await page.locator("#app").count()).toBe(0);
      expect(await page.locator("#shellNotice").innerText()).toContain("signed out");
      expect(trouble.filter(line => !line.includes("blocked by Playwright"))).toEqual([]);
    }, {}, { instead: path => {
      const key = path.split("?")[0]!;
      if (key in facts) return { status: 200, body: facts[key] };
      return tools[name].some(url => url.split("?")[0] === key) ? { status: 200, body: {} } : false;
    } });
  });

  test("a target change keeps the unseen levels, and setting every level includes them", async () => {
    const targets = Object.fromEntries(Array.from({ length: 51 }, (_, i) => ["q" + String(i).padStart(2, "0"), 3]));
    await withLook(browser, async ({ page, console: base }) => {
      await page.goto(base + "/equalizer");
      const sliders = page.getByRole("slider");
      await sliders.first().waitFor();
      expect(await sliders.count()).toBe(25);
      await sliders.first().press("ArrowRight");
      await page.getByRole("button", { name: "Show more" }).click();
      expect(await sliders.count()).toBe(50);
      await page.fill("#targetsReason", "Review the current levels");
      const save = async () => {
        const sent = page.waitForRequest(request => request.url().endsWith("/mechanic/targets/apply"));
        await page.locator("#targetsApplyBtn").click();
        return (await sent).postDataJSON().targets.mechanicTargets.targets;
      };
      expect(await save()).toEqual({ ...targets, q00: 4 });
      await page.locator("#targetsExcellenceBtn").click();
      expect(await save()).toEqual(Object.fromEntries(Object.keys(targets).map(id => [id, 5])));
      await page.getByRole("button", { name: "Show more" }).click();
      expect(await sliders.last().inputValue()).toBe("5");
      expect(await page.getByRole("button", { name: "Show more" }).count()).toBe(0);
    }, { viewport: { width: 720, height: 900 } }, { instead: path => {
      if (path === "/mechanic/targets") return { status: 200, body: { targets: { mechanicTargets: { targets } } } };
      if (path === "/mechanic/targets/apply") return { status: 200, body: { ok: true } };
      return path in facts ? { status: 200, body: facts[path] } : false;
    } });
  });

  test("Studio opens Maintenance and shows the retention preview without deleting records", async () => {
    await withStudio(async (page, base) => {
      await page.goto(base + "/console/ops");
      await page.locator("#retention-dry").click();
      await page.locator("#out .status-ok").waitFor();
      expect(await page.locator("#out").innerText()).toContain("nothing was removed");
      await page.locator(".back").click();
      await page.waitForURL("**/console/toolbox");
    });
  });
});
