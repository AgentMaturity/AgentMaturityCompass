import { afterEach, expect, test, vi } from "vitest";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { ASSEMBLE_ANSWERS, Journey } from "./a4Journey.js";
import { aspireAnswers } from "./a4Harness.js";

afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test("only proposed plans count, across a change request and into the next stage", async () => {
  const j = await Journey.start();
  const { alice, bob } = j.t;
  const revisions = async () => (await j.p.get(alice, "/revisions")).body.data!.revisions as
    Array<{ stage: string; planNo: number | null }>;
  await j.p.proposeAspire();
  const rows = await revisions();
  expect(rows.slice(0, -1).every(row => row.planNo === null)).toBe(true);
  expect(rows.at(-1)?.planNo).toBe(1);
  const gate = await j.p.openGate(alice);
  await j.p.ok(bob, `/gates/${gate.gateId}/request-changes`, { reason: "Clarify the job", expectedGateSeq: gate.gateSeq,
    findings: [{ severity: "medium", message: "Name the audience." }], expectedHeadSeq: undefined });
  expect((await revisions()).at(-1)?.planNo).toBe(1);
  await j.throughAspire(aspireAnswers({ audience: ["support team"] }));
  await j.propose("assemble", ASSEMBLE_ANSWERS);
  const all = await revisions();
  expect(all.filter(row => row.stage === "aspire").at(-1)?.planNo).toBe(2);
  expect(all.filter(row => row.stage === "assemble")[0]?.planNo).toBeNull();
  expect(all.at(-1)?.planNo).toBe(1);
}, 90_000);
