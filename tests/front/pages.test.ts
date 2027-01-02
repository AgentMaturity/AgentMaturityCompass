import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { issueStartCode } from "../../src/auth/startCodes.js";
import { studio } from "./studio.js";

test("a page spends its one-time code before anything else asks the server", () => {
  expect(readFileSync("src/console/assets/api.js", "utf8").match(/^import .*$/m)?.[0]).toContain("./startCode.js");
});

// Integration contract for the incoming chat and Home pages. Never include the fragment in a failure.
if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") test("chat spends the fragment first, then Home uses the same limited sign-in", async () => {
  const { chromium } = await import("@playwright/test");
  const f = await studio();
  try {
    const browser = await chromium.launch({ executablePath: process.env.AMC_TEST_BROWSER_EXECUTABLE });
    try {
      const page = await browser.newPage();
      const refused: string[] = [], calls: string[] = [];
      await page.route("**/*", route => new URL(route.request().url()).origin === f.base ? route.continue() : route.abort());
      page.on("response", response => {
        const path = new URL(response.url()).pathname;
        if ([401,403].includes(response.status())) refused.push(path);
        if (path.startsWith("/api/") || path.startsWith("/auth/")) calls.push(path);
      });
      const code = await issueStartCode(f.workspace, "chat");
      const loaded = await page.goto(f.base + "/console/chat#start=" + code).catch(() => null);
      expect(loaded?.ok()).toBe(true);
      await page.getByText("Keep my work", {exact:false}).first().waitFor({timeout:10000});
      expect(new URL(page.url()).hash.length).toBe(0);
      expect(calls[0]).toBe("/auth/start");
      expect(calls.filter(path => path === "/auth/start")).toHaveLength(1);
      const me = await page.request.get(f.base + "/auth/me");
      expect((await me.json() as {thisComputer?:boolean}).thisComputer).toBe(true);
      await page.goto(f.base + "/console/home", {waitUntil:"networkidle"});
      expect(refused).toEqual([]);
    } finally { await browser.close(); }
  } finally { await f.close(); }
}, 150000);
