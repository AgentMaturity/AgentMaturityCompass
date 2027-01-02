import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { describe, expect, test } from "vitest";
import { withStudio } from "../withStudio.js";
import { BUSY_MAC, picture } from "./standIn.js";

const FILE = "tests/fixtures/station/environment-v1.json";
const CODE = "AMC1-0a4644d0b9019b0076bc6fd57a3a8168df7272bf7c1c8dbab2edd4d5cdcf3fd2-f1230e80b6473d74b709ad78b4a5ad990f947465b23ee93836618e4715107546";

test("the checker inside AMC is the same page as the one that travels alone, with a way back", () => {
  const read = (name: string) => readFileSync(`dist/console/assets/${name}`, "utf8").split("<script")[0]!.replace(/<meta http-equiv[^>]*>/, "");
  expect(read("desktop-check.html").replace(/\n<p><a href="\.\.\/">Back to AMC<\/a><\/p>/, "")).toBe(read("check-evidence.html"));
});

/** Evidence, one record and a case file in the real Studio, with its own records, its own seal and its own refusals. */
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") describe("the pages of Evidence in the real Studio", { timeout: BUSY_MAC * 2 }, () => {
  const watch = (page: Page): string[] => {
    const trouble: string[] = [];
    // Chromium says this when a page with a cross-fade leads to one without (tests/console/pageTransition.test.ts).
    page.on("pageerror", (error) => { if (error.message !== "Transition was skipped") trouble.push(`error: ${error.message}`); });
    page.on("response", (response) => { if (response.status() >= 400) trouble.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    return trouble;
  };

  test("a new workspace: the list, one record with its check, and every closer list in Pro", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => localStorage.setItem("amc-depth", "pro"));
    await page.goto(`${base}/console/evidence`);
    await page.getByRole("heading", { level: 1, name: "AMC wrote down what you did." }).waitFor();
    await page.getByText("No case file yet.").waitFor();
    await page.locator(".e-row").first().waitFor();
    for (const group of await page.locator(".e-groups details").all()) {
      await group.locator("summary").first().click();
      await expect.poll(() => group.innerText(), { timeout: 20_000 }).not.toContain("One moment.");
      expect(await group.locator("[role=alert]").allInnerTexts(), await group.locator("summary").first().innerText()).toEqual([]);
    }
    await picture(page, "studio-evidence");
    await page.locator(".e-row").first().click();
    await page.getByRole("heading", { name: "What it says" }).waitFor();
    await page.getByRole("button", { name: "Check it again" }).click();
    await expect.poll(() => page.locator("[data-result]").innerText()).toMatch(/Everything fits|fits/);
    await picture(page, "studio-record");
    expect(trouble).toEqual([]);
  }));

  test("a case file: looked at, made, checked, and then a folder in the drawer", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/evidence`);
    await page.getByRole("link", { name: "Make a case file" }).click();
    await page.getByRole("button", { name: "Read the papers" }).click();
    await page.getByRole("heading", { name: "In this file" }).waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Read the 7 papers" }).click();
    for (let i = 0; i < 7; i++) await page.getByRole("button", { name: "Next paper" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
    await page.getByLabel("I read what goes out").check();
    await page.getByRole("button", { name: "Make the file" }).click();
    await page.locator("#main").getByText("Now send two things.").waitFor({ timeout: 60_000 });
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Save the file" }).click();
    expect((await download).suggestedFilename()).toMatch(/\.amcaudit$/);
    await page.getByRole("button", { name: "Check it again" }).click();
    await page.locator("#main").getByText("Nothing changed since it was sealed.").waitFor({ timeout: 60_000 });
    await picture(page, "studio-casefile");
    await page.getByRole("link", { name: "Evidence" }).first().click();
    await page.locator(".e-folder").first().waitFor();
    expect(await page.locator(".e-folder").innerText()).toContain("Sealed today");
    expect(trouble.filter((line) => !/^422 .*verify$/.test(line))).toEqual([]);
  }));

  test("Check a file opens inside AMC, under the rules of its server, and leads back", () => withStudio(async (page, base) => {
    const trouble = watch(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${base}/console/evidence`);
    await page.getByRole("link", { name: "Check a file" }).click();
    await page.getByLabel("Evidence file").setInputFiles(FILE);
    await page.getByLabel("Run check code").fill(CODE);
    await page.getByRole("button", { name: "Check the file" }).click();
    await page.getByRole("status").getByText("The file and the code fit.").waitFor();
    expect(await page.locator("#check").evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgb(74, 239, 121)");
    await picture(page, "studio-checker");
    expect(trouble).toEqual([]);
    await page.getByRole("link", { name: "Back to AMC" }).click();
    await page.getByRole("link", { name: "Evidence" }).first().waitFor(); // a page of AMC with its bar, for whoever came here from the Finder
    expect(new URL(page.url()).pathname).toMatch(/^\/console\/(home|chat)?$/);
  }));
});
