import { expect, test } from "vitest";
import { agents, progress } from "../../../src/console/assets/agents/facts.js";
const stages = ["aspire", "assemble", "adapt", "activate"];
const steps = ["asked", "understood", "explained", "proposed", "direction_approved", "built", "reviewed", "completion_approved"];
test("all 32 completed steps, including the start of each quarter", () => {
  let n = 0;
  for (const stage of stages) {
    expect(progress({ stage, step: "asked" }, { blockers: [{ id: "ask_complete" }] })).toBe(n);
    for (const step of steps) expect(progress({ stage, step }, { blockers: [] })).toBe(++n);
  }
  expect(progress({ stage: "aspire", step: "asked" }, null)).toBeNull();
});
test("join by agent id and keep live work separate from the next plan", () => {
  const p = { agentId: "a", projectId: "p", name: "<b>", stage: "adapt", step: "proposed", deployedReleaseId: "one" };
  const row = { agentId: "a", agentName: "first", freeze: { active: true, incidentIds: ["kill-switch:class"] }, lastSeenTs: 10 };
  const s = { now: 60010, kill: { active: false, kills: [] }, inventory: { lastSeenKnown: true, agents: [row], unregistered: [] },
    projects: { projects: [p, { ...p, stage: "retired" }] }, inbox: { items: [] } };
  expect(agents(s)).toMatchObject([{ name: "<b>", done: 20, field: "Live", say: "Last record 1 minute ago" }]);
  expect(agents({ ...s, freeze: { active: true, incidentIds: ["incident_a"] }, id: "a" })[0].say).toBe("Stopped");
  // Somebody who is not on the project cannot read its plan. AMC still says that the agent is not at work yet.
  const others = (making: boolean | null) => agents({ ...s, projects: { projects: [] }, inbox: { items: [] }, inventory: { ...s.inventory, agents: [{ ...s.inventory.agents[0], making }] } })[0];
  expect(others(true)).toMatchObject({ field: "On its way", say: "Not at work yet" });
  for (const unknown of [false, null]) expect(others(unknown).field).toBe("At work");
  expect(agents({ ...s, waiting: { items: [{ agentId: "a", you: "decide" }] } })[0].say).toBe("Waits for you");
  expect(agents({ ...s, runtime: { tasks: [{ agentId: "a", alive: true }] } })[0].say).toBe("Working");
  const watched = { ...row, hooks: [{ provider: "Codex", state: "expired", controlVerified: false }] };
  expect(agents({ ...s, inventory: { agents: [watched] } })[0]).toMatchObject({ field: "Only watched", say: "Connection ended" });
});
