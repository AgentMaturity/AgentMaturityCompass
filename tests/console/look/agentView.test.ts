import { expect, test } from "vitest";
import { view } from "../../../src/console/assets/agentPage/view.js";
import { stopActs, resultOfStop } from "../../../src/console/assets/agentPage/actions.js";
import { scoreActs } from "../../../src/console/assets/agentPage/scoreActions.js";
import { checkPage, states } from "./pageStates.js";

test("overview, role gates and partial inventory", () => {
  for (const s of states()) checkPage(String(view(s)), { ...stopActs, ...scoreActs });
  expect(String(view(states()[0]))).toContain('id="agentRunScore"');
  for (const i of [3, 4, 5]) expect(String(view(states()[i]))).not.toMatch(/data-act="(?:pause|runScore)"/);
  const page = String(view({ ...states()[0], inventory: { agents: [{ agentId: "agent0", hooks: [{ provider: "Codex", controlVerified: false }] }] } }));
  expect(page).toContain("Another program reported this.");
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
