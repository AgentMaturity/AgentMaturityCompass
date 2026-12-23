import { expect, test } from "vitest";
import { states } from "./pageStates.js";
import { view } from "../../../src/console/assets/run/runs.js";
import { screen, ok } from "./runBrowser.js";
test("an empty day needs complete evidence and a useful next step", () => {
  const day = {marks:[],count:0,complete:true,from:1,to:86400001};
  const s = {...states()[0],day,tasks:{tasks:[]},sessions:{sessions:[]}};
  const empty = String(view(s));
  expect(empty).toContain("Nothing recorded today");
  expect(empty).toContain("Give it a job");
  expect(empty).toContain("./native-tasks?agent=agent0");
  expect(empty).not.toContain("Your runs");
  expect(String(view({...s,day:{...day,complete:false}}))).not.toContain("Nothing recorded today");
  const watched = {agentId:"agent0",hooks:[{provider:"codex",controlVerified:false}]};
  expect(String(view({...s,inventory:{agents:[watched]}}))).not.toContain("How to start watching");
  const watching = {...s,inventory:{lastSeenKnown:true,agents:[{...watched,lastSeenTs:null}]}};
  const first = String(view(watching));
  expect(first).toContain("Nothing recorded yet from Codex. Ask it something in its folder.");
  expect(first).toContain("How to start watching");
  expect(first).not.toContain("Another program");
  const seen = {...watching,day:{...day,count:2,marks:[{ts:1},{ts:day.to}],last:day.to,strengths:["seen"]}};
  const page = String(view({...seen, records:{ records:[
    { agentId:"agent0", id:"first",at:1,activity:true,sentence:"Tool called.",strength:"seen" },
    { agentId:"agent0", id:"second",at:2,activity:false,sentence:"AMC started.",strength:"told" }
  ]}}));
  expect(page).toContain("Tool called.");
  expect(page).not.toContain("AMC started.");
  expect(page).toContain("2 records in the last 24 hours. The last one at");
  expect(page).toContain("Recorded by AMC");
  expect(page).not.toMatch(/How to start watching|Another program/);
  expect(String(view({...seen,day:{...seen.day,strengths:["seen","told"]}}))).toContain("Another program said so");
  const rows = {...s,day:{...day,count:1,marks:[{ts:1000}]},sessions:{sessions:[{agentId:"agent0",sessionId:"abc"}]}};
  expect(String(view(rows))).toContain("Recorded sessions");
  expect(String(view(rows))).toContain("abc");
  expect(String(view({...rows,source:"mine"}))).not.toContain("abc");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("agent-runs", async ({ page, answers, console: base }) => {
  const fallback = answers.instead;
  const task = { taskId:"a".repeat(64),agentId:"notes",provider:"stub",state:"closed",createdAt:10000,updatedAt:12000 };
  let empty = true;
  answers.instead = (url,m) => {
    if (url.endsWith("/day")) return ok({complete:true,count:0,first:null,last:null,marks:[]});
    if (url.endsWith("/evidence/sessions")) return ok({sessions:empty ? [] :
      [{sessionId:"s1",agentId:"notes",sealed:true,startedAt:10000}],nextCursor:null});
    if (empty && url.endsWith("/native-tasks")) return ok({tasks:[]});
    if (url.endsWith("/native-tasks")) return ok({tasks:[task,{...task,taskId:"b".repeat(64),state:"failed"}]});
    if (url.endsWith(task.taskId)) return ok({task,events:[{kind:"user",text:"<b>notes"}],truncated:false});
    if (url.endsWith("/timeline")) return ok({taskId:task.taskId,events:[{type:"session/open",ts:10000},{type:"tool/call",ts:11000}]});
    return fallback?.(url,m) || false;
  };
  await page.goto(base + "/agent-runs?agent=notes");
  await page.getByText("Give it a job").waitFor();
  const gap = await page.evaluate(() => document.querySelector(".r-night")!.getBoundingClientRect().top -
    document.querySelector(".r-lead")!.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(23);
  empty = false;
  await page.reload();
  await page.getByRole("button",{name:"Recorded sessions"}).click();
  await page.getByRole("button",{name:/Sealed.*s1/}).waitFor();
  await page.getByRole("button",{name:"Your runs"}).click();
  await page.getByRole("button",{name:/Chat.*closed/}).click();
  await page.locator("#walk").press("End");
  expect(await page.locator(".r-act").innerText()).toContain("Step 2 of 2");
  await page.getByText("One step back").click();
  await page.getByText("Step 1 of 2").waitFor();
  await page.getByText("Failed",{exact:true}).click();
  expect(await page.locator(".r-pick").count()).toBe(1);
  const last = Date.now();
  answers.instead = (url,m) => {
    if (url.endsWith("/fleet/inventory")) return ok({lastSeenKnown:true,unregistered:[], agents:[
      {agentId:"notes", registered:true, lastSeenTs:last, hooks:[{provider:"codex",state:"installed",controlVerified:false}]}]});
    if (url.endsWith("/day")) return ok({complete:true,count:1,first:last,last,marks:[{ts:last}],strengths:["told"]});
    if (url.endsWith("/evidence/sessions")) return ok({sessions:[],nextCursor:null});
    if (url.endsWith("/native-tasks")) return ok({tasks:[]});
    return fallback?.(url,m) || false;
  };
  await page.reload();
  const label = page.locator(".r-last");
  await label.waitFor();
  for (const width of [1440,720]) {
    await page.setViewportSize({width,height:900});
    expect(await label.evaluate(el => {
      const box = el.getBoundingClientRect(), line = el.parentElement!.getBoundingClientRect();
      return box.left >= line.left - 1 && box.right <= line.right + 1 && box.height < 64;
    })).toBe(true);
    expect(await page.locator(".r-lead .go").innerText()).toContain("Open Evidence");
  }
}, async page => {
  await page.getByText("Open Evidence").click();
  await page.waitForURL("**/evidence?agent=default");
});
