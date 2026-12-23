import { expect } from "vitest";
import { screen, ok } from "./runBrowser.js";
screen("agent-rules", async ({ page, answers, console: base }) => {
  const fallback = answers.instead;
  answers.instead = (url,m) => url.endsWith("/outcomes") ? ok({ agentId:"notes", policy:"signed",
    outcomes:[{actionClass:"WRITE_LOW",outcome:"asks a person",reasons:["Review <b>"]}] }) : fallback?.(url,m) || false;
  await page.goto(base + "/agent-rules?agent=notes");
  await page.getByText("Show the reasons").click();
  expect(await page.getByText("Review <b>").isVisible()).toBe(true);
  await page.getByText("AMC cannot say yet what happens after a yes.").waitFor();
}, async page => {
  await page.locator("main .btn.go").click();
  await page.waitForURL("**/house-rules");
});
