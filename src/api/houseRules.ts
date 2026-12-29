import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import YAML from "yaml";
import { budgetsPath, budgetsSchema, verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { largerNumbers } from "../budgets/largerNumbers.js";
import { approvalPolicyPath, defaultApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalClassPolicy } from "../approvals/approvalPolicySchema.js";
import { peopleStayDifferent } from "./houseApproval.js";
import { actionPolicyPath, verifiedActionPolicy } from "../governor/actionPolicyStore.js";
import { signatureRules } from "../esign/esignPolicyPage.js";
import { ruleKinds } from "../governor/ruleKinds.js";
import { inspectToolhubContext } from "../toolhub/toolContext.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { loadDestinationRegistrySnapshot } from "../residency/destinationRegistry.js";
import { managedResidencyRules } from "../managed/managedFloorMerge.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { getPolicyPack } from "../policyPacks/builtInPacks.js";
import { diffPolicyPack } from "../policyPacks/packDiff.js";
import { transparencyLogPath, verifiedTransparencyLog } from "../transparency/logChain.js";
import { sha256Hex } from "../utils/hash.js";
import { rulesNow } from "../rules/commandsOn.js";
import { asksForTwoAgain } from "../rules/ownYes.js";
import { AGENT_ID } from "./consoleReadRoutes2.js";

type State = "signed" | "not signed" | "missing";
function unavailable(path: string): State {
  return existsSync(path) || existsSync(path + ".sig") ? "not signed" : "missing";
}

function limits(workspace: string) {
  const path = budgetsPath(workspace);
  try {
    const bytes = readFileSync(path);
    if (verifyBudgetsConfigSignature(workspace, bytes).valid) {
      const config = budgetsSchema.parse(YAML.parse(bytes.toString("utf8")) as unknown), { perAgent } = config.budgets;
      const common = perAgent.default;
      return { state: "signed" as const, digest: sha256Hex(bytes),
        everyAgent: common ? { questionsPerDay: common.daily.maxLlmRequests, questionsPerMinute: common.perMinute.maxLlmRequests,
          tokensPerDay: common.daily.maxLlmTokens, tokensPerMinute: common.perMinute.maxLlmTokens,
          dollarsPerDay: common.daily.maxCostUsd, actionsPerDay: common.daily.maxToolExecutes } : null,
        ownNumbers: Object.keys(perAgent).filter(id => id !== "default" && AGENT_ID.test(id)), largerNumbers: largerNumbers(workspace, config) };
    }
  } catch { /* A damaged file must not hide the other rules. */ }
  return { state: unavailable(path), digest: null, everyAgent: null, ownNumbers: [], largerNumbers: null };
}

function approvals(workspace: string) {
  try {
    const { policy, digest } = loadVerifiedApprovalPolicy(workspace);
    if (policy) {
      // If a signed file omits a class the engine refuses it. Only show explicit rules.
      const start: Partial<Record<string, ApprovalClassPolicy>> = defaultApprovalPolicy().approvalPolicy.actionClasses;
      const kinds = Object.fromEntries(Object.entries(policy.approvalPolicy.actionClasses).map(([kind, rule]) => {
        return [kind, { votes: rule.requiredApprovals, minutes: rule.ttlMinutes, roles: rule.rolesAllowed,
          twoPeople: rule.requireDistinctUsers, twoPeopleStay: peopleStayDifferent(start[kind], rule), ownYesFor: rule.ownYesFor ?? [], outcomes: "/api/v1/governor/outcomes" }];
      }));
      return { state: "signed" as const, digest, kinds, askTwoAgain: Object.values(kinds).some((kind) => kind.ownYesFor.length > 0) ? asksForTwoAgain(rulesNow(workspace)) : [] };
    }
  } catch { /* No unverified numbers. */ }
  return { state: unavailable(approvalPolicyPath(workspace)), digest: null, kinds: {}, askTwoAgain: [] };
}

function places(workspace: string) {
  const snapshot = loadDestinationRegistrySnapshot(workspace);
  const registry = snapshot.state === "verified" ? snapshot.registry : null;
  let limited = true;
  try {
    limited = snapshot.state === "invalid" || Boolean(registry?.rules.length) ||
      managedResidencyRules(loadManagedState()).length > 0 || Boolean(loadActiveCompiledPolicy(workspace));
  } catch { /* Egress is refused if the active plan cannot be checked. */ }
  const state: State = registry ? "signed" : snapshot.state === "missing" ? "missing" : "not signed";
  return { state, limited, hosts: [...new Set(registry?.destinations.flatMap(place => place.match.hosts) ?? [])] };
}

function lastRuleSet(workspace: string) {
  const unknown = { ruleSet: null };
  try {
    if (!existsSync(transparencyLogPath(workspace))) return unknown;
    const log = verifiedTransparencyLog(workspace, { readOnly: true });
    if (!log.ok) return unknown;
    const entry = log.entries.filter(row => row.type === "POLICY_PACK_APPLIED").at(-1);
    if (!entry) return { ruleSet: null, noRuleSet: true };
    if (!entry.artifact.id || !AGENT_ID.test(entry.agentId)) return unknown;
    const pack = getPolicyPack(entry.artifact.id);
    if (!pack) return unknown;
    const diff = diffPolicyPack({ workspace, packId: pack.id, agentId: entry.agentId });
    return { ruleSet: { id: pack.id, name: pack.name, at: entry.ts, agentId: entry.agentId,
      changedSince: diff.files.filter(file => file.changed).map(file => basename(file.path)) } };
  } catch { return unknown; }
}

function snapshot(workspace: string) {
  const budget = limits(workspace), approval = approvals(workspace);
  const context = inspectToolhubContext(workspace);
  const trusted = context.integrity.status === "trusted";
  const tools = { state: trusted ? "signed" as const : unavailable(join(workspace, ".amc", "tools.yaml")),
    count: trusted ? context.tools.length : null };
  const firewall = inspectRuntimeFirewallPolicy(workspace);
  const filter = { state: firewall.integrity === "trusted" ? "signed" : firewall.integrity === "uninitialized" ? "missing" : "not signed",
    mode: firewall.integrity !== "trusted" || !firewall.policy ? null : firewall.policy.enabled ? firewall.policy.mode : "disabled" };
  const action = verifiedActionPolicy(workspace) ? "signed" : unavailable(actionPolicyPath(workspace));
  const destinations = places(workspace);
  return { limits: budget, approvals: approval, tools, places: destinations, filter, ...lastRuleSet(workspace), kinds: ruleKinds(workspace), signatures: signatureRules(workspace),
    files: [
      { path: ".amc/budgets.yaml", state: budget.state, signWith: "amc budgets sign" },
      { path: ".amc/approval-policy.yaml", state: approval.state, signWith: null },
      { path: ".amc/action-policy.yaml", state: action, signWith: "amc fix-signatures" },
      { path: ".amc/tools.yaml", state: tools.state, signWith: "amc tools sign" },
      { path: ".amc/residency/destinations.yaml", state: destinations.state, signWith: "amc residency init --file <yaml>" },
      { path: ".amc/firewall/policy.json", state: filter.state, signWith: null }
    ] };
}

export function houseRules(workspace: string): ReturnType<typeof snapshot> {
  return snapshot(workspace);
}
