import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { approvalConsumptionPaths } from "../../src/approvals/approvalChainStore.js";
import { deliverApprovalLifecycle } from "../../src/approvals/approvalDelivery.js";
import { contextReasonCode, parseApprovalInboxStatus, summarizeApprovalInbox } from "../../src/approvals/approvalInbox.js";
import { approvalPolicyPath, approvalPolicySigPath, defaultApprovalPolicy, evaluateApprovalRequestPolicy,
  intersectApprovalRules, loadApprovalPolicy, loadVerifiedApprovalPolicy } from "../../src/approvals/approvalPolicyEngine.js";
import { decideThroughApprovalsEngine, type EngineApprovalInput } from "../../src/approvals/seam/engineAnswerer.js";
import { waitingList } from "../../src/approvals/waitingList.js";
import { actionPolicyRuleSchema } from "../../src/governor/actionPolicySchema.js";
import { integrationsConfigSchema } from "../../src/integrations/integrationSchema.js";
import { integrationsConfigPath, prepareIntegrationEdit } from "../../src/integrations/integrationStore.js";
import { folderChatMode, taskApprovalOptions } from "../../src/studio/folderChatApproval.js";
import { nativeTaskId, taskDescriptorSchema } from "../../src/studio/nativeTaskDescriptors.js";
import { ASSEMBLE_ANSWERS, Journey } from "../a4/a4Journey.js";
import { a4Workspace, A4Project, routerSession } from "../a4/a4Harness.js";
import { cleanupGovernanceFixtures, governanceFixture } from "../governor/governanceFixture.js";

const LOADED_MS = 120_000;
afterEach(() => { vi.restoreAllMocks(); cleanupGovernanceFixtures(); });

function request(workspace: string): EngineApprovalInput {
  return { workspace, agentId: "default", approvalId: "apr_" + randomUUID(),
    ask: { toolName: "process.spawn", toolCallId: "desk-call", actionClass: "WRITE_HIGH", riskTier: "high",
      question: "Publish the desk report?", intentPayload: { report: "fictional" } },
    runtime: { now: () => Number.MAX_SAFE_INTEGER, sleep: async () => { throw new Error("Unexpected wait"); } } };
}

test("approval floors intersect roles, lifetimes and each independent assurance limit", () => {
  const policy = defaultApprovalPolicy();
  const tool = { ...policy.approvalPolicy.actionClasses.WRITE_LOW!, requireAssurancePacks: {
    desk: { minScore: 80, maxSucceeded: 3 } } };
  const floor = { ...policy.approvalPolicy.actionClasses.WRITE_HIGH!, rolesAllowed: ["OWNER" as const],
    requireAssurancePacks: { desk: { minScore: 60, maxSucceeded: 1 }, review: { minScore: 75, maxSucceeded: 0 } } };
  const combined = intersectApprovalRules(tool, floor);
  expect(combined).toMatchObject({ requiredApprovals: 2, rolesAllowed: ["OWNER"], requireDistinctUsers: true, ttlMinutes: 15,
    requireAssurancePacks: { desk: { minScore: 80, maxSucceeded: 1 }, review: { minScore: 75, maxSucceeded: 0 } } });
  expect(() => intersectApprovalRules({ ...tool, rolesAllowed: ["APPROVER"] }, floor)).toThrow("no eligible role");
  const read = policy.approvalPolicy.actionClasses.READ_ONLY!;
  expect(intersectApprovalRules(read, { ...read, rolesAllowed: [] })).not.toHaveProperty("requireAssurancePacks");
  const evaluate = (policySignatureValid: boolean) => evaluateApprovalRequestPolicy({ actionClass: "WRITE_LOW",
    policySignatureValid, policy: { approvalPolicy: { ...policy.approvalPolicy, actionClasses: { WRITE_LOW: combined } } } });
  expect(evaluate(true).conditionResults.slice(-2).map(item => item.expected)).toEqual([
    "score >= 80; succeeded <= 1", "score >= 75; succeeded <= 0"
  ]);
  expect(evaluate(false)).toMatchObject({ outcome: "deny", allowed: false });
});

