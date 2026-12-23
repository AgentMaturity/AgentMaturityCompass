import { expect } from "vitest";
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
screen("stop-all", async ({ page, answers, console: base }) => {
  const writes: string[] = [];
  let active = false;
  const kill = { v: 1, killId: "k", scope: { kind: "workspace", id: "workspace" }, mode: "stop_all",
    issuedTs: 1000, reason: "This is a test", issuedBy: "owner", signature: "signed", incidentId: null };
  answers.instead = (url, method) => {
    if (method !== "GET") writes.push(url);
    if (url.endsWith("/kill-switch/release")) { active = false; return ok({ release: true, killId: "k" },201); }
    if (url.endsWith("/kill-switch")) {
      if (method === "POST") { active = true; return "gone"; }
      return ok({ active, kills: active ? [kill] : [], ended: [], unverifiable: 0 });
    }
    if (url.endsWith("/incidents")) return ok({ incidents: [{ incidentId: "i", triggerId: "kill_switch:k" }] });
    if (url.endsWith("/oversight")) return ok({ decision: "CLOSED" },201);
    if (method === "PATCH") return ok({ state: "RESOLVED" });
    return false;
  };
  await page.route("**/fleet/inventory*", route => route.abort());
  await page.goto(base + "/stop-all");
  await halt(page);
  await page.locator("#ended").fill("Checked");
  await page.locator('form[data-act="open"] button').click();
  await page.getByText(/Agents may work again/).waitFor();
  expect(writes.map(p => p.split("/").pop())).toEqual(["kill-switch","oversight","release","i"]);
}, halt);
