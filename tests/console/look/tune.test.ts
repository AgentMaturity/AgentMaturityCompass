import { expect, test } from "vitest";
import { states } from "./pageStates.js";
import { view } from "../../../src/console/assets/run/tune.js";
import { screen } from "./runBrowser.js";
test("first test starts in the builder and six empty lamps claim no results", () => {
  const s = {...states()[0],tasks:{tasks:[]}};
  const page = String(view(s));
  expect(page.match(/class="r-lamp"/g)).toHaveLength(6);
  expect(page).toContain("No test yet");
  expect(page).toContain("Write the first test");
  expect(page).toContain('href="./a4?try=1"');
  expect(page).not.toContain("Your test runs");
  expect(String(view({...s,tasks:null}))).not.toContain("No test yet");
  const p = {projectId:"job",stage:"aspire",agentId:"agent0",createdByKey:"LOCAL_USER:one"};
  expect(String(view({...s,projects:{projects:[p]},detail:p,local:true}))).toContain("try=1&amp;project=job");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("tune", async ({page,answers,console:base}) => {
  const fallback = answers.instead;
  const cases = [{caseId:"one",title:"One form",baselineStatus:"failed",candidateStatus:"passed"},
    {caseId:"two",title:"Two forms",baselineStatus:"passed",candidateStatus:"unavailable"}];
  answers.instead = (url,m) => url === "/experiments/history" ? { status:200, body:{agentId:"notes",
    rows:[{name:"Forms",latestRun:{cases,counts:{cases:2,pairedCases:1}}}]} } : fallback?.(url,m) || false;
  await page.goto(base + "/tune?agent=notes");
  await page.getByText("Write the first test").waitFor();
  expect(await page.locator(".r-lamps .r-lamp").count()).toBe(6);
  await page.setViewportSize({width:1366,height:768});
  await page.waitForLoadState("networkidle");
  expect(await page.evaluate(() => document.querySelector(".sky")!.getBoundingClientRect().bottom >=
    document.querySelector(".world")!.getBoundingClientRect().bottom - 1)).toBe(true);
  await page.getByText("More tests and comparisons").click();
  await page.getByText("Compare cases").click();
  await page.getByText("Now passed").waitFor();
  await page.getByRole("button",{name:/Two forms/}).click();
  await page.locator(".r-sheets").getByText("Not known",{exact:true}).waitFor();
},async page => {
  await page.getByText("See the score").click();
  await page.waitForURL("**/agent?agent=default&tab=score");
});
