import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { installLayer, removeLayer } from "../helpers/managedLayer.js";
vi.mock("../../src/managed/managedPaths.js", async () => (await import("../helpers/managedLayerPaths.js")).mockedManagedPaths());
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace } from "./a4Harness.js";

afterEach(() => { removeLayer(); vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test("readiness offers a request only while a new stage gate can open", async () => {
  const { workspace, alice, bob } = a4Workspace();
  const project = await A4Project.create(workspace, alice);
  const read = async () => (await project.get(alice, "/readiness")).body.data!;
  await project.proposeAspire();
  expect(await read()).toMatchObject({ allowed: { requestGate: { allowed: true } } });
  const gate = await project.openGate(alice);
  expect(await read()).toMatchObject({ allowed: { requestGate: { allowed: false, reasonCodes: ["A4_GATE_OPEN"] } } });
  expect((await project.post(alice, "/stages/aspire/gates/direction/request")).status).toBe(409);
  expect((await project.decide(bob, gate)).status).toBe(201);
  expect(await read()).toMatchObject({ allowed: { requestGate: { allowed: false } } });
}, 60000);

test("an unreadable approval policy withholds predictions and voter names", async () => {
  const { workspace, alice } = a4Workspace();
  const project = await A4Project.create(workspace, alice);
  await project.proposeAspire();
  writeFileSync(join(workspace, ".amc/approval-policy.yaml.sig"), "{}");
  const result = await project.get(alice, "/readiness");
  expect(result.body.data).toMatchObject({ nextGate: null, deciders: null, allowed: { requestGate: { allowed: false } } });
}, 60000);

test("separate approvals show the organisation minimum and time limit", async () => {
  const { workspace, alice } = a4Workspace();
  const project = await A4Project.create(workspace, alice);
  await project.proposeAspire();
  installLayer({ approvalQuorum: { minApprovals: { WRITE_HIGH: 3 }, maxTtlMinutes: 5 } });
  const result = await project.get(alice);
  expect(result.body.data?.gateRules).toEqual(expect.arrayContaining([
    expect.objectContaining({ stage: "assemble", gate: "completion",
      second: expect.objectContaining({ required: 3, minutes: 5 }) }),
    expect.objectContaining({ stage: "activate", gate: "direction",
      second: expect.objectContaining({ required: 2, minutes: 5 }) })
  ]));
}, 60000);
