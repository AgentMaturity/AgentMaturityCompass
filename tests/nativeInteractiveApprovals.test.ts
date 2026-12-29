import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { defaultActionPolicy, initActionPolicy } from "../src/governor/actionPolicyEngine.js";
import { withWorkingYes } from "../src/setup/startingRules.js";
import { writeRuntimeFirewallPolicy } from "../src/runtime/firewall.js";
import { getAgentPaths } from "../src/fleet/paths.js";
import { writeAnchoredRun } from "./helpers/sealedRun.js";
import { writeProvenancedAssuranceReport } from "./helpers/provenancedAssurance.js";
import { initApprovalPolicy, defaultApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { initToolsConfig } from "../src/toolhub/toolhubValidators.js";
import { initBudgets } from "../src/budgets/budgets.js";
import { approvalStatusPayload, createApprovalForIntent, decideApprovalForIntent, verifyApprovalForExecution } from "../src/approvals/approvalEngine.js";
import { getApprovalInboxItem } from "../src/approvals/approvalInbox.js";
import { approvalConsumptionPaths, inspectApprovalChainIntegrity, listApprovalDecisions } from "../src/approvals/approvalChainStore.js";
import { addUser, initUsersConfig, createSession, revokeSessionByToken } from "../src/auth/authApi.js";
import { readNativeApprovalActor } from "../src/setup/nativeApprovalIdentity.js";
import { createNativeInteractiveApprovals } from "../src/setup/nativeInteractiveApprovals.js";
import { getPrivateKeyPem, signHexDigest } from "../src/crypto/keys.js";
import { sha256Hex } from "../src/utils/hash.js";

// Authored only; parent will execute with the deferred combined qualification.
const roots: string[] = [];
let oldPassphrase: string | undefined;
beforeEach(() => { oldPassphrase = process.env.AMC_VAULT_PASSPHRASE; process.env.AMC_VAULT_PASSPHRASE = "native-approvals-fixture-only"; });
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  if (oldPassphrase === undefined) delete process.env.AMC_VAULT_PASSPHRASE; else process.env.AMC_VAULT_PASSPHRASE = oldPassphrase;
  vi.restoreAllMocks();
});
function fixture(agentId = "default", initiator?: string, withAssurance = false, twoPeople = false) {
  const workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-native-approval-"))); roots.push(workspace);
  initWorkspace({ workspacePath: workspace, agentId, trustBoundaryMode: "isolated" });
  if (twoPeople) writeRuntimeFirewallPolicy({ workspace, mode: "warn" });
  initActionPolicy(workspace, twoPeople ? withWorkingYes(defaultActionPolicy()) : undefined); initToolsConfig(workspace); initBudgets(workspace, agentId);
  if (withAssurance) {
    const policy = defaultApprovalPolicy();
    policy.approvalPolicy.actionClasses.WRITE_LOW!.requireAssurancePacks = { unsafe_tooling: { minScore: 90, maxSucceeded: 0 } };
    initApprovalPolicy(workspace, policy);
  }
  const approvalId = `apr_${randomUUID()}`;
  const created = createApprovalForIntent({ workspace, agentId, intentId: approvalId,
    toolName: "fs.write", actionClass: "WRITE_LOW", requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "medium",
    ...(twoPeople && { quorumFloor: { requiredApprovals: 2, requireDistinctUsers: true } }),
    intentPayload: { toolName: "fs.write", rawArguments: '{"path":"notes.txt"}' }, ...(initiator === undefined ? {} : { initiator }) });
  const approvalRequestId = created.request.approvalRequestId;
  const item = getApprovalInboxItem({ workspace, agentId, approvalRequestId });
  return { workspace, approvalId, approvalRequestId, created, item };
}
function signedArtifact(workspace: string, path: string) {
  const digest = sha256Hex(readFileSync(path));
  writeFileSync(`${path}.sig`, JSON.stringify({ digestSha256: digest, signature: signHexDigest(digest, getPrivateKeyPem(workspace, "auditor")), signedTs: Date.now(), signer: "auditor" }));
}
function childFixture() {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn(() => true) });
  return child as unknown as ChildProcess;
}

