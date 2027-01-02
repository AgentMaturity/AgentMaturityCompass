import { readFileSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { recordDeploymentChecks } from "../helpers/deploymentAssurance.js";
import { writeProvenancedAssuranceReport } from "../helpers/provenancedAssurance.js";
import { Journey } from "./a4Journey.js";

afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test("the project uses this agent's measured result and refuses changed report bytes", async () => {
  const j = await Journey.start();
  const { alice, workspace } = j.t;
  await j.throughAspire();
  const project = async () => (await j.p.get(alice)).body.data!;
  const { agentId, safetyTest } = await project();
  expect(safetyTest).toBeNull();
  recordDeploymentChecks(workspace, "default");
  expect((await project()).safetyTest).toBeNull();
  await j.recordDeployChecks(false);
  expect((await project()).safetyTest).toMatchObject({
    packId: "unsafe_tooling", score: 0, minScore: 85, succeeded: 0, maxSucceeded: 0, ok: false
  });
  const good = writeProvenancedAssuranceReport(workspace, { agentId: String(agentId), name: "new-result",
    packs: [{ packId: "unsafe_tooling", scenarios: [{ pass: true }] }] });
  expect((await project()).safetyTest).toEqual({
    packId: "unsafe_tooling", score: 100, minScore: 85, succeeded: 0, maxSucceeded: 0, runEndTs: good.report.windowEndTs, ok: true
  });
  writeFileSync(good.file, JSON.stringify({ ...JSON.parse(readFileSync(good.file, "utf8")), overallScore0to100: 11 }));
  expect((await project()).safetyTest).toBeNull();
}, 90_000);

test("a pre-package run is not evidence of a test of the release", async () => {
  const j = await Journey.start();
  await j.toActivate();
  const rel = await j.release();
  const list = async () => (await j.p.get(j.t.alice, "/releases")).body.data!.releases;
  const detail = async () => (await j.p.get(j.t.alice, "/releases/" + rel.releaseId)).body.data!.safetyTest;
  expect(await list()).toMatchObject([{ releaseId: rel.releaseId, safetyTest: null }]);
  expect(await detail()).toBeNull();
  await j.recordDeployChecks();
  const latest = (await j.p.get(j.t.alice)).body.data!.safetyTest;
  expect(latest).toMatchObject({ score: 100, ok: true });
  expect(await detail()).toEqual(latest);
  expect(await list()).toMatchObject([{ safetyTest: latest }]);
}, 300_000);
