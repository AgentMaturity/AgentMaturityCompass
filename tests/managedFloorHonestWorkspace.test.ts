/**
 * HP-22 phase 2, the honest-workspace-only floors: Action Policy gates, approval quorum and time limit, and retention
 * minimums, each with the refused floor; and a v1 floor file, which decides as before.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import YAML from "yaml";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/managed/managedPaths.js", async () => (await import("./helpers/managedLayerPaths.js")).mockedManagedPaths());

import { memoryRetentionFloor } from "../src/a4/adaptMemoryPolicy.js";
import { createApprovalForIntent } from "../src/approvals/approvalEngine.js";
import { initApprovalPolicy } from "../src/approvals/approvalPolicyEngine.js";
import { evaluateActionPermission } from "../src/governor/actionPolicyEngine.js";
import { managedApprovalRule, managedActionPolicy, managedFirewallBlockNote, managedFirewallOn, managedResidencyRules, managedRetentionRules } from "../src/managed/managedFloorMerge.js";
import { managedShellEgressHosts } from "../src/managed/managedFloor.js";
import { loadManagedState } from "../src/managed/managedPolicy.js";
import { rotateLogs } from "../src/ops/maintenance/logRotation.js";
import { defaultOpsPolicy, initOpsPolicy, opsPolicyPath, signOpsPolicy } from "../src/ops/policy.js";
import { RegimeRetentionRefused, regimeFloor } from "../src/ops/retention/regimeRetention.js";
import { runRetention } from "../src/ops/retention/retentionEngine.js";
import { codingActionPolicy } from "../src/setup/starterProfiles.js";
import type { ActionClass } from "../src/types.js";
import { initWorkspace } from "../src/workspace.js";
import { observedRunReport } from "./helpers/actionPolicyFixtures.js";
import { installLayer, layer, removeLayer } from "./helpers/managedLayer.js";

// Workspace set-up is slow on a loaded machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const dirs: string[] = [];
afterEach(() => { removeLayer(); vi.unstubAllEnvs(); });
afterAll(() => { while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true }); });

function refuseFloor(floor: Record<string, unknown> = {}): void {
  installLayer(floor);
  rmSync(join(layer.dir!, "managed-roots.json"));
}
const REFUSED = /^managed-floor: the organisation floor installed on this machine cannot be used/;

function newWorkspace(): string {
  process.env.AMC_VAULT_PASSPHRASE ??= "managed-floor-honest-pass";
  const root = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-honest-")));
  dirs.push(root);
  vi.stubEnv("AMC_CONTROL_CHECKPOINT_DIR", join(root, "checkpoints"));
  const workspace = join(root, "ws");
  initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" });
  return workspace;
}

describe("actionPolicy (honest-workspace only)", () => {
  // The coding starter with every evidence gate the trust summary below meets: EXECUTE without a floor.
  const coding = codingActionPolicy();
  const policy = { ...coding,
    riskTierDefaults: Object.fromEntries(Object.entries(coding.riskTierDefaults).map(([tier, value]) => [tier, { ...value, requireSandboxForExecute: false }])) as typeof coding.riskTierDefaults,
    actions: coding.actions.map(rule => ({ ...rule, minEffectiveQuestionLevels: {}, requireAssurancePacks: {}, evidenceLogic: undefined, executeOnApproval: undefined,
      requireTrustTierAtLeast: "SELF_REPORTED" as const, requireRunIntegrityAtLeast: 0.6 })) };
  const decide = (requestedMode: "EXECUTE" | "SIMULATE" = "EXECUTE", actionClass: ActionClass = "WRITE_LOW") => evaluateActionPermission({
    agentId: "default", actionClass, riskTier: "med", targetProfile: null, currentDiagnosticRun: observedRunReport("default"),
    trustSummary: { trustTier: "ATTESTED", sandboxEvidence: true, untrustedConfig: false, correlationRatio: 1 },
    assuranceSummary: { packs: {} }, requestedMode, policy, policySignatureValid: true });
  const note = (set: string) => `managed-floor: ${set} (honest-workspace only) is stricter than this workspace's signed Action Policy (acme-eng #7)`;

  it("raises the run-integrity floor above the agent's run, and the first reason names the floor", () => {
    // MUTATION: return `rule.requireRunIntegrityAtLeast` unconditionally in mergeRule and the call executes.
    expect(decide().effectiveMode).toBe("EXECUTE");
    installLayer({ actionPolicy: { requireRunIntegrityAtLeast: 0.99 } });
    const floored = decide();
    expect(floored.effectiveMode).toBe("SIMULATE");
    expect(floored.reasons[0]).toBe(note("actionPolicy.requireRunIntegrityAtLeast"));
    expect(floored.conditionResults.find(row => row.conditionId === "run-integrity")?.passed).toBe(false);
  });

  it("raises the trust tier; a floor below the workspace's own lowers nothing and adds no reason", () => {
    installLayer({ actionPolicy: { requireTrustTierAtLeast: "OBSERVED" } });
    const floored = decide();
    expect(floored.effectiveMode).toBe("SIMULATE");
    expect(floored.reasons[0]).toBe(note("actionPolicy.requireTrustTierAtLeast"));
    installLayer({ actionPolicy: { requireTrustTierAtLeast: "SELF_REPORTED", requireRunIntegrityAtLeast: 0.1 } });
    const loose = decide();
    expect(loose.effectiveMode).toBe("EXECUTE");
    expect(loose.reasons.some(reason => reason.startsWith("managed-floor:"))).toBe(false);
    // The merged rule keeps the workspace's stricter value.
    const merged = managedActionPolicy(loadManagedState(), policy);
    expect(merged !== null && "policy" in merged ? merged.policy.actions[0]!.requireRunIntegrityAtLeast : null).toBe(0.6);
  });

  it("adds maturity and assurance gates, and every gate must then pass", () => {
    installLayer({ actionPolicy: { requireAssurancePacks: { unsafe_tooling: { minScore: 90, maxSucceeded: 0 } } } });
    const floored = decide();
    expect(floored.effectiveMode).toBe("SIMULATE");
    expect(floored.reasons[0]).toBe(note("actionPolicy.requireAssurancePacks"));
    const merged = managedActionPolicy(loadManagedState(), { ...policy, actions: policy.actions.map(rule => ({ ...rule, evidenceLogic: { any: [] } as never,
      requireAssurancePacks: { unsafe_tooling: { minScore: 95, maxSucceeded: 2 } }, minEffectiveQuestionLevels: { "AMC-1.1": 4 } })) });
    expect(merged !== null && "policy" in merged ? merged.policy.actions[0] : null).toMatchObject({
      requireAssurancePacks: { unsafe_tooling: { minScore: 95, maxSucceeded: 0 } }, minEffectiveQuestionLevels: { "AMC-1.1": 4 } });
    expect(merged !== null && "policy" in merged ? merged.policy.actions[0]!.evidenceLogic : "absent").toBeUndefined();
    installLayer({ actionPolicy: { minEffectiveQuestionLevels: { "AMC-NOT-ASSESSED": 1 } } });
    expect(decide().effectiveMode).toBe("SIMULATE");
  });

  it("a refused floor denies EXECUTE and SIMULATE alike", () => {
    // MUTATION: return null for a refused floor in managedActionPolicy and the call executes.
    refuseFloor({ actionPolicy: { requireRunIntegrityAtLeast: 0.7 } });
    for (const mode of ["EXECUTE", "SIMULATE"] as const) {
      const refused = decide(mode);
      expect(refused.allowed).toBe(false);
      expect(refused.effectiveMode).toBe("SIMULATE");
      expect(refused.matchedRuleId).toBe("managed-floor");
      expect(refused.reasons[0]).toMatch(REFUSED);
    }
  });

  it("a floor with no actionPolicy section leaves the decision as the workspace makes it", () => {
    installLayer({ signing: { required: true } });
    expect(managedActionPolicy(loadManagedState(), policy)).toBeNull();
    expect(decide().effectiveMode).toBe("EXECUTE");
  });
});

describe("approvalQuorum (honest-workspace only)", () => {
  let workspace: string;
  beforeEach(() => { workspace = newWorkspace(); initApprovalPolicy(workspace); });
  const create = (actionClass: ActionClass, toolName = "fixture.effect") => createApprovalForIntent({ workspace, agentId: "default", intentId: `i-${actionClass}-${Math.random()}`,
    toolName, actionClass, requestedMode: "EXECUTE", effectiveMode: "EXECUTE", riskTier: "high", intentPayload: { operation: "fixture" } }).request;
  const created = (actionClass: ActionClass) => {
    const request = create(actionClass);
    return { requiredApprovals: request.requiredApprovals, requireDistinctUsers: request.requireDistinctUsers, ttlMinutes: Math.round((request.expiresTs - request.createdTs) / 60_000) };
  };

  it("raises the approvals a request needs, requires distinct users, and caps how long it stays open", () => {
    // MUTATION: drop the TTL cap (`Math.min(rule.ttlMinutes, ttl)`) in managedApprovalRule and the request stays open 60 minutes.
    expect(created("WRITE_LOW")).toEqual({ requiredApprovals: 1, requireDistinctUsers: false, ttlMinutes: 60 });
    installLayer({ approvalQuorum: { minApprovals: { WRITE_LOW: 3 }, requireDistinctUsersFor: ["WRITE_LOW"], maxTtlMinutes: 5 } });
    expect(created("WRITE_LOW")).toEqual({ requiredApprovals: 3, requireDistinctUsers: true, ttlMinutes: 5 });
    // Stricter workspace values are kept: SECURITY needs 2 distinct users for 10 minutes.
    installLayer({ approvalQuorum: { minApprovals: { SECURITY: 1 }, maxTtlMinutes: 30 } });
    expect(created("SECURITY")).toEqual({ requiredApprovals: 2, requireDistinctUsers: true, ttlMinutes: 10 });
  });

  it("keeps the v1 rule: a class the floor requires approval for needs at least one approver", () => {
    expect(create("READ_ONLY").requiredApprovals).toBe(0);
    installLayer({ approvals: { requiredClasses: ["READ_ONLY"] } });
    expect(create("READ_ONLY").requiredApprovals).toBe(1);
  });

  it("a refused floor throws, so no request is created", () => {
    refuseFloor({ approvalQuorum: { maxTtlMinutes: 5 } });
    expect(() => create("WRITE_LOW")).toThrow(REFUSED);
    const rule = { requiredApprovals: 1, requireDistinctUsers: false, ttlMinutes: 60 };
    expect(() => managedApprovalRule(loadManagedState(), rule, "fs.write", "WRITE_LOW")).toThrow(REFUSED);
  });

  it("returns the same rule object when the floor asks for nothing more", () => {
    const rule = { requiredApprovals: 2, requireDistinctUsers: true, ttlMinutes: 10 };
    expect(managedApprovalRule(loadManagedState(), rule, "fs.write", "WRITE_LOW")).toBe(rule);
    installLayer({ approvalQuorum: { minApprovals: { WRITE_LOW: 2 }, maxTtlMinutes: 10 } });
    expect(managedApprovalRule(loadManagedState(), rule, "fs.write", "WRITE_LOW")).toBe(rule);
  });
});

describe("retention.minimumDays (honest-workspace only)", () => {
  let workspace: string;
  beforeEach(() => { workspace = newWorkspace(); initOpsPolicy(workspace); });
  const FLOOR = { retention: { minimumDays: { logs: 400, payloads: 30 } } };
  const NAMED = /managed-floor:acme-eng#7 \(organisation floor, honest-workspace only\)/;

  it("refuses signing an ops policy that prunes sooner, naming the floor", () => {
    // MUTATION: return [] for an active floor in managedRetentionRules and the policy signs.
    installLayer(FLOOR);
    expect(() => signOpsPolicy(workspace)).toThrow(RegimeRetentionRefused);
    expect(() => signOpsPolicy(workspace)).toThrow(/maintenance\.rotateLogsDays \d+ days undercuts the 400-day logs minimum of managed-floor:acme-eng#7 \(organisation floor, honest-workspace only\)/);
    expect(regimeFloor(workspace, "logs")).toEqual({ days: 400, regimeIds: ["managed-floor:acme-eng#7"] });
    expect(regimeFloor(workspace, "payloads")).toEqual({ days: 30, regimeIds: ["managed-floor:acme-eng#7"] });
    expect(regimeFloor(workspace, "receipts")).toBeNull();
  });

  it("refuses the retention run and log rotation, naming the floor; a compliant policy signs", () => {
    installLayer(FLOOR);
    expect(() => runRetention({ workspace, dryRun: false })).toThrow(NAMED);
    const logDir = join(workspace, "logs-fixture");
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(logDir, "a.log"), "x");
    expect(() => rotateLogs({ workspace, logDir, maxDays: 30, maxFileMb: 10 })).toThrow(/maintenance\.rotateLogsDays 30 days undercuts the 400-day logs minimum of managed-floor:acme-eng#7 \(organisation floor, honest-workspace only\)/);
    const policy = defaultOpsPolicy();
    policy.opsPolicy.retention.prunePayloadsAfterDays = 400;
    policy.opsPolicy.maintenance.rotateLogsDays = 400;
    writeFileSync(opsPolicyPath(workspace), YAML.stringify(policy));
    expect(() => signOpsPolicy(workspace)).not.toThrow();
  });

  it("log rotation under the floor deletes only logs older than the minimum, never a large young one", () => {
    installLayer(FLOOR);
    const logDir = join(workspace, "logs-fixture");
    mkdirSync(join(logDir, "sub"), { recursive: true });
    writeFileSync(join(logDir, "old.log"), "x");
    const aged = (Date.now() - 500 * 86_400_000) / 1000;
    utimesSync(join(logDir, "old.log"), aged, aged);
    writeFileSync(join(logDir, "big.log"), Buffer.alloc(2 * 1024 * 1024));
    expect(rotateLogs({ workspace, logDir, maxDays: 400, maxFileMb: 1 })).toEqual({ removed: [join(logDir, "old.log")], kept: [join(logDir, "big.log")] });
  });

  it("log rotation with no workspace scope still meets the machine-wide floor, and keeps a log outside the current workspace", () => {
    // MUTATION: `workspace === undefined ? null : regimeFloor(...)` in logRotation.ts and a short rotation runs under the floor.
    installLayer(FLOOR);
    vi.spyOn(process, "cwd").mockReturnValue(workspace);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp22-logs-")));
    dirs.push(outside);
    writeFileSync(join(outside, "old.log"), "x");
    const aged = (Date.now() - 500 * 86_400_000) / 1000;
    utimesSync(join(outside, "old.log"), aged, aged);
    expect(() => rotateLogs({ logDir: outside, maxDays: 1, maxFileMb: 10 })).toThrow(NAMED);
    expect(rotateLogs({ logDir: outside, maxDays: 400, maxFileMb: 10 })).toEqual({ removed: [], kept: [join(outside, "old.log")] });
    refuseFloor(FLOOR);
    expect(() => rotateLogs({ logDir: outside, maxDays: 400, maxFileMb: 10 })).toThrow(/retention refused: managed-floor: the organisation floor/);
    vi.restoreAllMocks();
  });

  it("the A4 memory policy reads the floor by name", () => {
    installLayer(FLOOR);
    expect(memoryRetentionFloor(workspace)).toEqual({ floor: { days: 400, regimeIds: ["managed-floor:acme-eng#7"] } });
  });

  it("a refused floor refuses every retention path with the floor's words, and the memory floor is unknown", () => {
    refuseFloor(FLOOR);
    expect(() => regimeFloor(workspace, "logs")).toThrow(/retention refused: managed-floor: the organisation floor installed on this machine cannot be used/);
    expect(() => signOpsPolicy(workspace)).toThrow(/retention refused: managed-floor: the organisation floor/);
    expect(() => runRetention({ workspace, dryRun: false })).toThrow(/retention refused: managed-floor: the organisation floor/);
    const logDir = join(workspace, "logs-fixture");
    mkdirSync(logDir, { recursive: true });
    expect(() => rotateLogs({ workspace, logDir, maxDays: 400, maxFileMb: 10 })).toThrow(/retention refused: managed-floor: the organisation floor/);
    expect(memoryRetentionFloor(workspace)).toBeNull();
  });
});

describe("a v1 floor file", () => {
  // Every v1 section; none of the phase-2 sections.
  const V1 = { tools: { deny: ["web_fetch"], shellEgress: true }, execute: { denyClasses: ["DEPLOY"] }, approvals: { requiredClasses: ["SECURITY"] },
    shell: { allowUnconfined: false }, signing: { required: true }, folderTrust: { requirePersonConsent: true },
    extensions: { workspaceCommandHooks: true, workspaceMcpServers: true } };

  it("parses, and every phase-2 merge leaves the workspace's values as they were", () => {
    installLayer(V1);
    const state = loadManagedState();
    expect(state.state).toBe("active");
    expect(managedShellEgressHosts(state, ["pypi.org", "example.com"])).toEqual(["pypi.org", "example.com"]);
    expect(managedResidencyRules(state)).toEqual([]);
    expect(managedRetentionRules(state)).toEqual([]);
    expect(managedFirewallOn()).toBe(false);
    expect(managedFirewallBlockNote()).toBe("");
    expect(managedActionPolicy(state, codingActionPolicy())).toBeNull();
    const rule = { requiredApprovals: 1, requireDistinctUsers: false, ttlMinutes: 60 };
    expect(managedApprovalRule(state, rule, "fs.write", "WRITE_LOW")).toBe(rule);
    // The v1 one-approver rule is unchanged.
    expect(managedApprovalRule(state, { ...rule, requiredApprovals: 0 }, "fs.write", "SECURITY").requiredApprovals).toBe(1);
  });
});
