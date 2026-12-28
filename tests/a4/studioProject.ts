/** Drive a signed-in local project against the built Studio, with its ordinary mutation checks. */
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page, expect as matcher } from "@playwright/test";
import { fixtureSessionCookie } from "../helpers/ownerFactor.js";
import type { Journey } from "./a4Journey.js";

export async function studioProject(journey: Journey, card: string | null, inspect: (page: Page, check: typeof matcher) => Promise<void>,
  login: "alice" | "bob" | "a4-owner" = "alice"): Promise<void> {
  const { chromium, webkit, expect: verify } = await import("@playwright/test");
  const built = await import(pathToFileURL(resolve("dist/studio/studioServer.js")).href) as typeof import("../../src/studio/studioServer.js");
  const { workspace } = journey.t;
  const web = process.env.AMC_SOURCE_WEBKIT === "1";
  const jump = card === "activation" ? "&stage=adapt" : "";
  const server = await built.startStudioApiServer({ workspace, host: "127.0.0.1", port: 0, token: randomUUID() });
  try {
    const browser = await (web ? webkit : chromium).launch({ headless: true });
    try {
      const cookie = await fixtureSessionCookie(workspace, server.url, login, `p235-${login.replace("a4-", "")}-password`);
      const page = await browser.newPage({ viewport: { width: web && process.env.AMC_DESKTOP_BROWSER !== "1" ? 320 : 1280, height: 800 }, serviceWorkers: "block" });
      page.setDefaultTimeout(15_000);
      await page.context().addCookies([{ name: "amc_session", value: cookie.slice(cookie.indexOf("=") + 1), url: server.url }]);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const detail = card ? "&card=" + encodeURIComponent(card) + jump : "";
      await page.goto(server.url + "/console/a4Project?project=" + encodeURIComponent(journey.p.projectId) + detail);
      await verify(page.locator(card ? `[data-card="${card}"]:not([data-m-approvals])` : ".a4-tools")).toBeVisible({ timeout: 15_000 });
      // The plan storage journeys sign here, including a password refusal before the accepted decision.
      let signed = 0, readings = 0;
      page.on("response", response => {
        const request = response.request();
        if (request.method() === "POST" && /\/approvals\/[^/]+\/(approve|deny)$/.test(response.url())
          && response.ok() && request.postDataJSON()?.esign) signed++;
      });
      page.on("request", request => {
        if (signed && new URL(request.url()).pathname === "/api/v1/console/waiting") readings++;
      });
      await page.evaluate(() => {
        document.body.dataset.decisionCount = "0";
        window.addEventListener("amc-requests-changed", () => {
          document.body.dataset.decisionCount = String(Number(document.body.dataset.decisionCount) + 1);
        });
      });
      await inspect(page, verify);
      if (signed > 0) {
        await verify(page.locator("body")).toHaveAttribute("data-decision-count", String(signed));
        await verify.poll(() => readings).toBeGreaterThanOrEqual(signed);
      }
      verify(errors).toEqual([]);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}
