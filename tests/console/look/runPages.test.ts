import { expect, test } from "vitest";
import { checkPage, states } from "./pageStates.js";
import * as rules from "../../../src/console/assets/run/rules.js";
import * as runs from "../../../src/console/assets/run/runs.js";
import * as tune from "../../../src/console/assets/run/tune.js";
import * as incident from "../../../src/console/assets/run/incident.js";
import { stopActs } from "../../../src/console/assets/agentPage/actions.js";

for (const screen of [rules, runs, tune, incident]) test(screen.title, () => {
  for (const s of states()) checkPage(String(screen.view(s)), { ...stopActs, ...screen.acts });
});

test("current outcomes are separate from what a yes would do", () => {
  const show = (row: object) => String(rules.view({ ...states()[0], rules: { policy:"signed", agentId:"agent0",
    outcomes:[{ actionClass:"WRITE_LOW", reasons:["<b>"], ...row }] } }));
  expect(show({ outcome: "asks a person" })).toContain("AMC cannot say yet what happens after a yes.");
  expect(show({ outcome: "dry run" })).toContain("Nothing changes.");
  expect(show({ outcome:"blocked" })).not.toContain(">Never<");
  expect(show({ outcome: "runs", afterYes: "refused", sentence: "A <b> refused." })).toContain("A &lt;b&gt; refused.");
});
import { gap, taskRows, verdict } from "../../../src/console/assets/run/facts.js";
test("own tests, third verdict, and clock boundaries", () => {
  expect(gap(100,100)).toContain("0 minutes");
  expect(gap(0,3660000)).toContain("1 hour 1 minute");
  expect(gap(101,100)).toContain("ahead");
  expect(gap(null,100)).toContain("unknown");
  expect(verdict("unavailable")).toBe("Not known");
  const row = { agentId:"agent0",state:"closed",trial:{},createdAt:2 };
  const s = {...states()[0],tasks:{tasks:[row,{...row,createdAt:1},{...row,agentId:"someone"}]}};
  expect(taskRows(s).map((t: {label:string}) => t.label)).toEqual(["Test run 2","Test run 1"]);
  checkPage(String(runs.view(s)), {...stopActs,...runs.acts});
  expect(runs.steps({actions:[{tool:"write",simulated:true,askedAt:0,answeredAt:41000}]} )[0].words).toContain("Only simulated · Waited 41 seconds");
});
test("practice tickets and comparisons leave missing results unknown", () => {
  const s = {...states()[0],cases:[{name:"<b>One",status:"passed",before:"failed"},{name:"Two",status:"unavailable"}]};
  const page = String(tune.view(s));
  expect(page).toContain("Now passed");
  expect(page).toContain("Not known");
  expect(page).toContain("&lt;b&gt;One");
  checkPage(page,{...stopActs,...tune.acts});
});
test("a signed review alone cannot close an open report", () => {
  const item = { incidentId:"i",agentId:"workspace",state:"OPEN",title:"<b>Report",reviews:[{decision:"CLOSED",rationale:"Checked"}]};
  const s = {...states()[0],report:item,reportId:"i"};
  const before = String(incident.view(s));
  checkPage(before,incident.acts);
  expect(before).toContain("Close the report");
  expect(before).toContain("&lt;b&gt;Report");
  expect(String(incident.view({...s,report:{...item,state:"RESOLVED"}}))).not.toContain("Close the report");
});

import { after } from "../../../src/console/assets/run/facts.js";
import { allowed } from "../../../src/console/assets/run/trials.js";

test("a yes alone never becomes proof of execution", () => {
  expect(after({ afterYes:"runs", happened:"allowed" })).toBe("AMC cannot say yet what happens after a yes.");
  expect(after({ happened:"simulated", sentence:"Nothing changed." })).toBe("Simulated · Nothing changed.");
});
test("trial previews require open work, its local owner and the current job", () => {
  const detail = { agentId:"agent0", stage:"aspire", createdByKey:"LOCAL_USER:one", projectId:"job" };
  const s = { ...states()[0], local:true, detail };
  expect(allowed(s,detail)).toBe("");
  for (const change of [{freeze:null},{kill:null},{local:false},{readOnly:true},{kill:{active:true}},{id:"elsewhere"}])
    expect(allowed({...s,...change},detail)).not.toBe("");
  expect(allowed(s,{...detail,hold:true})).not.toBe("");
  const view = String(tune.view({...s,projects:{projects:[detail]},choices:[{provider:"stub"}],
    previews:[{body:{provider:"stub"},preview:{systemPrompt:"Job",prompt:"Word <b>"}}]}));
  checkPage(view,{...stopActs,...tune.acts});
  expect(view).toContain("Word &lt;b&gt;");
});

import { boardRows, inShort } from "../../../src/console/assets/run/facts.js";

const toolOutcomes = [
  { actionClass: "READ_ONLY", outcome: "runs", afterYes: "runs", tools: ["fs.read"] },
  { actionClass: "WRITE_LOW", outcome: "asks a person", afterYes: "runs", tools: ["fs.write"] }
];

test("the rules board keeps the folder decision for tools named in Setup", () => {
  const board = (planned: string[] | null) => boardRows({ outcomes: toolOutcomes, planned });
  expect(board(null)).toMatchObject([{ lane: "own" }, { lane: "ask" }]);
  expect(board(["fs.read"])).toMatchObject([{ lane: "own" }, { lane: "never", noTool: true, afterYes: "refused" }]);
});

test("the summary calls an agent with no tools advice only", () => {
  expect(inShort(boardRows({ outcomes: toolOutcomes, planned: [] }))).toBe("This agent uses no tools. It gives advice only.");
  expect(inShort(boardRows({ outcomes: [], planned: [] }))).toBe("");
});
