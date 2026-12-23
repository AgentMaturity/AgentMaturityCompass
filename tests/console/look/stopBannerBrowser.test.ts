import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { withStudio } from "../withStudio.js";

test("every page draws the band about stops", () => {
  expect(readFileSync("src/console/assets/look/frame.js", "utf8")).toContain("./stops.js");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") {
  test("a real agent stop shows on an expert page and on Chat, including at 200 percent zoom", () =>
    withStudio(async (page, base) => {
      const reason = "Review expenses <b>today</b>";
      const stop = await page.request.post(base + "/api/v1/fleet/freeze", { data: { agentId: "default", reason } });
      expect(stop.status()).toBe(201);
      for (const width of [1440, 720]) {
        await page.setViewportSize({ width, height: 900 });
        for (const path of ["firewall", "chat"]) {
          await page.goto(base + "/console/" + path);
          const band = page.locator(".stop-band");
          await band.getByText(reason, { exact: false }).or(band.filter({ hasText: reason })).first().waitFor();
          expect(await band.innerText()).toContain("owner");
          expect(await band.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
          expect(await band.locator("a").getAttribute("href")).toBe("./stop-all");
        }
      }
    }), 120_000);
}
