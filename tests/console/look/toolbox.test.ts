import { expect, test } from "vitest";
import { screen } from "./selfBrowser.js";
import { catalog } from "../../../src/console/assets/toolbox/facts.js";

test("every address in the book is a relative console link", () => {
  for (const item of catalog) {
    if (item.page === "native-tasks") expect(item.to).toBe("./chat?chat=new&folder=1");
    else expect(item.to).toMatch(/^\.\/[\w-]+(?:\.html)?$/);
  }
});
screen("toolbox", "#yFind", () => ({}), async ({ page }) => {
  await page.getByRole("button", { name: /Set limits/ }).click();
  await page.locator(".y-names").getByText("What needs a yes").waitFor();
  await page.locator("#yFind").fill("pine<b>apple");
  await page.getByRole("heading", { name: /Nothing is called/ }).waitFor();
  await page.locator("#yFind").fill("agent cost");
  expect(await page.locator(".y-names mark").count()).toBeGreaterThan(1);
  await page.keyboard.press("Enter");
  expect(await page.locator(".y-names a").first().evaluate(a => a === document.activeElement)).toBe(true);
  await page.setViewportSize({ width: 720, height: 900 });
  await page.getByRole("button", { name: "All parts" }).click();
  await page.getByRole("button", { name: /Compare teams/ }).click();
  await page.locator(".y-names").getByText("Two teams side by side").first().waitFor();
}, async page => {
  await page.fill("#yFind", "firewall");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/firewall$/);
});
