import { expect } from "vitest";
import { screen, ok } from "./runBrowser.js";
screen("agent-runs", async ({ page, answers, console: base }) => {
  const fallback = answers.instead;
  const task = { taskId:"a".repeat(64),agentId:"notes",provider:"stub",state:"closed",createdAt:10000,updatedAt:12000 };
  answers.instead = (url,m) => {
    if (url.endsWith("/native-tasks")) return ok({tasks:[task,{...task,taskId:"b".repeat(64),state:"failed"}]});
    if (url.endsWith(task.taskId)) return ok({task,events:[{kind:"user",text:"<b>notes"}],truncated:false});
    if (url.endsWith("/timeline")) return ok({taskId:task.taskId,events:[{type:"session/open",ts:10000},{type:"tool/call",ts:11000}]});
    return fallback?.(url,m) || false;
  };
  await page.goto(base + "/agent-runs?agent=notes");
  await page.getByRole("button",{name:/Chat.*closed/}).click();
  await page.locator("#walk").press("End");
  expect(await page.locator(".r-act").innerText()).toContain("Step 2 of 2");
  await page.getByText("One step back").click();
  await page.getByText("Step 1 of 2").waitFor();
  await page.getByText("Failed",{exact:true}).click();
  expect(await page.locator(".r-pick").count()).toBe(1);
}, async page => {
  await page.getByText("Open Evidence").click();
  await page.waitForURL("**/evidence?agent=default");
});