test("sensitive actions keep evidence requirements and cannot use undeclared evidence gates", () => {
  const rule = { actionClass: "WRITE_HIGH", sensitive: true, minEffectiveQuestionLevels: { "AMC-1.7": 3 } };
  expect(() => actionPolicyRuleSchema.parse({ ...rule, executeOnApproval: true })).toThrow("Sensitive classes cannot waive evidence");
  expect(() => actionPolicyRuleSchema.parse({ ...rule, evidenceLogic: { gate: "maturity:AMC-1.8" } })).toThrow(/evidenceLogic/);
  expect(actionPolicyRuleSchema.parse({ ...rule, evidenceLogic: { gate: "maturity:AMC-1.7" } }).sensitive).toBe(true);
});

test("a folder chat loses its per-action mode if its policy no longer verifies", () => {
  const { workspace } = governanceFixture();
  const actor = { principalId: "session:LOCAL_USER:desk", agentId: "default", demo: false };
  const page = { ...actor, pageChat: true as const };
  expect(folderChatMode(workspace, actor)).toEqual({});
  expect(folderChatMode(workspace, { ...page, demo: true })).toEqual({});
  expect(folderChatMode(workspace, page)).toEqual({ approvalMode: "default" });
  const clientRequestId = randomUUID();
  const task = taskDescriptorSchema.parse({ ...actor, kind: "amc/studio-native-task/v1", taskId: nativeTaskId(actor.principalId, clientRequestId),
    sessionId: null, provider: "stub", model: null, tools: "workspace", toolsDigest: "b".repeat(64),
    maxSteps: 1, maxTokens: 1024, createdAt: Date.now(), updatedAt: Date.now(), revision: 1, pendingTurn: true, closed: false,
    submissions: [{ clientRequestId, bodyHash: "c".repeat(64), revision: 1 }], approvalMode: "default" });
  expect(taskApprovalOptions(workspace, task)).toEqual({ approvalMode: "default" });
  expect(taskApprovalOptions(workspace, { ...task, tools: "none" })).toEqual({});
  expect(loadApprovalPolicy(workspace)).toEqual(defaultApprovalPolicy());
  expect(() => loadApprovalPolicy(workspace, "absent.yaml")).toThrow("approval policy not found");
  writeFileSync(approvalPolicySigPath(workspace), "");
  expect(loadVerifiedApprovalPolicy(workspace)).toMatchObject({ policy: null, verdict: "unsigned", reason: "approval policy signature missing" });
  expect(folderChatMode(workspace, page)).toEqual({});
  expect(taskApprovalOptions(workspace, task)).toEqual({ approveTools: "WRITE_HIGH", approveRisk: "high" });
  expect(approvalPolicySigPath(workspace)).toBe(approvalPolicyPath(workspace) + ".sig");
}, LOADED_MS);

test("decision history distinguishes the gate voter from its author after it leaves the waiting list", async () => {
  const { workspace, owner, alice } = a4Workspace();
  const project = await A4Project.create(workspace, owner);
  await project.proposeAspire();
  const gate = await project.openGate(owner);
  const history = (who: { userId: string }, view: "asked" | "decided") =>
    waitingList(workspace, { workspace, principalId: "session:LOCAL_USER:" + who.userId }, undefined, { view }).items;
  expect(history(alice, "decided")).toEqual([]);
  expect((await project.decide(alice, gate)).status).toBe(201);
  expect(history(alice, "decided")).toMatchObject([{ id: gate.gateId, you: "decided", decided: [{ username: "alice" }] }]);
  expect(history(owner, "asked")).toMatchObject([{ id: gate.gateId, askedBy: { you: true }, received: 1 }]);
  expect(history(owner, "decided")).toEqual([]);
}, LOADED_MS);

test("withdrawal before creation records nothing, while a deadline cancels the pending request", async () => {
  const { workspace } = governanceFixture();
  const input = request(workspace);
  const early = await decideThroughApprovalsEngine({ ...input, ask: { ...input.ask, signal: AbortSignal.abort() } });
  expect(early).toMatchObject({ answer: "unavailable", approvalRequestId: null, reason: "withdrawn before the approval was raised" });
  expect(summarizeApprovalInbox({ workspace }).requested).toBe(0);
  const late = await decideThroughApprovalsEngine(input);
  expect(late).toMatchObject({ answer: "unavailable", reason: "approval expired with 0/2 approvals" });
  expect(summarizeApprovalInbox({ workspace })).toMatchObject({ requested: 1, approved: 0, cancelled: 1 });
  expect(summarizeApprovalInbox({ workspace, windowStartTs: 0, windowEndTs: 1 }).requested).toBe(0);
  expect(parseApprovalInboxStatus(" cancelled ")).toBe("CANCELLED");
  expect(() => parseApprovalInboxStatus("unknown")).toThrow("Invalid approval status");
  expect(contextReasonCode("tools hash mismatch")).toBe("TOOLS_UNTRUSTED");
  expect(contextReasonCode("budgets signature")).toBe("BUDGETS_UNTRUSTED");
}, LOADED_MS);

