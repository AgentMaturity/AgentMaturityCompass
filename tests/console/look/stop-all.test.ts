import { expect, test } from "vitest";
import { states } from "./pageStates.js";
import { view } from "../../../src/console/assets/run/stop.js";
import type { Page } from "@playwright/test";
import { ok, screen } from "./runBrowser.js";

async function halt(page: Page): Promise<void> {
  await page.locator(".halt-now").click();
  await page.getByRole("dialog").getByText("Do not stop them").click();
  await page.getByRole("button", { name: "This is a test" }).click();
  await page.locator(".halt-now").dblclick();
  await page.locator("#ended").waitFor();
  expect(await page.locator('form[data-act="open"] button').isDisabled()).toBe(true);
}
test("the last check, refresh and reports share one quiet line", () => {
  const s = {...states()[0],checked:1000};
  const page = String(view(s));
  const footer = page.match(/<div class="r-note">([\s\S]*?)<\/div>/)?.[1];
  expect(footer).toContain("Checked at");
  expect(footer).toContain("Look again");
  expect(footer).toContain("./incident");
  expect(page).toContain("<summary>All agents (1)");
  expect(String(view({...s,me:{userId:"local-demo",roles:["VIEWER"]},projects:null,projectsError:"DEMO_REFUSED"})))
    .not.toContain("could not check for projects");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("stop-all", async ({ page, answers, console: base }) => {
  const writes: string[] = [];
  let active = false;
  const kill = { v: 1, killId: "k", scope: { kind: "workspace", id: "workspace" }, mode: "stop_all",
    issuedTs: 1000, reason: "This is a test", issuedBy: "owner", signature: "signed", incidentId: null };
  answers.instead = (url, method) => {
    if (method !== "GET" && !(method === "POST" && url === "/auth/here")) writes.push(url);
    if (url.endsWith("/kill-switch/release")) { active = false; return ok({ release: true, killId: "k" },201); }
    if (url.endsWith("/kill-switch")) {
      if (method === "POST") { active = true; return ok(kill, 201); }
      return ok({ active, kills: active ? [kill] : [], ended: [], unverifiable: 0 });
    }
    if (url.endsWith("/incidents")) return ok({ incidents: [{ incidentId: "i", triggerId: "kill_switch:k" }] });
    if (url.endsWith("/oversight")) return ok({ decision: "CLOSED" },201);
    if (method === "PATCH" && url.includes("/incidents/")) return ok({ state: "RESOLVED" });
    return false;
  };
  // Let Studio receive each POST, then lose only its reply. Destroying the server socket can replay the request.
  await page.route("**/api/v1/runtime/kill-switch", async route => {
    if (route.request().method() !== "POST") return route.continue();
    expect(route.request().postDataJSON()).toEqual({ scope: kill.scope, mode: kill.mode, reason: kill.reason });
    await route.fetch({ maxRetries: 0 });
    await route.abort();
  });
  await page.route("**/fleet/inventory*", route => route.abort());
  await page.goto(base + "/stop-all");
  await halt(page);
  await page.locator("#ended").fill("Checked");
  await page.locator('form[data-act="open"] button').click();
  await page.locator("[data-result]").filter({ hasText: /Agents may work again/ }).waitFor();
  await page.locator("#live").filter({ hasText: /Agents may work again/ }).waitFor({ state: "attached" });
  expect(writes.map(p => p.split("/").pop())).toEqual(["kill-switch","oversight","release","i"]);
}, halt);
