/**
 * 2026-11-17 A4 walk, leg 2 (simulated hosting): Activate's readiness never read the release request's status, so the
 * panel only said "Open the Release card", an approver's Home never said the release request waited for them, and Home's
 * Next line said a second person approves the plan when it was approved. Readiness now reads the engine request's status
 * (APPROVAL_STATUS, as Assemble's and Adapt's second requests do); who may approve, and how many, are unchanged.
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { loadOpsPolicy, opsPolicyPath, signOpsPolicy } from "../../src/ops/policy.js";
import { addUser } from "../../src/auth/authApi.js";
import { userRoleSetCli } from "../../src/auth/authCli.js";
import { approvalAssuranceIssue } from "../../src/approvals/approvalAssurance.js";
import * as start from "../../src/console/assets/a4Start.js";
import { approvalWaiting } from "../../src/console/assets/a4Who.js";
import { cleanupGovernanceFixtures } from "../governor/governanceFixture.js";
import { a4, settled, type Who } from "./a4Harness.js";
import { ACTIVATE_ANSWERS, Journey } from "./a4Journey.js";

vi.setConfig({ testTimeout: 300_000 });
afterEach(() => { vi.unstubAllEnvs(); cleanupGovernanceFixtures(); });

describe("Activate's release request, as readiness reads it", () => {
  test("the signed readiness response warns the team about excluded A4 projects", async () => {
    const j = await Journey.start();
    await j.toActivate();
    const { workspace } = j.t;
    const policy = loadOpsPolicy(workspace);
    policy.opsPolicy.backups.excludePaths.push("a4-projects/example/private");
    writeFileSync(opsPolicyPath(workspace), JSON.stringify(policy));
    signOpsPolicy(workspace);
    await j.propose("activate", ACTIVATE_ANSWERS);
    const item = await j.item("backup.include_paths", "activate");
    expect(item).toMatchObject({ status: "WAITING", mandatory: false,
      reasonCodes: expect.arrayContaining(["BACKUP_PATH_EXCLUDED", "BACKUP_PATH_MISSING:a4-projects/"]) });
    expect(item).toMatchObject({ nextAction: { label: expect.stringContaining("test a restore") } });
  });
  test("losing a plan approver blocks a release even when separate effect approvers retain access", async () => {
    const j = await Journey.start();
    const { workspace, alice, owner } = j.t;
    const carol = addUser({ workspace, username: "carol", roles: ["OWNER"], password: "fixture-carol-release" });
    await j.p.addMember(alice, { userId: carol.userId }, ["approver", "reviewer"]);
    await j.toActivate();
    await j.propose("activate", ACTIVATE_ANSWERS);
    const gate = await j.approve("activate", "direction");
    await j.openEffect("activate", "direction", gate, [{ userId: carol.userId }, owner]);
    await j.recordDeployChecks();
    expect((await j.item("release_effect", "activate"))?.status).toBe("READY");
    userRoleSetCli({ workspace, username: "bob", roles: ["VIEWER"] });
    const denied = await j.p.post(alice, "/releases", { gateId: gate.gateId });
    expect(denied.status).toBe(409);
    expect(denied.body.code).toBe("APPROVER_NO_LONGER_ELIGIBLE");
    expect((await j.transitions()).some(link => link.kind === "RELEASE")).toBe(false);
  });
  test("not opened, waiting for its approvers, approved, then released", async () => {
    const j = await Journey.start();
    await j.toActivate();
    await j.propose("activate", ACTIVATE_ANSWERS);
    expect(await j.item("backup.include_paths", "activate")).toMatchObject({ status: "READY" });
    const gate = await j.approve("activate", "direction");
    const release = () => j.item("release_effect", "activate");
    const readinessOf = async (who: Who) => (await j.p.get(who, "/readiness?stage=activate")).body.data as Record<string, unknown>;
    const project = { projectId: j.p.projectId, name: "P2-35 scenario", stage: "activate", step: "proposed" };
    const home = (who: { userId: string }, username: string) => approvalWaiting([project], { userId: who.userId, username },
      async (path: string) => (await a4(j.t.workspace, who, "GET", path)).body.data);

    expect(await release()).toMatchObject({ status: "WAITING", reasonCodes: ["EFFECT_GATE_NOT_OPEN"] });
    expect(start.releaseNext(project, await readinessOf(j.t.alice))).toContain("a project owner opens the release request");

    await j.openEffect("activate", "direction", gate, []);
    const pending = await release();
    expect(pending?.status).toBe("WAITING");
    expect(pending?.reasonCodes).toEqual(expect.arrayContaining(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:PENDING"]));
    expect(start.releaseNext(project, await readinessOf(j.t.alice))).toBe("Next: the project's approvers approve the release request on the Release card.");
    // bob approves the release request from Home; alice, who asked for the plan's approval, does not.
    expect(await home(j.t.bob, "bob")).toEqual({ project, kind: "release" });
    expect(await home(j.t.alice, "alice")).toBeNull();

    const opened = (await j.transitions()).filter((link) => link.kind === "EFFECT_GATE_OPENED").at(-1)!;
    for (const who of [j.t.bob, j.t.owner]) expect((await j.engineDecide(who, opened.body)).status).toBeLessThan(300);
    const held = await release();
    expect(held?.status).toBe("NOT_EVALUATED");
    expect(held?.reasonCodes).toContain("ASSURANCE_EVIDENCE_UNAVAILABLE");
    expect(held?.reasonCodes).toContain("ASSURANCE_REQUIRED");
    expect(start.releaseNext(project, await readinessOf(j.t.alice))).toContain("safety checks");
    const blocked = await j.p.post(j.t.alice, "/releases", { gateId: gate.gateId });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toMatch(/assurance/i);
    expect(await home(j.t.bob, "bob")).toBeNull();

    await j.recordDeployChecks(false);
    const agentId = String((await j.p.get(j.t.alice)).body.data!.agentId);
    const limits = { minScore: 85, maxSucceeded: 0 };
    for (const requiredAssurancePacks of [{ injection: limits, unsafe_tooling: limits }, { unsafe_tooling: limits, injection: limits }]) {
      expect(approvalAssuranceIssue(j.t.workspace, { agentId, requiredAssurancePacks })?.code).toBe("ASSURANCE_THRESHOLD_FAILED");
    }
    const failed = await release();
    expect(failed).toMatchObject({ status: "BLOCKED", kind: "evidence_contradictory" });
    expect(failed?.reasonCodes).toContain("ASSURANCE_THRESHOLD_FAILED");
    await j.recordDeployChecks();
    const approved = await release();
    expect(approved?.status).toBe("READY");
    expect(approved?.reasonCodes).toContain("APPROVAL_STATUS:QUORUM_MET");
    expect(start.releaseNext(project, await readinessOf(j.t.alice))).toContain("a project owner releases it");
    expect(await home(j.t.bob, "bob")).toBeNull();

    expect((await j.p.post(j.t.alice, "/releases", { gateId: gate.gateId })).status).toBe(200);
    await settled();
    await j.p.sync();
    expect(await release()).toMatchObject({ status: "READY", reasonCodes: ["EFFECT_RECORDED"] });
  });
});

test("the panel names who acts on the release request, in words", () => {
  const ctx = (codes: string[], allowed: Record<string, unknown>, me = { userId: "u2", username: "second", roles: ["APPROVER"] }) => ({ stage: "activate",
    project: { projectId: "a4p_1", agentId: "helper", stage: "activate", step: "proposed", hold: false, members: [] },
    gates: [{ gateId: "g1", excludedKeys: ["LOCAL_USER:u1"] }], members: { candidates: [] }, questions: [], me, allowed,
    readiness: { status: "WAITING", allowed, gates: { direction: { gateId: "g1", status: "QUORUM_MET" } },
      items: [{ id: "release_effect", status: "WAITING", mandatory: false, acknowledged: null, nextAction: null, reasonCodes: codes }] } });
  const owner = { userId: "u1", username: "owner", roles: ["OWNER"] };
  const yes = { allowed: true, reasonCodes: [] }, no = { allowed: false, reasonCodes: ["PRINCIPAL_ROLE_INSUFFICIENT"] };
  const move = (c: unknown) => start.nextMove(c as never) as { now: string; act?: { label: string; press?: string; focus?: string; copy?: boolean } };
  expect(move(ctx(["EFFECT_GATE_NOT_OPEN"], { openEffect: yes, release: yes, requestChanges: yes }, owner)).act).toEqual({ label: "Open the release request", press: "open-release" });
  expect(move(ctx(["EFFECT_GATE_NOT_OPEN"], { openEffect: no, requestChanges: yes })).now).toContain("A project owner opens the release request next");
  const pending = ["EFFECT_GATE_OPENED", "APPROVAL_STATUS:PENDING", "APPROVAL_REQUEST:apprreq_1:d1", "GATE:g1"];
  expect(move(ctx(pending, { openEffect: no, requestChanges: yes })).now).toContain("The release request waits for your approval");
  expect(move(ctx(pending, { openEffect: no, requestChanges: yes })).act?.focus).toBe('[data-card="release"] [name="release-reason"]');
  expect(move(ctx(pending, { openEffect: yes, release: yes, requestChanges: yes }, owner)).now).toContain("Waiting for the project's approvers to approve the release request");
  expect(move(ctx(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:QUORUM_MET"], { openEffect: yes, release: yes, requestChanges: yes }, owner)).act).toEqual({ label: "Release", press: "release" });
  expect(move(ctx(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:QUORUM_MET", "ASSURANCE_REQUIRED"], { release: yes }, owner)).now).toContain("safety checks");
  expect(move(ctx(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:QUORUM_MET", "ASSURANCE_REQUIRED", "ASSURANCE_POLICY_UNAVAILABLE"],
    { release: yes }, owner)).now).toContain("verify the deployment policy");
  expect(start.homeCardHtml({ waiting: { project: { projectId: "a4p_1", name: "Helper", stage: "activate" }, kind: "release" } as never }))
    .toContain("needs your approval on its release request");
});

test("the Release card's buttons give the reason that holds them now", async () => {
  const { register } = await import("../../src/console/assets/a4Activate.js");
  const { stageCards } = await import("../../src/console/assets/a4Cards.js");
  register();
  const cards = stageCards("activate") as unknown as Array<{ id: string; render: (ctx: unknown) => string }>;
  const render = cards.find((card) => card.id === "release")!.render;
  const yes = { allowed: true, reasonCodes: [] };
  const card = (codes: string[], direction = "QUORUM_MET") => render({ stage: "activate", project: { projectId: "a4p_1", agentId: "helper" }, me: { username: "owner" },
    allowed: { openEffect: yes, release: yes, requestChanges: yes }, stageRevision: { spec: {} },
    readiness: { gates: { direction: { gateId: "g1", status: direction } }, items: [{ id: "release_effect", reasonCodes: codes }] } });
  expect(card(["EFFECT_GATE_NOT_OPEN"], "PENDING")).toContain("The release approval does not have enough approvals yet");
  expect(card(["EFFECT_GATE_NOT_OPEN"])).toContain("Open the release request first");
  expect(card(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:PENDING", "APPROVAL_REQUEST:apprreq_1:d1", "GATE:g1"])).toContain("The release request needs its approvals on this card first");
  expect(card(["EFFECT_GATE_OPENED", "APPROVAL_STATUS:QUORUM_MET", "APPROVAL_REQUEST:apprreq_1:d1", "ASSURANCE_REQUIRED"])).toContain("safety checks");
  const released = card(["EFFECT_RECORDED"], "CONSUMED"); // Release consumes the release approval
  expect(released).toContain("Done: this release is recorded");
  expect(released).not.toContain("The release approval does not have enough approvals");
});
