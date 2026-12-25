import { expect, test } from "vitest";
import { states } from "./pageStates.js";
import { view } from "../../../src/console/assets/run/incident.js";
import { screen, ok } from "./runBrowser.js";
test("an incident keeps the server values behind plain labels", () => {
  const page = String(view({...states()[0],severity:"HIGH",list:{incidents:[]}}));
  expect(page).toMatch(/value="workspace"[^>]*>All of AMC/);
  expect(page).toContain("A little");
  expect(page).toContain("Medium");
  expect(page).toContain("Very");
  expect(page).toContain('name="severity" value="HIGH"');
  expect(page).toContain("Who must know");
  expect(page).toContain("By when");
  expect(page).not.toContain('select name="severity"');
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("incident", async ({page,answers,console:base}) => {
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
  await page.goto(base+"/incident");
  await page.locator("#headline").fill("Missing record");
  await page.locator("#forAgent").selectOption("notes");
  await page.getByRole("button",{name:"Very",exact:true}).click();
  expect(await page.locator("#severity").inputValue()).toBe("HIGH");
  expect(await page.locator("#forAgent").inputValue()).toBe("notes");
  expect(await page.locator("#headline").inputValue()).toBe("Missing record");
  await page.goto(base+"/incident?id=i");
  await page.getByRole("button", { name: "Check possible dates", exact: true }).click();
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
