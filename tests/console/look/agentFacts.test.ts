import { expect, test } from "vitest";
import { answer, latestGate, nextStep, runButton, selected } from "../../../src/console/assets/agentPage/facts.js";
import { failure, stopActs } from "../../../src/console/assets/agentPage/actions.js";
import { compareText } from "../../../src/console/assets/agentPage/scoreFacts.js";
import { path, verifiedLayers } from "../../../src/console/assets/home/read.js";
import { states } from "./pageStates.js";

const project = { agentId: "agent0", projectId: "p&1", stage: "assemble", step: "proposed", revisionNo: 2 };
const base = { ...states()[0], projects: { projects: [project] } };

test("the current version decides the review and the stage decides which answers to fetch", () => {
  const revisions = { revisions: [{ stage: "aspire", revisionNo: 1 }, { stage: "assemble", revisionNo: 2 }] };
  expect(path("aspire", { ...base, revisions })).toBe("/api/v1/a4/projects/p%261/revisions/1");
  expect(path("assemble", { ...base, revisions })).toBe("/api/v1/a4/projects/p%261/revisions/2");
  expect(path("trials", { ...base, me: { roles: ["VIEWER"] } })).toBeFalsy();
  expect(path("counts", base)).toBeFalsy();
  expect(answer({ spec: { answers: [{ questionId: "providers", value: ["<b>", "two"] }] } }, "providers")).toBe("<b>, two");
  expect(answer(undefined, "agent")).toBe("");
  const row = selected(base), told = (value: string) => selected({ ...base, aspire: { spec: { answers: [{ questionId: "agent", value }] } } }).job;
  expect(told(`${row.name}: answer calls`)).toBe("answer calls");
  expect(told(row.name)).toBe(row.job);
  for (const [status, text] of [["DENIED", "a no"], ["EXPIRED", "ended"], ["CHANGES_REQUESTED", "changes"]]) {
    const gate = { ...project, status };
    const s = { ...base, gates: { gates: [gate] } };
    expect(nextStep(row, s)[0]).toContain(text);
    expect(latestGate({ gates: { gates: [{ ...gate, revisionNo: 1 }] } }, row)).toBe("");
    expect(latestGate({ gates: { gates: [{ ...gate, supersededBy: {} }] } }, row)).toBe("");
  }
});
test("an agent that works here leads to a chat with it, and a stop comes first", () => {
  const row = { ...selected(base), here: true };
  expect(nextStep(row, base)).toEqual(["It works here", expect.stringContaining("Chat"), "Open a chat with it", "./chat?agent=agent0&chat=new"]);
  expect(nextStep({ ...row, stopped: true }, base)[0]).toBe("Check what happened");
  expect(nextStep({ ...row, next: "Make a new version" }, base)[0]).toBe("Make a new version");
});
test("the owner can stop a registered agent and sees the scope before acting", () => {
  expect(selected(base).mayStop).toBe(true);
  for (const patch of [{ freeze: null }, { inventory: null }, { kill: null }, { writing: true }, { freeze: { active: true, incidentIds: ["integrity"] } }]) {
    expect(selected({ ...base, ...patch }).mayStop).toBe(false);
  }
  const frozen = { ...base, freeze: { active: true, incidentIds: ["incident_a", "incident_b", "kill-switch:tool"] } };
  expect(selected(frozen)).toMatchObject({ mayStop: false, mayLift: true, stopIds: ["incident_a", "incident_b"] });
  expect(selected({ ...frozen, me: { userId: "bootstrap-admin", roles: ["OWNER"] } }).mayLift).toBe(false);
  expect(selected({ ...base, me: { userId: "local-demo", roles: ["OWNER"] } }).score).toBe(false);
  expect(runButton({ host: true }, selected(base))).toContain("terminal");
  expect(runButton({ offline: true }, selected(base))).toContain("Wait");
  expect(failure({ status: 401 })).toContain("signed out");
  expect(failure({ status: 403, message: "authority changed" })).toContain("rights changed");
  expect(failure({ status: 429 })).toContain("busy");
  expect(failure({ status: 400, code: "FREEZE_REASON_REQUIRED" })).toContain("reason");
  expect(failure({})).toContain("did not answer");
  expect(stopActs).toHaveProperty("stopReason");
});
test("explain missing comparisons without leaking an earlier level", () => {
  expect(compareText({ kind: "scope" }, 2)).toContain("different");
  expect(compareText({ kind: "unavailable" }, null)).toContain("cannot check");
  expect(compareText({ kind: "withheld", previousLevel: 3 }, null)).toContain("Both scores");
});

test("layer details cannot supply a level for a different report, agent or average", () => {
  const row = { runId: "one", level: 3.5, evidenceStatus: "READY" };
  const report = { agentId: "agent0", runId: "one", evidenceReadiness: { claimEligible: true, status: "READY" },
    layerScores: [{ layerName: "Job", avgFinalLevel: 3 }, { layerName: "Tools", avgFinalLevel: 4 }] };
  expect(verifiedLayers(report, row, "agent0")).toEqual([{ name: "Job", level: 3 }, { name: "Tools", level: 4 }]);
  expect(verifiedLayers(report, row, "agent1")).toBeNull();
  expect(verifiedLayers(report, { ...row, level: 3 }, "agent0")).toBeNull();
  expect(verifiedLayers(report, { ...row, runId: "two" }, "agent0")).toBeNull();
  expect(verifiedLayers(report, { ...row, level: null }, "agent0")).toBeNull();
});

test.each([
  ["asked", "The questions are answered."], ["understood", "AMC understood you."], ["explained", "AMC understood you."],
  ["proposed", "The plan is ready. Nobody has been asked yet."], ["direction_approved", "The plan is agreed."],
  ["built", "Read what the AI wrote, then close the run."], ["reviewed", "The work is checked. Nobody has been asked to sign it off yet."],
  ["completion_approved", "The live key is made."]
])("the agent page explains the next step after %s", (step, words) => {
  const agent = { agentId: project.agentId, project: { ...project, step }, inbox: { step, gates: {} }, next: "Continue" };
  expect(nextStep(agent, { ...base, readiness: { selfApprovalAllowed: false } })[1]).toBe(words);
  expect(nextStep({ ...agent, here: true, next: "Make a new version" }, base).slice(0, 3))
    .toEqual(["Make a new version", "A rule or a file has changed.", "Open the plan"]);
});
