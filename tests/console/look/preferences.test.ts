import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { screen, press, ok, data } from "./selfBrowser.js";

test("the first paint respects both optional reductions", () => {
  const head = readFileSync("src/console/assets/pageTransition.js", "utf8");
  expect(head).toContain("amc-motion");
  expect(head).toContain("amc-glass");
});

screen("settings", ".y-win", () => ({
  instead(path) {
    if (path === "/api/v1/health") return ok({ version: "2.0", status: "ok", uptime: 1, dbStatus: "ok" });
    if (path === "/ops/backup/status") return ok({ lastBackupTs: null, backupAgeDays: null, warning: true, warningThresholdDays: 7 });
    if (path === "/api/v1/config/status") return data({ workspace: "clinic", vault: { unlocked: true }, fleet: { initialized: false } });
    if (path === "/api/v1/config/doctor") return data({ ok: true, checks: [{ id: "a", status: "WARN", message: "Check again" }], text: "Check again" });
    return false;
  }
}), async ({ page }) => {
  await page.getByText(/last 500 seals/).waitFor();
  for (const choice of ["Dark","Light","Auto"]) {
    await press(page, choice);
    expect(await page.locator(".y-side[aria-pressed=true]").innerText()).toContain(choice);
  }
  await press(page, "Pro");
  await page.getByText("clinic", { exact: true }).waitFor();
  for (const name of ["See-through panels", "Pictures may move"])
    await page.getByRole("group", { name }).getByRole("button", { name: "Off" }).click();
  await page.reload();
  await page.locator("html[data-solid][data-calm] .y-win").waitFor();
  await press(page, "How to make a copy");
  await page.getByRole("dialog").getByText(/export AMC_BACKUP/).waitFor();
  await page.keyboard.press("Escape");
  await press(page, "Check this AMC");
  await page.getByText("One check needs a look.").waitFor();
}, async page => {
  await press(page, "Check this AMC");
  await page.locator("[data-result]").waitFor();
  expect(await page.locator("[data-result]").innerText()).not.toContain("did not finish");
});
