import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/agentPage/view.js";
import { stopActs, resultOfStop } from "../../../src/console/assets/agentPage/actions.js";
import { detailsActs } from "../../../src/console/assets/agentPage/details.js";
import { scoreActs } from "../../../src/console/assets/agentPage/scoreActions.js";
import { checkPage, states } from "./pageStates.js";

test("overview, role gates and partial inventory", () => {
  for (const s of states()) checkPage(String(view(s)), { ...stopActs, ...scoreActs, ...detailsActs });
  expect(String(view(states()[0]))).toContain('id="agentRunScore"');
  for (const i of [3, 4, 5]) expect(String(view(states()[i]))).not.toMatch(/data-act="(?:pause|runScore)"/);
  const page = String(view({ ...states()[0], inventory: { agents: [{ agentId: "agent0", hooks: [{ provider: "Codex", controlVerified: false }] }] } }));
  expect(page).toContain("AMC cannot stop this program.");
  expect(page).not.toContain("Another program reported this.");
  expect(page).not.toContain('data-act="pause"');
  expect(page).not.toContain(">Rules</a>");
});
test("the status after a press is authoritative, including a lost reply", () => {
  const active = { active: true, incidentIds: ["incident_a"] };
  expect(resultOfStop(false, [], active, true)).toContain("Stopped.");
  expect(resultOfStop(true, ["incident_a"], active, false)).toContain("still stopped");
  expect(resultOfStop(true, ["incident_a"], { active: false, incidentIds: [] }, false)).toContain("lifted");
  expect(resultOfStop(true, [], { active: true, incidentIds: ["integrity"] }, false)).toContain("cannot check");
  expect(resultOfStop(false, [], null, false)).toContain("could not check");
});

test("the default name stays and only the template job drops out", () => {
  const render = (agentId: string, primaryTask: string) => String(view({ ...states()[0], id: agentId, config: null,
    inventory: { agents: [{ agentId, agentName: "Default Agent", primaryTask, registered: true }], unregistered: [] } }));
  expect(render("default", "support")).toContain("Default Agent");
  expect(render("default", "support")).not.toContain(">support<");
  expect(render("default", "Write notes")).toContain("Write notes");
  expect(render("notes", "support")).toContain(">support<");
});

test("first day omits absent measures and distinguishes a failed check", () => {
  const row = { agentId: "agent0", hooks: [{ provider: "codex" }], watchedRuns: 0, lastSeenTs: null };
  const s = { ...states()[0], inventory: { agents: [row], lastSeenKnown: true }, usage: { known: true, agent: [] } };
  for (const state of ["setup", "empty"]) {
    const page = String(view({ ...s, assessment: { state } }));
    expect(page).toContain("No score yet.");
    expect(page).not.toMatch(/No calls counted|Last model|runs reported|No confirmed maturity|Another program said so/);
  }
  const failed = String(view({ ...s, assessment: { state: "untrusted", latest: null, sealFailed: true } }));
  expect(failed).toContain("could not check the records");
  expect(failed).toContain("does not pass its seal check");
  expect(failed).not.toContain("No score yet.");
});

test("the agent page shows the steps its Setup gives it", () => {
  const outcomes = [{ actionClass: "READ_ONLY", outcome: "runs", tools: ["fs.read"] },
    { actionClass: "WRITE_LOW", outcome: "asks a person", tools: ["fs.write"] }];
  const may = (planned: string[] | null) => String(view({ ...states()[0], rules: { policy: "signed", outcomes, planned } }))
    .split('class="a-may"')[1]!.split("Open the rules")[0]!;
  expect(may(null)).toContain("Asks first");
  const reads = may(["fs.read"]);
  expect(reads).toContain("Its Setup gives it these tools and no other: read files.");
  expect(reads).toContain("On its own");
  expect(reads).not.toContain("Asks first");
  expect(may([])).toContain("Its Setup gives it no tools. It gives advice only.");
  expect(may([])).not.toContain("On its own");
});