test("a lost approval record stays unavailable even when the connector warning cannot be reported", async () => {
  const { workspace } = governanceFixture();
  writeFileSync(integrationsConfigPath(workspace), "invalid: [");
  const reported = vi.fn();
  const warn = process.emitWarning.bind(process);
  vi.spyOn(process, "emitWarning").mockImplementation((message, ...args) => {
    if (String(message).includes("Could not queue the connector notification")) {
      reported();
      throw new Error("Warning sink closed");
    }
    Reflect.apply(warn, process, [message, ...args]);
  });
  const input = request(workspace);
  const outcome = await decideThroughApprovalsEngine({ ...input, onRaised: approvalRequestId => {
    const paths = approvalConsumptionPaths({ workspace, agentId: input.agentId, approvalRequestId });
    writeFileSync(paths.request, "unreadable");
  } });
  expect(outcome).toMatchObject({ answer: "unavailable", reason: expect.stringContaining("could not be read back") });
  await vi.waitFor(() => expect(reported).toHaveBeenCalled(), { timeout: 60_000 });
}, LOADED_MS);

test("disabled notification channels are reported in order, and revoked publishing stops delivery", async () => {
  const { workspace } = governanceFixture();
  const config = integrationsConfigSchema.parse({ integrations: { version: 1,
    channels: ["zulu", "alpha"].map(id => ({ id, type: "webhook", enabled: false, url: "https://desk.invalid/" + id,
      secretRef: "vault:integrations/" + id })), routing: { APPROVAL_CANCELLED: ["zulu", "alpha"] } } });
  await prepareIntegrationEdit(workspace, () => config).publish(() => {});
  const { approvalRequestId } = await decideThroughApprovalsEngine(request(workspace));
  expect(approvalRequestId).toBeTruthy();
  const params = { workspace, approvalRequestId: approvalRequestId!, trigger: "CANCELLED" as const };
  expect(await deliverApprovalLifecycle(params)).toMatchObject({ status: "SKIPPED", notificationOnly: true,
    proofEligible: false, skipped: ["alpha:disabled", "zulu:disabled"] });
  const revoked = new Error("Authority withdrawn");
  let calls = 0;
  await expect(deliverApprovalLifecycle(params, { beforePublish() {
    if (++calls === 3) throw revoked;
  } })).rejects.toBe(revoked);
  const missing = { ...params, approvalRequestId: "apprreq_" + "f".repeat(32) };
  expect(await deliverApprovalLifecycle(missing)).toMatchObject({ status: "BLOCKED", reasonCode: "REQUEST_INTEGRITY_INVALID" });
  let allowed = true;
  await expect(deliverApprovalLifecycle(missing, { beforePublish() {
    if (!allowed) throw revoked;
    allowed = false;
  } })).rejects.toMatchObject({ name: "ApprovalRequestContinuationError", primaryCause: revoked });
}, LOADED_MS);

test("a pending project step offers the decision to an eligible member and keeps the project private from a namesake", async () => {
  const j = await Journey.start();
  await j.throughAspire();
  await j.propose("assemble", ASSEMBLE_ANSWERS);
  expect((await j.complete("assemble", await j.approve("assemble", "direction"))).status).toBe(200);
  await j.build("assemble");
  const gate = await j.approve("assemble", "completion");
  const id = await j.openEffect("assemble", "completion", gate, []);
  const { workspace, bob } = j.t;
  const item = (principalId: string) => waitingList(workspace, { workspace, principalId }).items.find(row => row.id === id);
  expect(item("session:LOCAL_USER:" + bob.userId)).toMatchObject({
    kind: "step", projectId: j.p.projectId, stage: "assemble", you: "decide"
  });
  routerSession(workspace, "elsewhere", "bob", ["APPROVER"]);
  const outside = item("session:WORKSPACE_ROUTER:elsewhere");
  expect(outside).toMatchObject({ kind: "step", you: "no_role", why: ["A4_NOT_A_MEMBER"] });
  expect(outside).not.toHaveProperty("projectName");
  expect(outside).not.toHaveProperty("projectId");
}, LOADED_MS);
