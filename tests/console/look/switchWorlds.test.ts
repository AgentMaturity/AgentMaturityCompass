import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../../governor/governanceFixture.js";
import { kept, switchWorlds, type World } from "./planWorld.js";
import { nextMove } from "../../../src/console/assets/a4Start.js";
import { dress } from "../../../src/console/assets/make/plan.js";

afterEach(() => { vi.unstubAllGlobals(); cleanupGovernanceFixtures(); });
/** `early`: the same project one step before, with a yes to its plan and nothing built yet. */
function facts(world: World, early = false) {
  const path = "/api/v1/a4/projects/" + world.id;
  const real = world.replies[path]!.body.data!, checked = world.replies[path + "/readiness"]!.body.data!;
  const project = early ? { ...real, step: "proposed" } : real;
  const readiness = early ? { ...checked, gates: { direction: (checked.gates as { completion: unknown }).completion } } : checked;
  const ctx = { me: world.me, project, readiness, stage: project.stage, allowed: readiness.allowed,
    gates: world.replies[path + "/gates"]!.body.data!.gates, revisions: [], answers: [] };
  return { project, html: () => dress(ctx, { state: "ready", move: nextMove(ctx), html: {} }) };
}

test("real signed plans, the second vote and the switch use the same settings", async () => {
  const worlds = await kept("switch", switchWorlds);
  vi.stubGlobal("location", new URL("http://127.0.0.1/console/a4Project")); // the message to the others names the page
  for (const name of ["optional", "strict"]) {
    const world = worlds[name]!;
    expect(world.replies["/api/v1/policy/allowed-ais"]!.body.data).toMatchObject({ state: "none",
      choices: expect.arrayContaining([expect.objectContaining({ provider: "anthropic", project: true })]) });
    expect(facts(world).html()).toContain(name === "optional" ? "Switch these rules on?" : "Switch the rules on");
    expect(facts(world).html()).toContain("m-switch");
    expect(facts(world, true).html()).not.toContain("m-switch"); // the yes to the plan is not the yes to the finished work
  }
  expect(facts(worlds.approver!).project.planStorage).toMatchObject({ matchesReview: true, practice: true, ais: [{ provider: "anthropic", place: "US" }] });
  expect(facts(worlds.approver!).html()).toContain("Anthropic");
  expect(facts(worlds.approver!).html()).toContain("Say yes once more");
  // An approver may vote on the plan, but the engine counts only owners and auditors for this yes.
  expect(facts({ ...worlds.approver!, me: { ...worlds.approver!.me, roles: ["APPROVER"] } }).html()).not.toContain("Say yes once more");
  expect(facts(worlds.agreed!).html()).toContain("Everybody has said yes");
  expect(facts(worlds.switched!).project.stage).toBe("activate");
}, 300_000);
