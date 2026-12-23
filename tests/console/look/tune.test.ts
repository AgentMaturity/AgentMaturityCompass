import { screen } from "./runBrowser.js";
screen("tune", async ({page,answers,console:base}) => {
  const fallback = answers.instead;
  const cases = [{caseId:"one",title:"One form",baselineStatus:"failed",candidateStatus:"passed"},
    {caseId:"two",title:"Two forms",baselineStatus:"passed",candidateStatus:"unavailable"}];
  answers.instead = (url,m) => url === "/experiments/history" ? { status:200, body:{agentId:"notes",
    rows:[{name:"Forms",latestRun:{cases,counts:{cases:2,pairedCases:1}}}]} } : fallback?.(url,m) || false;
  await page.goto(base + "/tune?agent=notes");
  await page.getByText("More tests and comparisons").click();
  await page.getByText("Compare cases").click();
  await page.getByText("Now passed").waitFor();
  await page.getByRole("button",{name:/Two forms/}).click();
  await page.locator(".r-sheets").getByText("Not known",{exact:true}).waitFor();
},async page => {
  await page.getByText("See the score").click();
  await page.waitForURL("**/agent?agent=default&tab=score");
});
