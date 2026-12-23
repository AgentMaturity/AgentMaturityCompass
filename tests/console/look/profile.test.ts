import { expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { screen, press, data } from "./selfBrowser.js";

test("the profile uses the frame", () => {
  expect(readFileSync("src/console/pages/profile.html", "utf8")).toContain("./assets/profile.js");
});

screen("profile", ".y-badge", () => ({
  instead: path => path === "/api/v1/native-tasks/options" && data({ providers: [
    { id: "anthropic", local: false, credential: { configured: true, ref: "anthropic", source: "file" }, model: "required" }
  ] })
}), async ({ page }) => {
  await page.getByText("Anthropic", { exact: true }).waitFor();
  await press(page, "How to change it");
  await page.getByText("amc user password owner", { exact: true }).first().waitFor({ state: "attached" });
  await page.keyboard.press("Escape");
  await press(page, "How to use another phone");
  await page.getByText(/The old phone stops working/).waitFor();
  await press(page, "Sign out now");
  await page.waitForURL(/\/login$/);
}, async page => {
  await press(page, "Sign this one out");
  await page.waitForURL(/\/login/);
  expect((await page.request.get(new URL("/auth/me", page.url()).href)).status()).toBe(401);
});
