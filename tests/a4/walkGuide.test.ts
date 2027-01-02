/**
 * 2026-11-15 A4 walk (lane a4-walk): a person alone on a practice project was told they could not approve what Studio
 * let them approve; the guide offered Review while the build session was open and pointed at the wrong Native Tasks link;
 * "Use an example" lowered a pack project's risk level; Add a person for an existing account left nothing to do; amc a4
 * readiness printed bare PRODUCED_AT_* items; and nobody was told, before asking, that an approval needed more people.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSession, initUsersConfig, revokeUser, setUserRoles } from "../../src/auth/authApi.js";
import { registerA4Commands } from "../../src/cli-a4-commands.js";
import * as start from "../../src/console/assets/a4Start.js";
import { approveOffer } from "../../src/console/assets/a4View.js";
import * as who from "../../src/console/assets/a4Who.js";
import { PACK_FIELDS, packAnswers } from "../../src/console/assets/a4Pack.js";
import { notReadyWords, SELF_APPROVE } from "../../src/a4/a4Words.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash } from "../../src/studio/nativeTaskDescriptors.js";
import { reviewRefusals } from "../../src/a4/assembleBuild.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";
import { a4, A4Project, a4Workspace, aspireAnswers, requestId, type Who } from "./a4Harness.js";

vi.setConfig({ testTimeout: 60_000 });
afterEach(() => { vi.restoreAllMocks(); cleanupGovernanceFixtures(); });

type Ctx = Record<string, unknown>;
const project = (over: Ctx = {}) => ({ projectId: "a4p_1", agentId: "helper", stage: "aspire", step: "proposed", hold: false, members: [], ...over });
const ctx = (over: Ctx = {}, readiness: Ctx = {}) => ({ project: project(), stage: "aspire", gates: [], members: { candidates: [] },
  me: { userId: "u1", username: "owner", roles: ["OWNER"] }, questions: [], allowed: {},
  readiness: { status: "WAITING", items: [], gates: {}, allowed: {}, ...readiness }, ...over });
type Move = { now: string; why?: string; people?: boolean; audit?: boolean; act?: { label: string; press?: string; focus?: string; href?: string; copy?: boolean } };
const move = (c: Ctx) => start.nextMove(c as never) as Move;

describe("a person alone on a practice project approves their own step", () => {
  const pending = { gates: { direction: { gateId: "g1", status: "PENDING", approvals: 0, required: 1 } }, selfApprovalAllowed: true };
  const alone = ctx({ gates: [{ gateId: "g1", excludedKeys: ["LOCAL_USER:u1"], request: { rolesAllowed: ["APPROVER", "OWNER"] } }],
    allowed: { decide: { allowed: true, reasonCodes: [] } } }, pending);

  test("the panel says you approve this one yourself, recorded as self-approved, and leads to the reason field", () => {
    const m = move(alone);
    expect(m.now).toContain("you approve this one yourself");
    expect(m.now).toContain("recorded as self-approved");
    expect(m.now).not.toContain("Waiting for a second person");
    expect(m.act?.focus).toBe('.a4-approvals [name="reason"]');
    const html = start.renderStartHere(alone as never);
    expect(html).not.toContain("cannot approve this one");
    expect(html).toContain("Self-approval counts once");
  });

  test("the Approvals card says the same, and still names who is excluded when self-approval is not open", () => {
    const row = { excludedKeys: ["LOCAL_USER:u1"], required: 1 };
    expect(who.exclusionLine({ selfApprovalAllowed: true }, row, ["owner"])).toContain("you approve this one yourself, and it is recorded as self-approved");
    expect(who.exclusionLine({ selfApprovalAllowed: false }, row, ["owner"])).toContain("Cannot approve (separation of duties); may still deny: owner");
    // A two-approval gate alone: the person's own approval counts once, and the gate needs two new people.
    const two = who.exclusionLine({ selfApprovalAllowed: true }, { ...row, required: 2 }, ["owner"]);
    expect(two).toContain("counts once and this approval needs 2");
    expect(two).not.toContain("so you approve this one yourself");
  });

  test("amc a4 guide prints the same words for an open gate the person approves alone", async () => {
    const { workspace } = governanceFixture();
    vi.stubEnv("AMC_A4_PREVIEW", "1");
    const user = initUsersConfig({ workspace, username: "a4-owner", password: "walk-owner-password" }).owner;
    const tokenFile = join(workspace, "..", "walk-owner.token");
    writeFileSync(tokenFile, createSession({ workspace, user }).token, { mode: 0o600 });
    const owner = { userId: user.userId };
    const created = await a4(workspace, owner, "POST", "/api/v1/a4/projects", { clientRequestId: requestId(), name: "Practice", expertise: "novice", practice: true });
    const practice = new A4Project(workspace, created.body.data!.projectId as string, owner);
    practice.head = created.body.data!.seq as number;
    await practice.proposeAspire();
    await practice.openGate(owner);
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...line: unknown[]) => { out.push(line.join(" ")); });
    const program = new Command().exitOverride();
    registerA4Commands(program);
    await program.parseAsync(["node", "amc", "a4", "guide", practice.projectId, "--session-token-file", tokenFile]);
    const gateLine = out.join("\n").split("\n").find((line) => line.startsWith("Open aspire direction gate")) ?? "";
    expect(gateLine).toContain(SELF_APPROVE);
    expect(gateLine).not.toContain("Someone other than its author");
  });

  test("a practice project says how far one person gets, never all four stages", () => {
    expect(start.PRACTICE_IS).not.toMatch(/four stages|learn AMC alone/);
    expect(start.PRACTICE_IS).toContain("Alone you can get as far as building the agent in step 2, Build it (Assemble)");
  });
});

describe("an approval the project's people cannot reach is said before anyone asks", () => {
  test("before the request: how many, who does not count, the role, and an invitation with separate consent for audit access", () => {
    const c = ctx({ stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), allowed: { addMember: { allowed: true, reasonCodes: [] } } },
      { nextGate: { gate: "completion", required: 2, rolesAllowed: ["OWNER", "AUDITOR"], roleVote: "AUDITOR", eligible: 0 } });
    const m = move(c);
    expect(m.now).toBe("Two other people have to say yes: owners or auditors, at least one of them an auditor. Add 2 people below.");
    expect(m).toMatchObject({ people: true, known: [], audit: true });
    expect(m.act).toBeUndefined();
    const html = start.renderStartHere(c as never);
    expect(html).toContain('name="inviteUsername"');
    expect(html).toContain('name="inviteAuditor"');
    expect(html).not.toMatch(/name="inviteAuditor"[^>]*checked/);
    expect(html).toContain("This person may audit this workspace. Without that, their yes does not count here.");
    expect(html).toContain('data-a4-action="invite-member" class="a4-primary"');
    expect(html).not.toContain("Ask for sign-off");
  });

  test("alone with self-approval, adding anyone ends it, so the gate needs its full number of new people", () => {
    const m = move(ctx({ allowed: { addMember: { allowed: true } }, stage: "assemble", project: project({ stage: "assemble", step: "reviewed" }) },
      { selfApprovalAllowed: true, nextGate: { gate: "completion", required: 2, rolesAllowed: ["APPROVER", "OWNER"], roleVote: null, eligible: 1 } }));
    expect(m.now).toContain("Add 2 people below");
    expect(m.why).toContain("With another person here, others approve this plan. That stays so for the agents you have now, also when they leave.");
  });

  test("an open request the people cannot reach says the same, and that adding a person cancels it", () => {
    const readiness = { gates: { completion: { gateId: "g4", status: "PENDING", approvals: 0, required: 2 } },
      items: [{ id: "sod", status: "WAITING", reasonCodes: ["QUORUM_UNREACHABLE", "ELIGIBLE:1", "REQUIRED:2"], mandatory: true, acknowledged: null, nextAction: null }] };
    const m = move(ctx({ allowed: { addMember: { allowed: true } }, stage: "assemble", project: project({ stage: "assemble", step: "reviewed" }), gates: [{ gateId: "g4", request: { rolesAllowed: ["APPROVER"] } }] }, readiness));
    expect(m.now).toBe("Two other people have to say yes: approvers. Add one person below.");
    expect(m.audit).toBe(false);
    expect(m.why).toContain("cancels this request");
  });

  test("alone at an open two-approval gate, the panel never says both 'approve it yourself' and 'add people'", () => {
    const readiness = { selfApprovalAllowed: true, gates: { completion: { gateId: "g5", status: "PENDING", approvals: 1, required: 2 } },
      items: [{ id: "sod", status: "WAITING", reasonCodes: ["QUORUM_UNREACHABLE", "ELIGIBLE:1", "REQUIRED:2"], mandatory: true, acknowledged: null, nextAction: null }] };
    const c = ctx({ stage: "assemble", project: project({ stage: "assemble", step: "reviewed" }), allowed: { addMember: { allowed: true, reasonCodes: [] } },
      gates: [{ gateId: "g5", excludedKeys: ["LOCAL_USER:u1"], request: { rolesAllowed: ["APPROVER", "OWNER"] }, decisions: [{ decision: "APPROVE", username: "owner" }] }] }, readiness);
    const html = start.renderStartHere(c as never);
    expect(html).toContain("Add 2 people below");
    expect(html).not.toContain("so you approve this one yourself");
    expect(html).toContain("counts once and this approval needs 2");
    expect(html).not.toContain("Studio counts");
    expect(html).toContain('data-card="people"');
  });

  test("an approver who opens the project before the owner asks counts as one who can approve", async () => {
    const { workspace, owner, alice } = a4Workspace();
    const p = await A4Project.create(workspace, owner);
    await p.addMember(owner, alice);
    await p.proposeAspire(aspireAnswers({ riskTier: "high", governance: "regulated" }));
    const seen = async (viewer: Who) => (await p.get(viewer, "/readiness?stage=aspire")).body.data!.nextGate as { eligible: number; required: number };
    expect(await seen(owner)).toMatchObject({ required: 1, eligible: 1 });
    const forAlice = await seen(alice);
    expect(forAlice.eligible).toBeGreaterThanOrEqual(forAlice.required);
  });

  test("someone who is not an owner is told to ask one, with no form", () => {
    const c = ctx({ me: { userId: "u2", roles: ["APPROVER"] } }, { nextGate: { gate: "direction", required: 1, rolesAllowed: ["APPROVER"], roleVote: null, eligible: 0 } });
    expect(move(c).now).toContain("Ask an owner of this workspace to add somebody.");
    expect(start.renderStartHere(c as never)).not.toContain("inviteUsername");
  });

  test("after a person is added: their first password once and how they approve, with the link", () => {
    const text = start.invitedText({ memberAdded: true, firstPassword: "abcd-efgh", user: { username: "riya", workspaceRoles: ["APPROVER"] } });
    expect(text).toContain("riya is added and can decide on this plan.");
    expect(text).toContain("abcd-efgh");
    expect(start.invitedText({ memberAdded: true, firstPassword: "abcd-efgh", user: { username: "riya", workspaceRoles: ["APPROVER"] } }, true))
      .toBe("riya is added and can decide on this plan.");
    const existing = start.invitedText({ memberAdded: true, firstPassword: null, user: { username: "maya", created: false, workspaceRoles: ["OPERATOR"] } });
    expect(existing).toContain("cannot approve yet");
    expect(existing).toContain("People");
    expect(existing).not.toContain("can decide");
    const how = start.approverHowTo("http://127.0.0.1/console/a4Project?project=a4p_1&stage=aspire");
    expect(how).toContain("private window on this one");
    expect(how).toContain("http://127.0.0.1/console/a4Project?project=a4p_1&stage=aspire");
  });

  test("the preview and an open request count only people who can approve with their current workspace roles", async () => {
    const { workspace, owner, alice, bob } = a4Workspace();
    const p = await A4Project.create(workspace, owner);
    await p.addMember(owner, alice);
    await p.addMember(owner, bob);
    const access = (roles: ("OPERATOR" | "APPROVER" | "AUDITOR")[]) => setUserRoles({ workspace, username: "alice", roles });
    const check = async () => (await p.get(owner, "/readiness?stage=aspire")).body.data!;
    const shortage = async () => ((await check()).items as Array<{ id: string; reasonCodes: string[] }>).find((row) => row.id === "sod")!.reasonCodes;
    await p.proposeAspire();
    revokeUser({ workspace, username: "bob" });
    access(["OPERATOR"]);
    expect((await check()).nextGate).toMatchObject({ eligible: 0 });
    access(["AUDITOR"]);
    expect((await check()).nextGate).toMatchObject({ eligible: 0, rolesAllowed: ["APPROVER", "OWNER"] });
    access(["APPROVER"]);
    expect((await check()).nextGate).toMatchObject({ eligible: 1 });
    const gate = await p.openGate(owner);
    access(["OPERATOR"]);
    expect(await shortage()).toEqual(["QUORUM_UNREACHABLE", "ELIGIBLE:0", "REQUIRED:1"]);
    expect((await p.decide(alice, gate)).status).toBe(403);
    access(["APPROVER"]);
    expect(await shortage()).not.toContain("QUORUM_UNREACHABLE");
    expect((await p.decide(alice, gate)).status).toBe(201);
  });

  test("a missing auditor is visible even when there are two owners who can vote", () => {
    const c = ctx({ stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), allowed: { addMember: { allowed: true } } },
      { nextGate: { gate: "completion", required: 2, rolesAllowed: ["OWNER", "AUDITOR"], roleVote: "AUDITOR", eligible: 2, missingRoleVotes: ["AUDITOR"] } });
    const m = move(c);
    expect(m.now).toBe("Two other people have to say yes: owners or auditors, at least one of them an auditor. Add an auditor below.");
    expect(m).toMatchObject({ people: true, audit: true });
    const owners = move({ ...c, readiness: { ...c.readiness, nextGate: { gate: "completion", required: 1, rolesAllowed: ["OWNER"], roleVote: null, eligible: 0 } } } as never);
    expect(owners.now).toContain("Give somebody this role under People.");
    expect(owners.act?.href).toBe("./users");
    expect(owners.people).toBeUndefined();
  });

  test("a recorded vote does not count as another available reviewer", () => {
    const gate = { gateId: "g4", status: "PENDING", approvals: 1, required: 2, request: { rolesAllowed: ["APPROVER", "OWNER"] },
      decisions: [{ username: "sam", decision: "APPROVE_EXECUTE" }] };
    const c = ctx({ stage: "assemble", project: project({ stage: "assemble", step: "reviewed" }), gates: [gate], me: { roles: ["APPROVER"] } },
      { gates: { completion: gate }, items: [{ id: "sod", status: "WAITING", reasonCodes: ["QUORUM_UNREACHABLE", "ELIGIBLE:1", "REQUIRED:2"] }] });
    expect(move(c).now).toBe("1 of 2 said yes. One other person has to say yes: an approver or an owner. Ask an owner of this workspace to add somebody.");
    expect(start.renderWhoApproves(c as never, gate)).toContain("0 other reviewers can approve");
  });

  test("when only an auditor can finish, only an eligible auditor gets the approval prompt", async () => {
    const gate = { gateId: "g8", status: "PENDING", approvals: 1, required: 2, excludedKeys: [], request: { rolesAllowed: ["OWNER", "AUDITOR"] } };
    const ready = { gates: { completion: gate }, items: [{ id: "gate.required_reviews", status: "WAITING", reasonCodes: ["REQUIRED_REVIEW_PENDING", "role_vote:AUDITOR"] }] };
    const decide = { allowed: true, reasonCodes: [] };
    const owner = { userId: "u3", roles: ["OWNER"] };
    const auditor = { userId: "u4", roles: ["AUDITOR"] };
    const common = { stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), gates: [gate], allowed: { decide } };
    const hint = move(ctx({ ...common, me: owner }, ready));
    expect(hint.now).toContain("An auditor must give the last approval");
    expect(hint.act?.focus).toBeUndefined();
    expect(approveOffer(decide, gate, ready, owner)).toMatchObject({ allowed: false });
    expect(approveOffer(decide, gate, ready, auditor)).toBe(decide);
    expect(move(ctx({ ...common, me: auditor }, ready)).act?.focus).toContain("reason");
    expect(approveOffer(decide, gate, ready, owner, true)).toBe(decide);
    expect(approveOffer(decide, { ...gate, approvals: 0 }, ready, owner)).toBe(decide);
    const request = async (path: string) => path.endsWith("/gates") ? [gate] : { ...ready, allowed: { decide } };
    expect(await who.approvalWaiting([common.project], owner, request)).toBeNull();
    expect(await who.approvalWaiting([common.project], auditor, request)).toMatchObject({ kind: "completion" });
  });

  test("the final vote requires an auditor even when another owner is available", () => {
    const gate = { gateId: "g8", status: "PENDING", approvals: 1, required: 2, request: { rolesAllowed: ["OWNER", "AUDITOR"] },
      decisions: [{ username: "sam", decision: "APPROVE_EXECUTE" }] };
    const c = ctx({ stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), gates: [gate], me: { roles: ["APPROVER"] } },
      { gates: { completion: gate }, items: [{ id: "sod", status: "WAITING", reasonCodes: ["QUORUM_UNREACHABLE", "ELIGIBLE:2", "REQUIRED:2", "ROLE_MISSING:AUDITOR"] }] });
    const html = start.renderWhoApproves(c as never, gate);
    expect(html).not.toContain("1 other reviewer can approve");
    expect(html).toContain("An auditor still needs to approve");
    expect(move(c).now).toMatch(/^1 of 2 said yes\..* add an auditor\.$/);
  });

  test("an available request includes the number of reviewers before the user sends it", () => {
    const choice = move(ctx({}, { nextGate: { gate: "direction", required: 2, rolesAllowed: ["APPROVER", "OWNER"], roleVote: null, eligible: 3 } }));
    expect(choice.now).toContain("2 reviewers");
    expect(choice.act?.press).toBe("request-direction");
  });

  test("Studio's readiness carries the next gate's quorum before it is requested", async () => {
    const { workspace, owner } = a4Workspace({ solo: true });
    const solo = await A4Project.create(workspace, owner);
    await solo.proposeAspire(aspireAnswers({ riskTier: "high", governance: "regulated" }));
    expect((await solo.get(owner, "/readiness?stage=aspire")).body.data!.nextGate).toEqual({ gate: "direction", required: 1, rolesAllowed: ["APPROVER", "OWNER"], roleVote: null, eligible: 0 });
    const created = await a4(workspace, owner, "POST", "/api/v1/a4/projects", { clientRequestId: requestId(), name: "Practice", expertise: "novice", practice: true });
    const practice = new A4Project(workspace, created.body.data!.projectId as string, owner);
    practice.head = created.body.data!.seq as number;
    await practice.proposeAspire(aspireAnswers({ riskTier: "high", governance: "regulated" }));
    expect((await practice.get(owner, "/readiness?stage=aspire")).body.data!.nextGate).toMatchObject({ gate: "direction", required: 1, eligible: 1 });
  });
});

describe("Assemble: from Build to closing the build session to Review", () => {
  const clientRequestId = randomUUID(), taskId = nativeTaskId("session:u1", clientRequestId);
  const planned = { planTaskId: "p1", taskId, ownerKey: "LOCAL_USER:u1", ownerUsername: "owner",
    start: { clientRequestId, agentId: "helper", provider: "stub", prompt: "Build the practice example", tools: "none", maxSteps: 8, maxTokens: 1024 } };
  const state = { project: { stage: "assemble", step: "built", agent_id: "helper" },
    revisions: [{ stage: "assemble", revision_no: 3, spec_json: JSON.stringify({ build: { sessions: [planned] } }) }] };
  const native = (taskState: string) => ({ principalId: "session:u1", demo: false, service: { poll: () => ({ task: { clientRequestId, taskId, agentId: "helper", provider: "stub",
    model: null, tools: "none", toolsDigest: null, validationSelection: null, maxSteps: 8, maxTokens: 1024, state: taskState, sessionId: "s1", canResume: false } }) } });
  const owner = { key: "LOCAL_USER:u1" };

  test("Studio holds Review while the session is open, and lets it run once it is closed", () => {
    expect(reviewRefusals(native("idle") as never, state as never, owner as never, "no-workspace")).toEqual(["BUILD_SESSION_OPEN"]);
    expect(reviewRefusals(native("running") as never, state as never, owner as never, "no-workspace")).toEqual(["BUILD_RUNNING"]);
    const { workspace } = a4Workspace({ solo: true });
    expect(reviewRefusals(native("closed") as never, state as never, owner as never, workspace)).toEqual(["BUILD_SESSION_MISMATCH"]);
    const descriptors = new NativeTaskDescriptors(workspace);
    descriptors.lock(() => descriptors.write({ kind: "amc/studio-native-task/v1", taskId, principalId: "session:u1",
      agentId: "helper", provider: "stub", demo: false, sessionId: "s1", model: null, tools: "none", toolsDigest: null,
      maxSteps: 8, maxTokens: 1024, createdAt: 1, updatedAt: 2, revision: 1, pendingTurn: false, closed: true,
      submissions: [{ clientRequestId, revision: 1, bodyHash: taskBodyHash(planned.start) }] }));
    expect(reviewRefusals(native("closed") as never, state as never, owner as never, workspace)).toEqual([]);
    expect(reviewRefusals(native("closed") as never, state as never, { key: "LOCAL_USER:u2" } as never, "no-workspace")).toEqual(["SESSION_OWNER_REQUIRED"]);
    expect(reviewRefusals(native("idle") as never, { ...state, project: { ...state.project, step: "reviewed" } } as never, owner as never, "no-workspace")).toEqual([]);
  });

  test("a failed build session while residency holds every session names that reason, not the resume loop", () => {
    const ws = mkdtempSync(join(tmpdir(), "amc-walk-residency-")), checkpoints = mkdtempSync(join(tmpdir(), "amc-walk-residency-checkpoints-"));
    try {
      vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", checkpoints);
      mkdirSync(join(ws, ".amc", "residency"), { recursive: true });
      writeFileSync(join(ws, ".amc", "residency", "destinations.yaml"), "schemaVersion: amc.residency-destinations/v1\n"); // no signature
      expect(reviewRefusals(native("failed") as never, state as never, owner as never, ws)).toEqual(["NATIVE_RESIDENCY_REFUSED"]);
      const c = ctx({ stage: "assemble", project: project({ stage: "assemble", step: "built" }), stageRevision: { spec: { build: { sessions: [planned] } } },
        allowed: { review: { allowed: false, reasonCodes: ["NATIVE_RESIDENCY_REFUSED"] } } });
      expect(move(c).now).toContain("amc residency status");
      expect(move(c).now).not.toContain("resume");
    } finally {
      vi.unstubAllEnvs();
      for (const dir of [ws, checkpoints]) rmSync(dir, { recursive: true, force: true });
    }
  });

  test.each([
    ["running", "BUILD_RUNNING", "still running"],
    ["failed", "BUILD_FAILED", "did not finish"],
    ["released", "BUILD_SESSION_OPEN", "Close the build session"]
  ])("Setup keeps the person at a %s run until the check can go ahead", (taskState, code, words) => {
    const { workspace } = a4Workspace({ solo: true });
    const reasonCodes = reviewRefusals(native(taskState) as never, state as never, owner as never, workspace);
    expect(reasonCodes).toEqual([code]);
    const c = ctx({ stage: "assemble", project: project({ stage: "assemble", step: "built" }),
      stageRevision: { spec: { build: { sessions: [planned] } } }, allowed: { review: { allowed: false, reasonCodes } } });
    expect(move(c).now).toContain(words);
    expect(move(c).act?.href).toContain("task=" + taskId);
    expect(move(c).act?.press).toBeUndefined();
    expect(move({ ...c, allowed: { review: { allowed: true, reasonCodes: [] } } }).act?.press).toBe("review");
  });

  test("the panel names the step, Close the build session, and opens that session's own page", () => {
    const c = ctx({ stage: "assemble", project: project({ stage: "assemble", step: "built" }), stageRevision: { spec: { build: { sessions: [planned] } } },
      allowed: { review: { allowed: false, reasonCodes: ["BUILD_SESSION_OPEN"] } } });
    const m = move(c);
    expect(m.act?.label).toBe("Close the build session");
    expect(m.act?.href).toBe(`./native-tasks?agent=helper&task=${taskId}&project=a4p_1`);
    expect(m.now).toContain("Back to the agent project");
    expect(move({ ...c, allowed: { review: { allowed: true, reasonCodes: [] } } }).act?.press).toBe("review");
  });
});

test("Use an example never fills what an Industry Pack suggests, the risk level least of all", () => {
  const example = start.exampleFor("aspire", PACK_FIELDS);
  expect(example).not.toHaveProperty("riskTier");
  expect(Object.keys(packAnswers({ riskTier: "critical", stationId: "health", regulatoryBasis: [], id: "x" })).sort()).toEqual([...PACK_FIELDS].sort());
  expect(start.exampleFor("aspire")).toHaveProperty("riskTier", "low");
});

test("Add a person for an existing account says what to do about a forgotten first password", () => {
  const html = start.addedPersonHtml({ firstPassword: null, user: { username: "maya" }, notes: ["maya already had an account, so ..."] });
  expect(html).toContain("AMC cannot show the old one");
  // The command without --as-user asks for the password that maya no longer has, so the page names the button.
  expect(html).toMatch(/opens Users, presses New password beside\s+maya and tells them the new one/);
  expect(html).not.toContain("so ...");
});

test("amc a4 readiness gives a record a later step makes plain words", () => {
  expect(notReadyWords({ id: "preset_signed", reasonCodes: ["PRODUCED_AT_BUILD"] })).toBe("Not made yet: AMC records it when you run Build at this stage.");
  expect(notReadyWords({ id: "release_proposed", reasonCodes: ["NOT_PROPOSED"] })).toBe("Not made yet: AMC records it when you run Propose at this stage.");
  expect(notReadyWords({ id: "plan_compiled", reasonCodes: ["PRODUCED_AT_UNDERSTAND"], nextAction: { label: "Run Understand to compile the plan" } }))
    .toBe("Run Understand to compile the plan");
});

test("Home leads an approver straight to the approval that waits for them", () => {
  const row = { projectId: "a4p_9", name: "Invoice helper", stage: "assemble", step: "reviewed" };
  const html = start.homeCardHtml({ projects: [row], waiting: { project: row, kind: "completion" } } as never);
  expect(html).toContain("An approval waits for you");
  expect(html).toContain('href="./a4Project?project=a4p_9&stage=assemble">Open the approval</a>');
  expect(start.homeCardHtml({ projects: [row] } as never)).toContain("Continue Invoice helper");
});

test("agent files that changed underneath are said in words, with the way on, not as an item id", () => {
  const drifted = { id: "resources.current", status: "BLOCKED", mandatory: true, reasonCodes: ["RESOURCE_DRIFTED", "context.promptPackSha256"], acknowledged: null, nextAction: null };
  const later = move(ctx({ project: project({ step: "proposed" }) }, { items: [drifted] }));
  expect(later.now).toContain("change any answer under Ask and press Save answers");
  expect(later.now).not.toContain("resources.current");
  const asking = move(ctx({ project: project({ step: "asked" }) }, { items: [drifted] }));
  expect(asking.now).not.toContain("Something blocks this stage");
});

test("the second request that applies what was built: an approver is asked for it, the owner who built waits with the link", () => {
  const readiness = { gates: { completion: { gateId: "g7", status: "QUORUM_MET" } },
    items: [{ id: "effect_gate", status: "WAITING", mandatory: false, reasonCodes: ["APPROVAL_REQUEST:r1:d1", "APPROVAL_STATUS:PENDING"], acknowledged: null, nextAction: null }] };
  const base = { stage: "assemble", project: project({ stage: "assemble", step: "reviewed" }), gates: [{ gateId: "g7", excludedKeys: ["LOCAL_USER:u1"] }] };
  const approver = move(ctx({ ...base, me: { userId: "u2", roles: ["APPROVER"] }, allowed: { requestChanges: { allowed: true, reasonCodes: [] } } }, readiness));
  expect(approver.now).toContain("Your approval is needed on a second request");
  expect(approver.act?.focus).toBe('[data-card="effect"] [name="engine-reason"]');
  const owner = move(ctx({ ...base, allowed: { requestChanges: { allowed: true, reasonCodes: [] } } }, readiness));
  expect(owner.now).toContain("Waiting for the project's approvers");
  expect(owner.act?.copy).toBe(true);
  const row = { projectId: "a4p_9", name: "Helper", stage: "assemble", step: "reviewed" };
  expect(start.homeCardHtml({ projects: [row], waiting: { project: row, kind: "effect" } } as never)).toContain("second request, which applies what was built");
});

test("Adapt's context probe comes before the completion request, so it never cancels approvals already given", () => {
  const probe = { id: "context_reaches_runtime_frame", status: "WAITING", mandatory: true, reasonCodes: [], acknowledged: null, nextAction: { label: "Run the context probe" } };
  const m = move(ctx({ stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), allowed: { progress: { reasonCodes: ["GATE_PENDING", "context_reaches_runtime_frame"] } } },
    { items: [probe] }));
  expect(m.act?.press).toBe("probe");
  expect(m.why).toContain("cancel the approvals");
});

test("a one-approval step says that later steps need two such people", () => {
  const m = move(ctx({ allowed: { addMember: { allowed: true } } }, { nextGate: { gate: "direction", required: 1, rolesAllowed: ["APPROVER", "OWNER"], roleVote: null, eligible: 0 } }));
  expect(m.now).toBe("Somebody else has to say yes: an approver or an owner. Add one person below. Later parts need two people.");
});

test("a regulated plan with unknown facts sends the person to the first fact to answer, in words", () => {
  const items = [{ id: "plan_unresolved", status: "WAITING", mandatory: true, reasonCodes: ["PLAN_MISSING_FACTS", "REGULATED_READY_PLAN_ONLY"], acknowledged: null, nextAction: { label: "A regulated project activates only a ready plan: answer the missing facts" } },
    { id: "plan_no_missing_facts", status: "WAITING", mandatory: false, reasonCodes: ["PLAN_MISSING_FACTS", "ANSWER_NEEDED:jurisdictions", "ANSWER_NEEDED:useCases"], acknowledged: null, nextAction: null }];
  const m = move(ctx({ stage: "adapt", project: project({ stage: "adapt", step: "proposed" }), allowed: { ask: { allowed: true } } }, { items }));
  expect(m.now).toContain("What does it do? Where does it work?");
  expect(m.why).toContain("This plan is strict");
  expect(m.act).toEqual({ label: "Answer", href: "./a4?new=1&project=a4p_1&part=rules&ask=useCases,jurisdictions" });
});

test("the signed plan, the workspace decision and the switch are three different steps", () => {
  const base = { stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), gates: [{ gateId: "g8", excludedKeys: [] }],
    allowed: { progress: { allowed: true, reasonCodes: [] }, openEffect: { allowed: true, reasonCodes: [] } } };
  const gates = { completion: { gateId: "g8", status: "QUORUM_MET" } };
  const signed = ctx(base, { gates, items: [
    { id: "plan_review_opened", status: "WAITING", reasonCodes: ["EFFECT_GATE_NOT_OPEN"] },
    { id: "plan_activated", status: "READY", reasonCodes: ["PLAN_SIGNED_NOT_ACTIVATED"] }
  ] });
  expect(move(signed).now).toContain("before you finish");
  const html = start.renderStartHere(signed as never);
  expect(html).toContain("Review workspace rules");
  expect(html).toContain("Finish with signed plan only");
  const requested = (state: string, bound = true) => ctx({ ...base, revision: { revisionNo: 4 }, project: { ...base.project,
    planStorage: { matchesReview: true, approvalRequestId: "review" } } }, {
    bindingDigest: "c".repeat(64), gates: { completion: { ...gates.completion, revisionNo: 4,
      ...(bound ? { bindingDigest: "a".repeat(64) } : {}) } }, items: [
    { id: "plan_review_opened", status: "READY", reasonCodes: ["EFFECT_GATE_OPENED", "APPROVAL_REQUEST:review:sha", state] },
    { id: "plan_activated", status: "READY", reasonCodes: ["ACTIVATED_AT_COMPLETION"] }
  ] });
  expect(move(requested("REVIEW_STATUS_NOT_READ")).act?.press).toBeUndefined();
  expect(move(requested("APPROVAL_STATUS:PENDING")).act?.press).toBeUndefined();
  const voted = requested("APPROVAL_STATUS:QUORUM_MET");
  expect(move(requested("APPROVAL_STATUS:QUORUM_MET", false)).act).toBeUndefined();
  expect(move({ ...voted, readiness: { ...voted.readiness, bindingDigest: undefined } }).act).toBeUndefined();
  expect(move({ ...voted, revision: { revisionNo: 5 } }).act).toBeUndefined();
  expect(move({ ...voted, allowed: { progress: { allowed: false, reasonCodes: ["PRINCIPAL_ROLE_INSUFFICIENT"] } } }).act).toBeUndefined();
  expect(move(voted).act).toEqual({ label: "Apply rules to every agent", press: "complete" });
  expect(start.renderStartHere(voted as never)).toContain('data-reviewers-for="review" disabled');
});

test("a regulated Adapt: the plan review is opened, then its approvers are asked on the Plan activation card", () => {
  const base = { stage: "adapt", project: project({ stage: "adapt", step: "reviewed" }), gates: [{ gateId: "g8", excludedKeys: ["LOCAL_USER:u1"] }] };
  const met = { completion: { gateId: "g8", status: "QUORUM_MET" } };
  const opening = move(ctx({ ...base, allowed: { progress: { reasonCodes: ["plan_activated"] } } },
    { gates: met, items: [{ id: "plan_review_opened", status: "WAITING", mandatory: false, reasonCodes: ["EFFECT_GATE_NOT_OPEN"], acknowledged: null, nextAction: null }] }));
  expect(opening.act).toEqual({ label: "Open the plan review", press: "open-effect" });
  const heldForStorage = (roles: string[]) => move(ctx({ ...base, project: { ...base.project, destinationRegistry: "missing" },
    me: { roles }, allowed: { progress: { reasonCodes: ["plan_activated"] } } },
  { gates: met, items: [{ id: "plan_review_opened", status: "WAITING", mandatory: false, reasonCodes: ["EFFECT_GATE_NOT_OPEN"] }] }));
  expect(heldForStorage(["OWNER"]).act).toEqual({ label: "Check storage settings", focus: '[data-card="activation"]' });
  expect(heldForStorage(["APPROVER"]).act).toBeUndefined();
  const opened = { gates: met, items: [{ id: "plan_review_opened", status: "READY", mandatory: false, reasonCodes: ["EFFECT_GATE_OPENED", "APPROVAL_STATUS:PENDING"], acknowledged: null, nextAction: null },
    { id: "plan_activated", status: "READY", mandatory: true, reasonCodes: ["ACTIVATED_AT_COMPLETION"], acknowledged: null, nextAction: null }] };
  const approver = move(ctx({ ...base, me: { userId: "u2", roles: ["APPROVER", "AUDITOR"] }, allowed: { requestChanges: { allowed: true, reasonCodes: [] } } }, opened));
  expect(approver.now).toContain("which activates the plan");
  expect(approver.act?.focus).toBe('[data-card="activation"] [name="engine-reason"]');
  const changed = { ...base, project: { ...base.project, destinationRegistry: "verified", planStorage: { status: "REVIEW_CHANGED", matchesReview: false } } };
  for (const stage of ["PENDING", "QUORUM_MET"]) {
    const stale = { ...opened, items: opened.items.map(row => ({ ...row, reasonCodes: row.reasonCodes.map(code =>
      code === "APPROVAL_STATUS:PENDING" ? "APPROVAL_STATUS:" + stage : code) })) };
    const owner = move(ctx({ ...changed, allowed: { openEffect: { allowed: true, reasonCodes: [] } } }, stale));
    expect(owner.act?.press).toBe("open-effect");
    const wait = move(ctx({ ...changed, me: { userId: "u2", roles: ["APPROVER"] } }, stale));
    expect(wait.act?.focus).toBeUndefined();
    expect(wait.now).toContain("fresh plan review");
  }
  const outdated = move(ctx({ ...changed, inboxReviewId: "different-request" }, opened));
  expect(outdated.now).toContain("replaced");
  expect(outdated.act).toBeUndefined();
  // A non-regulated Adapt completes without the plan review.
  expect(move(ctx(base, { gates: met, items: [{ id: "plan_review_opened", status: "WAITING", mandatory: false, reasonCodes: ["EFFECT_GATE_NOT_OPEN"], acknowledged: null, nextAction: null }] })).act?.press)
    .toBe("complete");
});
