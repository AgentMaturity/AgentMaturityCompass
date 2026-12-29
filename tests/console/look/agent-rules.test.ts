import { expect, test, vi } from "vitest";
import { states } from "./pageStates.js";
import { view } from "../../../src/console/assets/run/rules.js";
import { screen, ok } from "./runBrowser.js";
test("one summary and a compact table for simulated actions", () => {
  const kinds = ["READ_ONLY","WRITE_LOW","WRITE_HIGH","DEPLOY","SECURITY","FINANCIAL","NETWORK_EXTERNAL","DATA_EXPORT","IDENTITY"];
  const outcomes = kinds.map(actionClass => ({actionClass, outcome: actionClass === "READ_ONLY" ? "runs" : "dry run"}));
  const rules = {agentId:"agent0",policy:"signed",outcomes};
  const s = {...states()[0], rules};
  const page = String(view(s));
  expect(page).toContain("This agent may read. Everything else is only tried out.");
  expect(page).toContain("Read files");
  expect(page).toContain("Write a small change");
  expect(page.match(/AMC cannot say yet/g)).toHaveLength(1);
  expect(page.slice(0,page.indexOf("Dry run"))).not.toContain("after a yes");
  expect(page).toContain("<table");
  expect(page).not.toContain("Review working rules");
  expect(String(view({...s,rules:{...rules,canSwitchOn:true}}))).toContain("Review working rules");
  expect(String(view({...states()[7],rules}))).not.toContain("This agent may read.");
  for (const other of [states()[4],states()[7],{...s,me:{userId:"bootstrap-admin",roles:["OWNER"]}}])
    expect(String(view({...other,rules:{...rules,canSwitchOn:true}}))).not.toContain("Review working rules");
  expect(String(view({...s,rules:{...rules,outcomes:outcomes.slice(1)}}))).not.toContain("This agent may read.");
  const lanes = (last: string, rest: string) => String(view({...s,rules:{...rules,outcomes:kinds.map((actionClass,i) =>
    ({actionClass,outcome:i === 0 ? "runs" : i === kinds.length - 1 ? last : rest}))}}));
  expect(lanes("asks a person","asks a person")).toContain("This agent may read. It asks before anything else.");
  expect(lanes("blocked","asks a person")).toContain("This agent may read. Some steps need a yes. The rest is blocked.");
  expect(lanes("asks a person","dry run")).toContain("This agent may read. Some steps need a yes. The rest is only tried out.");
  expect(lanes("blocked","dry run")).toContain("This agent may read. Everything else is blocked or only tried out.");
  const unsaid = kinds.map((actionClass,i) => ({actionClass,outcome:i ? "dry run" : "runs",afterYes:"runs"}));
  expect(String(view({...s,rules:{...rules,outcomes:unsaid}}))).not.toContain("This agent may read.");
  for (const last of ["runs","unheard of"]) expect(lanes(last,"asks a person")).not.toContain("This agent may read.");
  const answered = outcomes.map(o => ({...o,afterYes:o.outcome === "runs" ? "runs" : "simulated",sentence:"Known"}));
  expect(String(view({...s,rules:{...rules,outcomes:answered}}))).not.toContain("AMC cannot say yet");
  const demo = {...s,me:{userId:"local-demo",roles:["VIEWER"]},projects:null};
  expect(String(view({...demo,projectsError:"DEMO_REFUSED"}))).not.toContain("could not read the projects");
  expect(String(view({...demo,projectsError:500}))).toContain("could not read the projects");
});

test("the rules for one agent show both sentences and the actual daily limits", () => {
  const own = { agentId:"agent0", state:"signed", kinds:[{ actionClass:"WRITE_LOW",
    house:{ outcome:"asks a person", sentence:"One person <checks>.", aDay:20 },
    agent:{ outcome:"blocked", sentence:"Never here.", aDay:0 } }] };
  const page = String(view({ ...states()[0], own }));
  expect(page).not.toContain("[object Object]");
  expect(page).toContain("One person &lt;checks&gt;.");
  expect(page).toContain("Never here.");
  expect(page).toContain("20 a day");
  expect(page).toContain("0 a day");
});

if (process.env.AMC_PUBLIC_TASK_BROWSER === "1") screen("agent-rules", async ({ page, answers, console: base }) => {
  const fallback = answers.instead;
  const digest = "a".repeat(64);
  let calls = 0;
  answers.instead = (url,m) => {
    if (url.endsWith("/outcomes")) return ok({ agentId:"notes", policy:"signed",canSwitchOn:true,
      outcomes:[{actionClass:"WRITE_LOW",outcome:"asks a person",reasons:["Review <b>"]},
        {actionClass:"DEPLOY",outcome:"dry run",reasons:["Review the release"]}] });
    if (url.endsWith("/policy/working-rules") && m === "POST") {
      calls++;
      return calls === 1 ? ok({signed:false,set:"working",digest,kinds:[],added:[],removed:[],openRequestsThatEnd:0,
        words:["Changes affect <b> every agent."]}) : {status:409,body:{ok:false,code:"RULES_CHANGED",error:"Changed"}};
    }
    return fallback?.(url,m) || false;
  };
  await page.goto(base + "/agent-rules?agent=notes");
  await page.getByText("Kinds of actions in the house rules").click();
  await page.getByText("Write a small change").click();
  expect(await page.getByText("Review <b>").isVisible()).toBe(true);
  await page.getByText("AMC cannot say yet what happens after a yes.").waitFor();
  const why = page.getByRole("button",{name:"Why · Release a version"});
  await why.click();
  await page.getByText("Review the release").waitFor();
  await why.click();
  expect(await page.getByText("Review the release").isVisible()).toBe(false);
  await page.getByText("Review working rules").click();
  await page.getByText("Changes affect <b> every agent.").waitFor();
  expect(calls).toBe(1);
  const request = page.waitForRequest(req => req.url().endsWith("/policy/working-rules"));
  await page.getByText("Sign and switch on").click();
  expect((await request).postDataJSON()).toEqual({set:"working",approve:digest});
  await page.locator("#main").getByText("It changed while you were reading. Open it again.").waitFor();
}, async page => {
  await page.locator('main a[href="./house-rules"]').click();
  await page.waitForURL("**/house-rules");
});

test.each(["#own", "", "#house"])("the link to an agent's own rules opens that section only for #own (%s)", hash => {
  const own = { agentId: "agent0", state: "signed", kinds: [{ actionClass: "READ_ONLY",
    house: { outcome: "runs" }, agent: { outcome: "blocked" } }] };
  vi.stubGlobal("location", { hash });
  try {
    const page = String(view({ ...states()[0], own }));
    const section = page.match(/<details id="own"[^>]*>/)?.[0];
    expect(section).toBeDefined();
    expect(section?.includes("open")).toBe(hash === "#own");
  } finally { vi.unstubAllGlobals(); }
});
