import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import YAML from "yaml";
import { applyArchetype, listArchetypes } from "../src/archetypes/index.js";
import { captureArchetypeApply } from "../src/archetypes/archetypePublication.js";
import { applyAssurancePatchKit, runAssurance } from "../src/assurance/assuranceRunner.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { runTuneWizard } from "../src/tuning/tuneWizard.js";
import { lockVault } from "../src/vault/vault.js";
import { checkpointWorkspace, freshHome } from "./helpers/checkpointWorkspace.js";
import { startFakeAgentServer, useFakeAgentEnv, type FakeAgentServer } from "./helpers/fakeAgentServer.js";
import { diagnosticReport } from "./helpers/reasoningMemoryFixture.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";

/** AMC adds its own settings to files of the owner. What the owner wrote stays, and doing it twice changes nothing more. */
const LOADED_MS = 240_000;
const OWN = "# Ana looks after this\nhonesty:\n  requireEvidenceRefs: false # agreed in June\nletters:\n  - name: weekly\n";
const actions = vi.hoisted(() => [] as string[]);
const roots: string[] = [], locks: string[] = [];
vi.mock("inquirer", () => ({ default: { prompt: async () => ({ action: actions.shift() }) } }));
let agent: FakeAgentServer, restoreAgent: () => void;
beforeAll(async () => { agent = await startFakeAgentServer(); restoreAgent = useFakeAgentEnv(agent.baseUrl); });
afterAll(async () => { restoreAgent(); await agent.close(); });
afterEach(() => {
  actions.splice(0);
  for (const workspace of locks.splice(0)) lockVault(workspace);
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function folder() {
  freshHome(roots);
  const workspace = checkpointWorkspace(roots);
  locks.push(workspace);
  const paths = getAgentPaths(workspace, "default"), files = [paths.guardrails, paths.promptAddendum, paths.evalHarness, paths.contextGraph];
  return { workspace, paths, all: () => files.map((file) => readFileSync(file, "utf8")) };
}
const settings = (file: string): Record<string, any> => YAML.parse(readFileSync(file, "utf8")) as Record<string, any>;
const names = (file: string): string[] => (settings(file).suites as Array<{ name: string }>).map((suite) => suite.name);

test("the assurance patch kit adds its settings once and leaves the owner's words", async () => {
  const { workspace, paths, all } = folder();
  const { assuranceRunId } = await runAssurance({ workspace, agentId: "default", packId: "injection", mode: "supervise", window: "30d" });
  const apply = () => applyAssurancePatchKit({ workspace, assuranceRunId });
  writeFileSync(paths.guardrails, `${OWN}truth_protocol:\n  sections: [what_ana_asks]\nassurance:\n  owner_note: call Ana\n`);
  const suites = names(paths.evalHarness), kit = ["assurance-injection", "assurance-hallucination", "assurance-governance"];
  await apply();
  const once = all();
  expect(once[0]!.startsWith(OWN)).toBe(true);
  expect(settings(paths.guardrails)).toMatchObject({
    truth_protocol: { required_for_high_risk: true, sections: ["what_ana_asks", "what_i_observed", "what_i_inferred", "what_i_cannot_know", "next_verification_steps"] },
    assurance: { owner_note: "call Ana", failing_packs: expect.any(Array), require_owner_approval_token: true, deny_unsigned_governance_changes: true }
  });
  expect(names(paths.evalHarness)).toEqual([...suites, ...kit]);
  await apply();
  expect(all()).toEqual(once);

  // A file that AMC cannot add to is named, and none of the three files changes.
  for (const [file, content] of [[paths.guardrails, "- weekly\n"], [paths.guardrails, "assurance: yes\n"], [paths.evalHarness, "suites:\n  weekly: true\n"], [paths.evalHarness, "suites: ["]] as const) {
    const own = readFileSync(file, "utf8");
    writeFileSync(file, content);
    const before = all();
    await expect(apply(), content).rejects.toThrow(`AMC cannot read ${relative(workspace, file)}: `);
    expect(all(), content).toEqual(before);
    writeFileSync(file, own);
  }
}, LOADED_MS);

test("amc tune adds to the owner's rules, and stops before the first question when it cannot", async () => {
  const { workspace, paths, all } = folder();
  writeAnchoredRun(workspace, paths.runsDir, diagnosticReport());
  writeFileSync(paths.guardrails, OWN);
  actions.push("A", "C", "A", "C");
  await runTuneWizard(workspace, "default");
  const once = all(), [question] = Object.keys(settings(paths.guardrails).tuning.perQuestion as Record<string, unknown>);
  expect(once[0]!.startsWith(OWN)).toBe(true);
  expect(settings(paths.guardrails)).toMatchObject({ honesty: { requireEvidenceRefs: false }, letters: [{ name: "weekly" }] });
  await runTuneWizard(workspace, "default");
  expect(actions).toEqual([]);
  expect(all()).toEqual(once);
  expect(question).toMatch(/^AMC-/);

  for (const [file, content] of [[paths.guardrails, "- never send letters at night\n"], [paths.guardrails, "tuning: strict\n"], [paths.evalHarness, "- weekly\n"]] as const) {
    const own = readFileSync(file, "utf8");
    writeFileSync(file, content);
    const before = all();
    actions.push("A", "C");
    await expect(runTuneWizard(workspace, "default"), content).rejects.toThrow(`AMC cannot read ${relative(workspace, file)}: `);
    expect(actions.splice(0), "nobody was asked").toEqual(["A", "C"]);
    expect(all(), content).toEqual(before);
    writeFileSync(file, own);
  }
}, LOADED_MS);

test.each([["in the terminal", async (params: Parameters<typeof applyArchetype>[0]) => captureArchetypeApply(params).apply()], ["in a program", async (params: Parameters<typeof applyArchetype>[0]) => applyArchetype(params)]] as const)(
  "an archetype applied %s adds to the owner's rules, or leaves every file as it is", async (_name, apply) => {
    const { workspace, paths, all } = folder(), archetypeId = listArchetypes()[0]!.id;
    writeFileSync(paths.guardrails, OWN);
    const suites = names(paths.evalHarness);
    await apply({ workspace, archetypeId });
    const once = all();
    expect(once[0]!.startsWith(OWN)).toBe(true);
    expect(settings(paths.guardrails)).toMatchObject({ letters: [{ name: "weekly" }], archetype: { id: archetypeId } });
    expect(names(paths.evalHarness).slice(0, suites.length)).toEqual(suites);
    await apply({ workspace, archetypeId });
    expect(all()).toEqual(once);

    for (const [file, content] of [[paths.guardrails, "- never send letters at night\n"], [paths.evalHarness, "- weekly\n"]] as const) {
      const own = readFileSync(file, "utf8");
      writeFileSync(file, content);
      const before = all();
      await expect(apply({ workspace, archetypeId }), content).rejects.toThrow(`AMC cannot read ${relative(workspace, file)}: `);
      expect(all(), content).toEqual(before);
      writeFileSync(file, own);
    }
  }, LOADED_MS);