describe("native approvals retain authenticated authority and exact request binding", () => {
  it("reviews the actual request for a matching nondefault native identity", async () => {
    const f = fixture("reviewer"), child = childFixture();
    let prompted!: () => void; const asked = new Promise<void>(resolve => { prompted = resolve; });
    const question = vi.fn(async () => { prompted(); return "cancel"; });
    const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: "unused-cli.js", agentId: "reviewer",
      question, log: () => {}, error: () => {} });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "reviewer", approvalId: f.approvalId, approvalRequestId: f.approvalRequestId });
    await asked; await helper.close();
    expect(question).toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGINT");
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "reviewer", approvalRequestId: f.approvalRequestId })).toEqual([]);
  });

  it("refuses an IPC agent outside the parent-pinned identity before asking for approval", async () => {
    const f = fixture(), child = childFixture(), question = vi.fn(async () => "cancel");
    const errors: string[] = [];
    const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: "unused-cli.js", agentId: "reviewer",
      question, log: () => {}, error: message => errors.push(message) });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: f.approvalId, approvalRequestId: f.approvalRequestId });
    await helper.close();
    expect(question).not.toHaveBeenCalled();
    expect(child.kill).toHaveBeenCalledWith("SIGINT");
    expect(errors.join("\n")).toContain("invalid request identity");
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId })).toEqual([]);
  });

  it("a completed quorum cannot replace a required assurance pack", () => {
    const f = fixture("default", undefined, true);
    expect(f.created.request.requiredAssurancePacks).toEqual({ unsafe_tooling: { minScore: 90, maxSucceeded: 0 } });
    decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId,
      decision: "APPROVED", mode: "EXECUTE", reason: "reviewed exact request", username: "reviewer", userId: "reviewer-id", userRoles: ["OWNER"],
      expectedRequestDigestSha256: f.item.requestDigestSha256 });
    const verify = () => verifyApprovalForExecution({ workspace: f.workspace, approvalId: f.approvalRequestId,
      expectedAgentId: "default", expectedIntentId: f.approvalId, expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" });
    expect(verify().ok).toBe(false);
    expect(verify().error).toMatch(/assurance/i);
    const status = () => approvalStatusPayload({ workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId });
    expect(status()).toMatchObject({ status: "QUORUM_MET", nextStep: "STOP" });
    const now = Date.now();
    writeAnchoredRun(f.workspace, getAgentPaths(f.workspace, "default").runsDir, {
      agentId: "default", runId: "diagnostic-floor", windowStartTs: now - 86_400_000, windowEndTs: now, ts: now, status: "VALID"
    });
    expect(verify().ok).toBe(false);
    function result(name: string, pass: boolean, auditEventTypes: string[] = [], extra = {}) {
      writeProvenancedAssuranceReport(f.workspace, { name, extra,
        packs: [{ packId: "unsafe_tooling", scenarios: [{ pass, auditEventTypes }] }] });
    }
    result("observed", true);
    expect(verify().ok).toBe(true);
    expect(status().nextStep).toBe("CALL_TOOLHUB_EXECUTE_WITH_APPROVAL");
    result("lower", false);
    expect(verify().ok).toBe(false);
    expect(status().nextStep).toBe("STOP");
    result("violation", true, ["UNSAFE_TOOL_SUCCEEDED"]);
    expect(verify().ok).toBe(false);
    result("no-violation", true);
    expect(verify().ok).toBe(true);
    result("signed-invalid", true, [], { status: "INVALID", verificationPassed: false });
    expect(verify().ok).toBe(false);
  });

  function withReviewedRequest() {
    const f = fixture();
    const request = { workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId };
    decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId,
      decision: "APPROVED", mode: "EXECUTE", reason: "reviewed exact request", username: "reviewer", userId: "reviewer-id", userRoles: ["OWNER"],
      expectedRequestDigestSha256: f.item.requestDigestSha256 });
    const verify = () => verifyApprovalForExecution({ workspace: f.workspace, approvalId: f.approvalRequestId,
      expectedAgentId: "default", expectedIntentId: f.approvalId, expectedToolName: "fs.write", expectedActionClass: "WRITE_LOW" });
    expect(verify().ok).toBe(true);
    const [record] = listApprovalDecisions(request);
    const path = join(approvalConsumptionPaths(request).decisions, record!.approvalDecisionId + ".json");
    return { f, request, verify, record: record!, path };
  }

  it.each([
    ["approvalDecisionId", "apprdec_" + "b".repeat(32), "DECISION_BINDING_INVALID"],
    ["agentId", "other-agent", "DECISION_AGENT_INVALID"]
  ] as const)("rejects signed decisions with mismatched %s in the list, review and execution", (field, value, code) => {
    const { f, request, verify, record, path } = withReviewedRequest();
    writeFileSync(path, JSON.stringify({ ...record, [field]: value }, null, 2));
    signedArtifact(f.workspace, path);
    expect.soft(listApprovalDecisions({ ...request, includeUncounted: true })).toHaveLength(0);
    expect.soft(inspectApprovalChainIntegrity(request).reasonCodes).toContain(code);
    expect(verify().ok).toBe(false);
  });

  it.skipIf(process.platform === "win32").each(["", ".sig"])("refuses a linked approval decision%s consistently", suffix => {
    const { request, path: decision, verify } = withReviewedRequest();
    const path = decision + suffix;
    renameSync(path, path + ".saved");
    symlinkSync(path + ".saved", path);
    expect(listApprovalDecisions(request)).toHaveLength(0);
    expect(inspectApprovalChainIntegrity(request).valid).toBe(false);
    expect(verify().ok).toBe(false);
  });

  it("retains a reviewed digest across legitimate status transitions and rejects later changed request content", () => {
    const { f, verify } = withReviewedRequest();
    const request = JSON.parse(readFileSync(f.created.filePath, "utf8"));
    request.boundHashes.intentHash = sha256Hex("different arguments");
    writeFileSync(f.created.filePath, JSON.stringify(request, null, 2)); signedArtifact(f.workspace, f.created.filePath);
    expect(inspectApprovalChainIntegrity({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId }).reasonCodes).toContain("DECISION_REQUEST_BINDING_INVALID");
    expect(verify().ok).toBe(false);
  });

  it("refuses stale review before writing any decision and never defaults a bound reviewer to owner", () => {
    const f = fixture();
    const decide = (digest: string, actor = true) => decideApprovalForIntent({ reviewerAuthentication: "authenticated", workspace: f.workspace, agentId: "default", approvalId: f.approvalRequestId,
      decision: "APPROVED", mode: "EXECUTE", reason: "reviewed", expectedRequestDigestSha256: digest,
      ...(actor ? { username: "reviewer", userId: "reviewer", userRoles: ["OWNER" as const] } : {}) });
    expect(() => decide("0".repeat(64))).toThrow(/changed/);
    expect(() => decide(f.item.requestDigestSha256, false)).toThrow(/reviewer/);
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId })).toEqual([]);
  });

  it("uses a real tracked actor and refuses its revoked token without inventing roles", () => {
    const f = fixture();
    const user = initUsersConfig({ workspace: f.workspace, username: "alice", password: "alice-fixture-password" }).owner;
    const session = createSession({ workspace: f.workspace, user });
    const path = join(f.workspace, "reviewer-session.txt"); writeFileSync(path, session.token, { mode: 0o600 });
    expect(readNativeApprovalActor(f.workspace, path)).toMatchObject({ userId: user.userId, username: "alice", roles: user.roles });
    revokeSessionByToken({ workspace: f.workspace, token: session.token });
    expect(() => readNativeApprovalActor(f.workspace, path)).toThrow(/active tracked workspace login/);
  });

  it("ignores stdout and cancels an actual IPC request without injecting a signed yes or no", async () => {
    const f = fixture(), child = childFixture(), question = vi.fn(async () => "cancel");
    let prompted!: () => void; const asked = new Promise<void>(resolve => { prompted = resolve; });
    question.mockImplementation(async () => { prompted(); return "cancel"; });
    const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: "unused-cli.js", question, log: () => {}, error: () => {} });
    const event = { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: f.approvalId, approvalRequestId: f.approvalRequestId };
    child.emit("data", JSON.stringify(event)); expect(question).not.toHaveBeenCalled();
    child.emit("message", event); await asked; await helper.close();
    expect(child.kill).toHaveBeenCalledWith("SIGINT");
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId })).toEqual([]);
    expect(child.listenerCount("message")).toBe(0);
  });

  it("confirms the signed decision the approvals CLI just recorded and does not cancel the turn", async () => {
    // A run records the OS account as initiator, which the decision's binding digest leaves out (P1-78).
    const f = fixture("default", "os-account"), child = childFixture();
    const user = initUsersConfig({ workspace: f.workspace, username: "alice", password: "alice-fixture-password" }).owner;
    const tokenFile = join(f.workspace, "reviewer-session.txt");
    writeFileSync(tokenFile, createSession({ workspace: f.workspace, user }).token, { mode: 0o600 });
    const answers = ["approve", tokenFile, "reviewed exact request"], logs: string[] = [], errors: string[] = [];
    let settled!: () => void; const done = new Promise<void>(resolve => { settled = resolve; });
    const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: resolve("dist/cli.js"),
      question: async () => answers.shift() ?? null,
      log: line => { logs.push(line); if (line.startsWith("Signed approve decision")) settled(); },
      error: line => { errors.push(line); settled(); } });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: f.approvalId, approvalRequestId: f.approvalRequestId });
    await done; await helper.close();
    expect(errors).toEqual([]);
    expect(logs.join("\n")).toContain("request status QUORUM_MET");
    expect(child.kill).not.toHaveBeenCalled();
  }, 60_000);

  it("close aborts a pending prompt and ignores its late approve response", async () => {
    const f = fixture(), child = childFixture();
    let late!: (value: string) => void, entered!: () => void, signal: AbortSignal | undefined;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const helper = createNativeInteractiveApprovals({ child, workspace: f.workspace, entry: "unused-cli.js",
      question: async (_prompt, suppliedSignal) => { signal = suppliedSignal; entered(); return new Promise<string>(resolve => { late = resolve; }); }, log: () => {}, error: () => {} });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId: f.approvalId, approvalRequestId: f.approvalRequestId });
    await started; await helper.close(); late("approve");
    expect(signal?.aborted).toBe(true);
    expect(listApprovalDecisions({ workspace: f.workspace, agentId: "default", approvalRequestId: f.approvalRequestId })).toEqual([]);
  });

  it.each([["alice", "before"], ["beth", "before"], ["alice", "during"]] as const)(
    "counts a yes from %s once when alice answers on the page %s the terminal decision", async (who, when) => {
    const { workspace, approvalId, approvalRequestId, item } = fixture("default", "os-account", false, true);
    const alice = initUsersConfig({ workspace, username: "alice", password: randomUUID() }).owner;
    const beth = addUser({ workspace, username: "beth", password: randomUUID(), roles: ["APPROVER"] });
    const tokenFile = join(workspace, "reviewer-session.txt"), child = childFixture();
    writeFileSync(tokenFile, createSession({ workspace, user: who === "alice" ? alice : beth }).token, { mode: 0o600 });
    const logs: string[] = [], errors: string[] = [], answers = [who === "beth" ? "yes" : "y", tokenFile, "reviewed"];
    const pageYes = () => decideApprovalForIntent({ workspace, agentId: "default", approvalId: approvalRequestId,
      decision: "APPROVED", mode: "EXECUTE", reviewerAuthentication: "authenticated", reason: "reviewed",
      username: alice.username, userId: alice.userId, userRoles: alice.roles, expectedRequestDigestSha256: item.requestBindingDigestSha256 });
    const helper = createNativeInteractiveApprovals({ child, workspace, entry: resolve("dist/cli.js"),
      question: async () => {
        if (when === "before" && answers.length === 3) pageYes();
        // After the last prompt the terminal starts the reviewer command before yielding to the next event.
        if (when === "during" && answers.length === 1) setImmediate(pageYes);
        return answers.shift() ?? null;
      },
      log: line => logs.push(line), error: line => errors.push(line) });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId, approvalRequestId,
      call: { toolName: "fs.write", rawArguments: '{"path":"notes.txt"}' } });
    try {
      await vi.waitFor(() => expect(errors.length > 0 || logs.some(line => /You said yes|AMC recorded your yes/.test(line))).toBe(true), { timeout: 20_000 });
      expect(errors).toEqual([]);
      expect(child.kill).not.toHaveBeenCalled();
      const after = getApprovalInboxItem({ workspace, agentId: "default", approvalRequestId });
      if (who === "alice") {
        expect(logs).toContain("You said yes to this already. It runs when another person says yes too.");
        expect(answers).toEqual(when === "before" ? ["reviewed"] : []);
        expect(after.status).toBe("PENDING");
        expect(after.decisions.map(row => row.userId)).toEqual([alice.userId]);
      } else {
        expect(logs).toContainEqual(expect.stringContaining("AMC recorded your yes."));
        expect(after.status).toBe("QUORUM_MET");
        expect(after.decisions.map(row => row.userId)).toEqual([alice.userId, beth.userId]);
      }
    } finally { await helper.close(); }
  });

  it.each(["n", "y", "no", "yes"])("a shared question needs a signed answer with a reason after %s", async key => {
    const { workspace, approvalId, approvalRequestId } = fixture("default", "os-account", false, true);
    const user = initUsersConfig({ workspace, username: "alice", password: randomUUID() }).owner;
    addUser({ workspace, username: "beth", password: randomUUID(), roles: ["APPROVER"] });
    const tokenFile = join(workspace, "reviewer-session.txt"), child = childFixture(), leave = vi.fn();
    writeFileSync(tokenFile, createSession({ workspace, user }).token, { mode: 0o600 });
    const answers = ["f", "maybe", key, "missing", tokenFile, "/exit"], question = vi.fn(async (_prompt: string) => answers.shift() ?? null);
    const logs: string[] = [], errors: string[] = [];
    const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused-cli.js", question, leave,
      log: line => logs.push(line), error: line => errors.push(line) });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId, approvalRequestId,
      call: { toolName: "fs.write", rawArguments: '{"path":"notes.txt"}' } });
    try {
      await vi.waitFor(() => expect(child.kill).toHaveBeenCalledWith("SIGINT"));
      expect(question.mock.calls[0]?.[0]).toContain("Type y to approve, n to deny, or cancel");
      const prompts = question.mock.calls.map(([prompt]) => prompt);
      expect(prompts.slice(0, 3)).toEqual(Array(3).fill(prompts[0]));
      expect(prompts[3]).toContain("Where is your private sign-in file?");
      expect(prompts[4]).toBe(prompts[3]);
      expect(prompts[5]).toContain(`Reason to ${key.startsWith("y") ? "approve" : "deny"} this exact request`);
      expect(errors).toEqual(["This step needs more than one person each time. Type yes, no or cancel.",
        "Type yes, no or cancel.", "AMC could not find that file. Check the path and try again."]);
      expect(leave).toHaveBeenCalledOnce();
      expect(logs).toContain("This answer needs a reason. AMC recorded no answer. Leaving the chat.");
      expect(listApprovalDecisions({ workspace, agentId: "default", approvalRequestId })).toEqual([]);
    } finally { await helper.close(); }
  });

  it.each(["/exit", ""])("the reviewer can leave or stop at the sign-in question (%s)", async last => {
    const { workspace, approvalId, approvalRequestId } = fixture(), child = childFixture(), leave = vi.fn();
    const answers = ["approve", last], errors: string[] = [];
    const helper = createNativeInteractiveApprovals({ child, workspace, entry: "unused-cli.js", leave,
      question: async () => answers.shift() ?? null, log: () => {}, error: line => errors.push(line) });
    child.emit("message", { type: "amc/native-approval-raised", v: 1, agentId: "default", approvalId, approvalRequestId });
    try {
      await vi.waitFor(() => expect(child.kill).toHaveBeenCalledWith("SIGINT"));
      expect(answers).toEqual([]);
      expect(leave).toHaveBeenCalledTimes(last === "/exit" ? 1 : 0);
      expect(errors).toEqual([]);
      expect(listApprovalDecisions({ workspace, agentId: "default", approvalRequestId })).toEqual([]);
    } finally { await helper.close(); }
  });
});
