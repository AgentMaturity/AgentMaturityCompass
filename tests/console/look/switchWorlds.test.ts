import { afterEach, expect, test } from "vitest";
import { cleanupGovernanceFixtures } from "../../governor/governanceFixture.js";
import { kept, switchWorlds, type World } from "./planWorld.js";
import { nextMove } from "../../../src/console/assets/a4Start.js";
import { dress } from "../../../src/console/assets/make/plan.js";

afterEach(cleanupGovernanceFixtures);
function facts(world: World) {
  const path = "/api/v1/a4/projects/" + world.id;
  const project = world.replies[path]!.body.data!;
  const readiness = world.replies[path + "/readiness"]!.body.data!;
  const ctx = { me: world.me, project, readiness, stage: project.stage, allowed: readiness.allowed,
    gates: world.replies[path + "/gates"]!.body.data!.gates, revisions: [], answers: [] };
  return { project, html: () => dress(ctx, { state: "ready", move: nextMove(ctx), html: {} }) };
}

test("real signed plans, the second vote and the switch use the same settings", async () => {
  const worlds = await kept("switch", switchWorlds);
  for (const name of ["optional", "strict"]) {
    const world = worlds[name]!;
    expect(world.replies["/api/v1/policy/allowed-ais"]!.body.data).toMatchObject({ state: "none",
      choices: expect.arrayContaining([expect.objectContaining({ provider: "anthropic", project: true })]) });
    expect(facts(world).html()).toContain(name === "optional" ? "Switch these rules on?" : "Switch the rules on");
  }
  expect(facts(worlds.approver!).project.planStorage).toMatchObject({ matchesReview: true, practice: true, ais: [{ provider: "anthropic", place: "US" }] });
  expect(facts(worlds.approver!).html()).toContain("Anthropic");
  expect(facts(worlds.agreed!).html()).toContain("Everybody has said yes");
  expect(facts(worlds.switched!).project.stage).toBe("activate");
}, 300_000);
