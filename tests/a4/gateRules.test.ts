import { afterEach, expect, test, vi } from "vitest";
import { defaultApprovalPolicy, initApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { approvalA4FloorSchema } from "../../src/approvals/approvalPolicySchema.js";
import { defaultGatePolicyFor } from "../../src/a4/a4Schema.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { A4Project, a4Workspace } from "./a4Harness.js";
import { Journey } from "./a4Journey.js";

afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

test("all eight predictions agree with the requests and the votes", async () => {
  const j = await Journey.start();
  const { alice } = j.t;
  const rules = (await j.p.get(alice)).body.data!.gateRules as Array<{
    stage: string; gate: string; required: number; rolesAllowed: string[]; days: number
  }>;
  expect(rules).toHaveLength(8);
  expect(rules.map(row => row.required)).toEqual([1, 1, 1, 2, 2, 2, 2, 2]);
  expect(rules[3]).toMatchObject({ second: { effect: "a4.assemble.apply", minutes: 15, required: 2, when: "always" } });
  expect(rules[5]).toMatchObject({ roleVote: "AUDITOR", second: { effect: "a4.adapt.activate_plan", minutes: 10, required: 2, when: "strict" } });
  expect(rules[6]).toMatchObject({ second: { effect: "a4.activate.release", minutes: 15, required: 2, when: "always" } });
  expect(rules[7]).toMatchObject({ second: null });
  await j.toActivate();
  await j.production();
  const gates = (await j.p.get(alice, "/gates")).body.data!.gates as Array<{
    stage: string; gate: string; request: { createdTs: number; expiresTs: number }
  }>;
  expect(gates).toHaveLength(8);
  for (const { stage, gate, days, required, rolesAllowed } of rules) {
    const row = gates.find(g => g.stage === stage && g.gate === gate)!;
    expect(row).toMatchObject({ request: { requiredApprovals: required, rolesAllowed }, quorum: { required, approvals: required } });
    expect(row.request.expiresTs - row.request.createdTs).toBe(days * 86_400_000);
  }
}, 300_000);

test("a project can tighten the signed three-day workspace rule", async () => {
  const { workspace, alice, bob, owner } = a4Workspace();
  const floor = approvalA4FloorSchema.parse({ maxTtlDays: 3 });
  const policy = defaultApprovalPolicy();
  initApprovalPolicy(workspace, { approvalPolicy: { ...policy.approvalPolicy, a4: floor } });
  const p = await A4Project.create(workspace, alice);
  await p.proposeAspire();
  const proposal = defaultGatePolicyFor(floor);
  proposal.gates["aspire.direction"].minApprovals = 3;
  const opened = await p.ok(alice, "/gate-policy", { proposedGatePolicy: proposal });
  const [gate] = (await p.get(alice, "/gates")).body.data!.gates as { gateId: string; bindingDigest: string }[];
  for (const who of [bob, owner]) {
    expect((await p.decide(who, { ...gate!, gateSeq: Number(opened.body.data!.seq) })).status).toBe(201);
  }
  await p.ok(alice, "/gate-policy", { gateId: gate!.gateId });
  const rules = (await p.get(alice)).body.data!.gateRules as Array<{ days: number }>;
  expect(rules.every(row => row.days === 3)).toBe(true);
  expect(rules[0]).toMatchObject({ required: 3 });
  expect((await p.get(alice, "/readiness")).body.data!.nextGate).toMatchObject({ required: 3 });
  const request = await p.openGate(alice);
  expect((await p.gate(alice, request.gateId)).quorum).toMatchObject({ required: 3 });
}, 60_000);
