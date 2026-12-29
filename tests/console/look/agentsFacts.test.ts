import { expect, test } from "vitest";
import { agents, fleetSummary, progress } from "../../../src/console/assets/agents/facts.js";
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
test("an agent whose rules are signed off works on a computer that is no server", () => {
  const p = { agentId: "a", projectId: "p", name: "Reminder writer", stage: "activate", step: "asked" };
  const item = { projectId: "p", stage: "activate", step: "asked", hold: false, blockers: [{ id: "ask_complete", reasonCodes: ["ANSWER_MISSING:target"] }] };
  const s = (more: object) => ({ now: 10, kill: { active: false, kills: [] }, inventory: { lastSeenKnown: true, agents: [{ agentId: "a", lastSeenTs: 10 }], unregistered: [] },
    projects: { projects: [p] }, inbox: { items: [{ ...item, ...more }] } });
  const [here] = agents(s({ worksHere: true }));
  expect(here).toMatchObject({ here: true, say: "Works here, in Chat", next: "Give it a job", done: 24 });
  expect(fleetSummary([here])).toBe("1 at work here");
  const [server] = agents(s({ worksHere: false })), [held] = agents(s({ worksHere: true, hold: true }));
  expect(server).toMatchObject({ here: false, say: "Answer 1 question" });
  expect(fleetSummary([server])).toBe("1 on its way");
  expect(held.here).toBe(false);
  // Until the next steps have arrived, the list names none.
  expect(agents({ ...s({}), inbox: undefined })[0]).toMatchObject({ say: "Reading its next step…" });
  // Its own rules were switched on, or another agent's: it goes on. Anything else that moved asks for a new version.
  const moved = (...codes: string[]) => ({ blockers: [...item.blockers, { id: "resources.current", reasonCodes: ["RESOURCE_DRIFTED", ...codes] }] });
  const next = (more: object, step = "asked") => { p.step = step; return agents(s({ ...more, step }))[0]!.next; };
  expect(next({ worksHere: true, ...moved("plan.journalEntrySha256") })).toBe("Give it a job");
  expect(next({ worksHere: false, ...moved("plan.journalEntrySha256") })).toBe("Answer 1 question");
  expect(next({ worksHere: true, ...moved("plan.journalEntrySha256", "context.contextPluginSha256") })).toBe("Make a new version");
  expect(next({ worksHere: false, ...moved("plan.journalEntrySha256") }, "proposed")).toBe("Make a new version");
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

test.each([
  { canDecide: [], say: "Nobody can decide it yet" },
  { canDecide: 0, say: "Nobody can decide it yet" },
  { canDecide: ["Lena"], say: "Waits for someone else" },
  { canDecide: 2, say: "Waits for someone else" }
])("the agent list names who can answer a request with $canDecide", ({ canDecide, say }) => {
  const waiting = { items: [{ id: "request", agentId: "desk", projectId: "letters", projectName: "Letters",
    kind: "gate", gate: "direction", stage: "assemble", status: "PENDING", required: 1, received: 0,
    askedBy: { username: "Jo", you: false }, you: "no_role", canDecide }] };
  const [desk] = agents({ now: 1, inventory: { agents: [{ agentId: "desk" }] }, waiting });
  expect(desk.say).toBe(say);
});

test("the agent list shows the next Setup step until the agent works here", () => {
  const project = { agentId: "desk", projectId: "p", stage: "assemble", step: "built" };
  const way = (worksHere: boolean, deployedReleaseId?: string) => agents({
    now: 1, projects: { projects: [{ ...project, deployedReleaseId }] },
    inbox: { items: [{ ...project, worksHere, blockers: [] }] }
  })[0].way;
  expect(way(false)).toBe("Setup, step 7 of 8");
  expect(way(true)).toBe("");
  expect(way(false, "live")).toBe("New version · Setup, step 7 of 8");
});
