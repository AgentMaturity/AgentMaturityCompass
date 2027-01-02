/**
 * What happens to each kind of action here, and what a person's yes changes, in words a person can use. The outcomes
 * route, the answer after a yes (approvals/approvalOutcome.ts) and the switch for an existing workspace
 * (governor/workingRules.ts) all take it from here, so they never say different things about the same call.
 */
import { existsSync } from "node:fs";
import { basename, dirname } from "node:path";
import { defaultApprovalPolicy, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalClassPolicy, ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { terminalApproverAllowed } from "../approvals/approvalQuorum.js";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import type { UserRole } from "../auth/roles.js";
import { dailyToolBudgetRefusal } from "../budgets/budgets.js";
import { resolveAgentId } from "../fleet/paths.js";
import { managedApprovalRequirement, managedFloorDenial } from "../managed/managedFloor.js";
import { managedApprovalRule } from "../managed/managedFloorMerge.js";
import { loadManagedState, type ManagedState } from "../managed/managedPolicy.js";
import { evaluateRuntimeFirewall } from "../runtime/firewall.js";
import { missingWorkingRules } from "../setup/startingRules.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { actionPolicyOutcomes, actionPolicyState, type ActionPolicyState, type AfterYes, type PolicyOutcome } from "../tools/guards/actionPolicyGuard.js";
import { approvalRuleForCall, commandsFenced, OWN_YES_TOOLS } from "../rules/callRule.js";
import type { ActionClass } from "../types.js";
import { hostDbPath } from "../workspaces/workspacePaths.js";
import { ACTION_CLASSES } from "./actionCatalog.js";
import { agentNumbers } from "./agentDailyLimit.js";
import { folderNote, toolRefusal } from "./agentReach.js";
import { questionOf, readAgentRules, refusalOf, stopOf, type AgentRulesState } from "./agentRules.js";
import { readGovernorInputs, type GovernorInputs } from "./governorCli.js";

/** Everything these answers are made of, read once. The switch asks the same question about rules that nobody signed yet. */
export interface RulesInForce {
  readonly workspace: string;
  readonly agentId: string;
  readonly policyState: ActionPolicyState;
  readonly governor: () => GovernorInputs;
  /** Null: the file does not verify, and then every call is refused. */
  readonly tools: ToolsConfig | null;
  readonly toolsDigest: string | null;
  readonly firewall: "open" | "missing" | "untrusted";
  /** Null: the file does not verify, and then nothing can be asked. */
  readonly approvals: ApprovalPolicy | null;
  /** The active accounts. Null: AMC cannot say, because the file does not verify or the accounts are kept by a host. */
  readonly people: readonly { readonly userId: string; readonly username: string; readonly roles: readonly UserRole[] }[] | null;
  /** The rules an organisation installed on this computer (HP-22). */
  readonly organisation: ManagedState;
  /** The stricter rules of this one agent. */
  readonly own: AgentRulesState;
}

export interface KindOutcome {
  readonly actionClass: ActionClass;
  /** What happens to a call of this kind before anybody was asked. */
  readonly outcome: PolicyOutcome["outcome"];
  readonly reasons: readonly string[];
  /** What a complete yes leads to here, with everything else that can hold the call back. */
  readonly afterYes: AfterYes;
  /** How many people the approval rules ask, and how many people here may answer. Null: AMC cannot say. */
  readonly peopleNeeded: number | null;
  readonly peopleHere: number | null;
  /** The tools of this kind in the signed tool list, without those the organisation refuses. */
  readonly tools: readonly string[];
  readonly sentence: string;
}

function peopleHere(workspace: string): RulesInForce["people"] {
  if (!existsSync(usersConfigPath(workspace))) return basename(dirname(workspace)) === "workspaces" && existsSync(hostDbPath(dirname(dirname(workspace)))) ? null : [];
  try { return listVerifiedUsers(workspace).users.filter((user) => user.status === "ACTIVE"); }
  catch { return null; }
}

export function rulesInForce(workspace: string, agentIdInput?: string): RulesInForce {
  const agentId = resolveAgentId(workspace, agentIdInput);
  let inputs: GovernorInputs | undefined;
  const tools = loadVerifiedToolsConfigSnapshot(workspace), approvals = loadVerifiedApprovalPolicy(workspace);
  const firewall = evaluateRuntimeFirewall({ workspace, content: "{}", direction: "request", source: "sdk", agentId, record: false });
  return { workspace, agentId, policyState: actionPolicyState(workspace), governor: () => (inputs ??= readGovernorInputs(workspace, agentId)),
    tools: tools.signatureValid ? tools.config : null, toolsDigest: tools.digestSha256,
    firewall: firewall.action !== "block" ? "open" : firewall.mode === "missing-policy" ? "missing" : "untrusted",
    // The first question writes this file, with exactly these values.
    approvals: approvals.verdict === "missing" ? defaultApprovalPolicy() : approvals.policy, people: peopleHere(workspace), organisation: loadManagedState(),
    own: readAgentRules(workspace, agentId) };
}

/** How many people here may answer a question under this rule. Null: AMC cannot say. */
export const peopleWho = ({ people }: RulesInForce, { rolesAllowed }: Pick<ApprovalClassPolicy, "rolesAllowed">): number | null =>
  people === null ? null : people.filter(({ roles }) => roles.some((role) => rolesAllowed.includes(role))).length;

/** The rule under which AMC would raise a question of this kind now, or null when it cannot raise one. */
function questionRule(rules: RulesInForce, actionClass: ActionClass, toolName: string, ofChat: boolean): ApprovalClassPolicy | null {
  if (rules.approvals === null) return null;
  const needsOne = questionOf(rules.own, actionClass) !== null
    || (rules.policyState === "signed" && rules.governor().policy.actions.some((rule) => rule.actionClass === actionClass && rule.sensitive));
  try {
    const rule = managedApprovalRule(rules.organisation, approvalRuleForCall(rules.approvals, { toolName: ofChat ? toolName : "", actionClass }), toolName, actionClass);
    return needsOne ? { ...rule, requiredApprovals: Math.max(1, rule.requiredApprovals) } : rule;
  } catch { return null; } // the organisation's own rules cannot be checked
}

export const TOO_FEW_PEOPLE = "Too few people here may say yes, so it cannot run yet. Invite someone.";

function askingSentence(rule: ApprovalClassPolicy, here: number | null): string {
  const needed = rule.requiredApprovals;
  if (needed === 0) return NOBODY_ASKED;
  const parts = [`It asks first. ${needed === 1 ? "One person says" : `${needed === 2 ? "Two" : needed} people say`} yes, then it runs.`];
  if (rule.requireDistinctUsers) parts.push("A person who started the agent while signed in does not count.");
  else if (needed > 1) parts.push("The same person may say yes more than once.");
  if (here !== null && !terminalApproverAllowed(rule)) {
    if (here < (rule.requireDistinctUsers ? needed : 1)) parts.push(TOO_FEW_PEOPLE);
    else if (rule.requireDistinctUsers && here === needed) parts.push("When one of them starts the agent, you need one more.");
  }
  return parts.join(" ");
}

export const ORGANISATION_REFUSES = "Your organisation does not allow this kind of action on this computer.";
export const organisationRefuses = ({ organisation }: RulesInForce, actionClass: ActionClass): boolean =>
  organisation.state === "active" && organisation.policy.floor.execute?.denyClasses?.includes(actionClass) === true;

/** The signed rule runs this kind only after a yes, and the approval rule asks nobody for one. */
export const NOBODY_ASKED = "Nobody is asked, so nothing changes. An owner has to set one yes here.";
const BAD_FILE = "It does not run, because AMC could not check the rules. An owner has to look at them.";
const refused = (sentence: string): { afterYes: AfterYes; sentence: string } => ({ afterYes: "refused", sentence });

const USED_UP = "It does not run any more today, because the limit for today is used up.";
/** Why a call that a yes would run does not run today, or null. The number itself is the last one, and calls that are still open count. */
function noneLeft(rules: RulesInForce, actionClass: ActionClass, left: (actionClass: ActionClass) => string | null): string | null {
  if (left(actionClass) !== null) return USED_UP;
  const { budget } = rules.governor(), { toolExecutes, toolPending } = budget.usage.daily;
  if (dailyToolBudgetRefusal(budget, actionClass) === null) return null;
  return toolExecutes[actionClass] + toolPending[actionClass] > 0 ? USED_UP : "It does not run. The limit of this workspace for this kind of action is 0 a day.";
}

/** The first of these that applies gives the sentence: a file that does not verify, a stop, no firewall, the organisation, the agent's own rules, the limit, the rules. */
function verdict(rules: RulesInForce, row: PolicyOutcome, rule: ApprovalClassPolicy | null, here: number | null, switched: boolean, { beyond, spent }: { readonly beyond: string | null; readonly spent: string | null }): { afterYes: AfterYes; sentence: string } {
  const failed = new Set(row.failed);
  if (rules.policyState === "untrusted" || rules.tools === null || rules.firewall === "untrusted" || failed.has("budget-policy-signature")
    || (rule === null && row.outcome === "asks a person")) return refused(BAD_FILE);
  if (failed.has("incident-freeze")) return refused("It does not run now, because work is stopped.");
  if (rules.firewall === "missing") return refused("It does not run. No tool works here until an owner switches the working rules on.");
  if (row.outcome === "no signed policy") return { afterYes: "unknown", sentence: "AMC cannot say what happens. This workspace has no signed rules." };
  if (organisationRefuses(rules, row.actionClass)) return refused(`It does not run. ${ORGANISATION_REFUSES}`);
  const stopped = stopOf(rules.own);
  if (stopped !== null) return refused(stopped);
  if (refusalOf(rules.own, row.actionClass) !== null) return refused("It does not run. The rules of this agent say never.");
  if (beyond !== null) return refused(`It does not run. ${beyond}`);
  if (failed.has("execution-budget")) return refused(USED_UP);
  if (spent !== null) return refused(spent);
  if (row.afterYes === "refused") return refused("It does not run. The rules of this workspace do not allow this kind of action.");
  if (row.afterYes === "runs") return { afterYes: "runs", sentence: row.outcome === "runs" ? "It runs on its own." : askingSentence(rule!, here) };
  const { summary, policy } = rules.governor(), onYes = policy.actions.some((one) => one.actionClass === row.actionClass && one.executeOnApproval);
  const badRun = (summary.trust.runRefusal ?? summary.trust.runTrustGap) !== undefined;
  return { afterYes: "simulated", sentence: badRun && (onYes || switched)
    ? "AMC only simulates it, also after a yes, because the last score of this agent could not be checked. Run the score again. If that does not help, run amc verify all."
    : switched ? "AMC only simulates it, also after a yes, because the rules of this workspace do not let a yes run it. An owner can switch that on."
      : "AMC only simulates it, also after a yes. A yes never runs this kind of action here." };
}

/** What the switch would sign here, or null when there is nothing to switch on or a file cannot be checked. */
export function workingRulesMissing(rules: RulesInForce): ReturnType<typeof missingWorkingRules> {
  return rules.policyState !== "signed" || rules.tools === null || rules.approvals === null || rules.firewall === "untrusted" ? null
    : missingWorkingRules({ policy: rules.governor().policy, tools: rules.tools, toolsDigest: rules.toolsDigest, approvals: rules.approvals, firewall: rules.firewall === "open" });
}

/** What happens to each kind. With `only` it is about calls of this one tool in a chat, for which the own yes may be enough. `program`: it is enough for a tool of a tool program (rules/programYes.ts). */
export function kindOutcomes(rules: RulesInForce, classes: readonly ActionClass[] = ACTION_CLASSES, only?: string, program = false): KindOutcome[] {
  const switched = new Set(workingRulesMissing(rules)?.kinds ?? []), left = agentNumbers(rules.workspace, rules.agentId, rules.own);
  const ownYesFor = (tool: string): boolean => { const kind = OWN_YES_TOOLS.get(tool); return kind !== undefined && rules.approvals?.approvalPolicy.actionClasses[kind]?.ownYesFor?.includes(tool) === true
    && rules.tools?.tools.allowedTools.find(({ name }) => name === tool)?.context?.kind !== "mcp" && (tool !== "bash" || commandsFenced(rules.workspace, rules.tools)); };
  const alone = program || (only !== undefined && ownYesFor(only));
  const outOfReach = (tool: string): string | null => toolRefusal(rules.own, rules.workspace, tool);
  return actionPolicyOutcomes(rules.workspace, rules.agentId, classes, { state: rules.policyState, inputs: rules.governor }).map((row) => {
    const { actionClass } = row;
    const offered = (rules.tools?.tools.allowedTools ?? []).filter((tool) => tool.actionClass === actionClass && (only === undefined || tool.name === only)
      && managedFloorDenial(rules.organisation, { name: tool.name, definition: tool, declaredClass: actionClass, requestedMode: "SIMULATE" }) === undefined).map((tool) => tool.name);
    const tools = offered.filter((tool) => outOfReach(tool) === null);
    const asks = row.outcome === "runs" && (managedApprovalRequirement(rules.organisation, tools[0] ?? "", null, actionClass) ?? questionOf(rules.own, actionClass)) !== null;
    const spent = row.afterYes === "runs" ? noneLeft(rules, actionClass, left) : null, beyond = tools.length === 0 && offered[0] !== undefined ? outOfReach(offered[0]) : null;
    const never = organisationRefuses(rules, actionClass) || refusalOf(rules.own, actionClass) !== null || beyond !== null || spent !== null;
    const outcome = never ? "blocked" : asks ? "asks a person" : row.outcome;
    const rule = questionRule(rules, actionClass, tools[0] ?? "", alone);
    const here = rule === null ? null : peopleWho(rules, rule);
    const { afterYes, sentence } = verdict(rules, { ...row, outcome }, rule, here, switched.has(actionClass), { beyond, spent });
    const note = rules.tools !== null && offered.length === 0 ? " No tool of this kind is switched on here." : afterYes === "refused" ? "" : `${folderNote(rules.own, tools)}${only !== undefined ? "" : actionClass === "WRITE_HIGH" && ownYesFor("bash") ? " To run a command in a chat, one yes is enough, also from the person who asked."
      : actionClass === "NETWORK_EXTERNAL" && ownYesFor("web_fetch") ? " To open a web page in a chat, one yes is enough, also from the person who asked." : ""}`;
    return { actionClass, outcome, reasons: never ? [sentence] : row.reasons, afterYes, peopleNeeded: rule?.requiredApprovals ?? null, peopleHere: here, tools,
      sentence: `${sentence}${note}` };
  });
}

/** The answer of `GET /api/v1/governor/outcomes`. */
export function governorOutcomes(workspace: string, agentIdInput?: string): { readonly agentId: string; readonly policy: ActionPolicyState; readonly canSwitchOn: boolean;
  readonly agentRules: AgentRulesState["state"]; readonly outcomes: readonly KindOutcome[] } {
  const rules = rulesInForce(workspace, agentIdInput);
  return { agentId: rules.agentId, policy: rules.policyState, canSwitchOn: workingRulesMissing(rules) !== null, agentRules: rules.own.state, outcomes: kindOutcomes(rules) };
}
