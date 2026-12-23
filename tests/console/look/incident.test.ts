import { expect } from "vitest";
import { screen, ok } from "./runBrowser.js";
screen("incident", async ({page,answers,console:base}) => {
  const fallback = answers.instead;
  const item = {incidentId:"i",agentId:"notes",title:"No records",createdTs:10000,state:"OPEN",transitions:[] as object[]};
  answers.instead = (url,m) => {
    if (url.endsWith("/incidents/i")) {
      if (m === "PATCH") {
        item.state = "RESOLVED";
        item.transitions.push({toState:"RESOLVED",reason:"Found it",ts:20000});
      }
      return ok(item);
    }
    if (url.endsWith("/clocks")) return ok({station:"health",incidentId:"i",clocks:[]});
    return fallback?.(url,m) || false;
  };
  await page.goto(base+"/incident?id=i");
  await page.getByText("Check possible dates").click();
  await page.getByText("I do not know").click();
  await page.getByText("AMC does not write this down.").waitFor();
  await page.getByText("Write down what you found").click();
  expect(await page.getByText("Close the report").isDisabled()).toBe(true);
  await page.locator("#finding").fill("Found it");
  await page.getByText("Close the report").click();
  await page.getByText("What you found",{exact:true}).waitFor();
},async page => {
  await page.locator("#headline").fill("Check a record");
  await page.locator("#description").fill("Example");
  await page.getByRole("button",{name:"Write a report"}).click();
  await page.locator("#finding").waitFor();
});
