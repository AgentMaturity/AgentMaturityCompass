import { existsSync } from "node:fs";
import { actionPolicyPath, actionPolicySigPath, loadActionPolicy, verifyActionPolicySignature } from "../../governor/actionPolicyEngine.js";
import { actionPolicyDeclaredAbsent } from "../../governor/actionPolicyStore.js";
import { readGovernorInputs, runGovernorCheck, type GovernorInputs } from "../../governor/governorCli.js";
import { signedRuleFor } from "../../rules/commandQuestions.js";
import type { ActionClass } from "../../types.js";
import { RUN_CODE_TOOL } from "../toolPipeline.js";
import type { ToolExecution, ToolGuard, ToolMode } from "../toolTypes.js";

/**
 * The governor's signed Action Policy on native tool calls (AXR-02), as ToolHub decides it.
 *
 * - No `.amc/action-policy.yaml` in a workspace created without one (its signed absence declaration verifies): not
 *   configured. Native calls are not checked against it (today's behaviour), and readiness and doctor say so.
 * - Removed after signing (no verifying absence declaration: `amc init` always signs a policy), or present but unsigned
 *   or tampered (or its signature left behind): every governed class is denied until it is restored or re-signed.
 * - Present and signed: the decision ToolHub makes for a call without a work order (risk tier `med`, no exec ticket).
 *   A denial denies; a downgrade to SIMULATE narrows the call's mode before it enters (see `actionPolicyMode`).
 */
export type ActionPolicyState = "not configured" | "signed" | "untrusted";

export function actionPolicyState(workspace: string): ActionPolicyState {
  if (!existsSync(actionPolicyPath(workspace))) {
    return existsSync(actionPolicySigPath(workspace)) || !actionPolicyDeclaredAbsent(workspace) ? "untrusted" : "not configured";
  }
  return verifyActionPolicySignature(workspace).valid ? "signed" : "untrusted";
}

const EXECUTION_STAGE_CONDITIONS = new Set(["incident-freeze", "budget-policy-signature", "execution-budget"]);

export interface ActionPolicyCall {
  readonly name: string;
  readonly agentId: string;
  readonly actionClass: ActionClass;
  readonly requestedMode: ToolMode;
  /**
   * A person's signed approval names this call. At entry this is the pipeline's expectation (the call carries, or will
   * be asked for, an approval through an approval gate); at the guard it is read from the bound authorization record,
   * whose approvals the authorization stage rechecks against the exact call and consumes before the body.
   */
  readonly approved?: boolean;
}

/** Whether a person's approval is bound to this call: approvals named in its authorization record. */
export function approvalBound(execution: Pick<ToolExecution, "authorization">): boolean {
  return (execution.authorization?.record.authority.approvals.length ?? 0) > 0;
}

/** Whether the rule in whose place nobody was asked still stands in the signed list. It counts like the yes of one person. */
const ruleStands = (workspace: string, execution: ToolExecution): boolean => execution.signedRule !== undefined && signedRuleFor(workspace, execution) === execution.signedRule;

/** Classes needing an exact approval binding, including normally unbound reads and low-impact writes. */
export function executeOnApprovalClasses(workspace: string): ReadonlySet<ActionClass> {
  if (actionPolicyState(workspace) !== "signed") return new Set();
  try {
    return new Set(loadActionPolicy(workspace).actions.filter(rule => rule.executeOnApproval || rule.sensitive).map(rule => rule.actionClass));
  } catch {
    return new Set();
  }
}

/** The Action Policy's verdict for one call, or null when it does not apply (not configured, or the Code Mode transport). */
function actionPolicyVerdict(workspace: string, call: ActionPolicyCall, read?: { readonly state: ActionPolicyState; readonly inputs: () => GovernorInputs }):
  { readonly denial: string | null; readonly mode: ToolMode; readonly reasons?: readonly string[]; readonly sensitive?: boolean; readonly failed?: readonly string[] } | null {
  // The transport is not a capability; each call it dispatches meets this verdict on its own name and class.
  if (call.name === RUN_CODE_TOOL) return null;
  const state = read?.state ?? actionPolicyState(workspace);
  if (state === "not configured") return null;
  if (state === "untrusted") {
    return { denial: existsSync(actionPolicyPath(workspace))
      ? "Action Policy is present but does not verify; every governed class is denied until .amc/action-policy.yaml is restored or re-signed (amc policy action init)"
      : "Action Policy was removed after signing; every governed class is denied until .amc/action-policy.yaml is restored from backup or re-created (amc policy action init)", mode: "SIMULATE" };
  }
  try {
    const decision = runGovernorCheck({ workspace, agentId: call.agentId, actionClass: call.actionClass, riskTier: "med", mode: call.requestedMode,
      // The command inside job_start meets this verdict as bash and is asked about there; a "never" still counts here.
      approvedByPerson: call.approved === true || call.name === "job_start", houseRulesOnly: true, ...(read === undefined ? {} : { inputs: read.inputs() }) });
    const failed = decision.conditionResults.filter((condition) => condition.passed === false).map((condition) => condition.conditionId);
    if (!decision.allowed) return { denial: `Action Policy denied ${call.actionClass}: ${decision.reasons.join(" ") || decision.matchedRuleId}`,
      mode: "SIMULATE", sensitive: failed.includes("sensitive-approval"), failed };
    // A freeze or an exhausted budget does not run an EXECUTE simulated: ToolHub refuses it at execution, and so does
    // this guard. The mode is left as requested so the budgets guard, composed before this one, names it first.
    if (failed.some((conditionId) => EXECUTION_STAGE_CONDITIONS.has(conditionId))) {
      return { denial: `Action Policy refused EXECUTE of ${call.actionClass}: ${decision.reasons.join(" ")}`, mode: call.requestedMode, failed };
    }
    return { denial: null, mode: decision.effectiveMode, reasons: decision.reasons, failed };
  } catch (error) {
    return { denial: `Action Policy could not be evaluated: ${error instanceof Error ? error.message : String(error)}`, mode: "SIMULATE" };
  }
}

/** The mode a call enters with: SIMULATE where the signed policy downgrades it, otherwise as requested. Never widens. */
export function actionPolicyMode(workspace: string): (call: ActionPolicyCall) => ToolMode {
  return (call) => call.requestedMode === "EXECUTE" && actionPolicyVerdict(workspace, call)?.mode === "SIMULATE" ? "SIMULATE" : call.requestedMode;
}

const BY_RULE = "[amc] Ran without a question. Rule: ";
/** The signed rule that let a call run without a question, and the output below that line. Null when AMC wrote no such line on top. */
export function ranByRule(output: string): { readonly rule: string; readonly output: string } | null {
  if (!output.startsWith(BY_RULE)) return null;
  const [head = "", ...rest] = output.split("\n");
  return { rule: head.slice(BY_RULE.length).replace(/\.$/, ""), output: rest.join("\n") };
}
/** What AMC itself writes on top of an answer: a rule let the call run, a person allowed it with words, or a stage refused it. */
const OWN_WORDS = /^\[amc\] (?:Ran without a question\. Rule: |(?:visibility|approval|guard|authorization) denied: )/;
/**
 * Why a call that asked for EXECUTE ran as SIMULATE (H-3), as one line appended to its output, so the model, print mode,
 * chat and stream-json all say nothing was executed and why. `otherNarrowing` names a narrowing the policy did not make
 * (an approval mode). A call that ran in the place of a question names its signed rule first, and no other output may
 * begin with those words, or with those of a refusal. Any other call that ran as requested is returned unchanged.
 */
export function simulationNotice(workspace: string, otherNarrowing: string | null): (output: string, call: ActionPolicyCall & { readonly effectiveMode: ToolMode; readonly signedRule?: string }) => string {
  return (raw, call) => {
    // Quote every apparent remark in tool output, including lines below an actual rule or remark.
    const output = raw.replace(/^([ \t]*)\[amc\] With the yes, /gm, "$1[tool output] With the yes, ");
    if (call.effectiveMode === "EXECUTE" && call.signedRule !== undefined) return `${BY_RULE}${call.signedRule}.\n${output}`;
    if (OWN_WORDS.test(output)) return `\n${output}`;
    // A READ_ONLY body has no effect to withhold: fs.read, glob and grep return real results under SIMULATE, and the
    // few that do hold back (ask_user, a tool of an MCP server) say so in their own output.
    if (call.requestedMode !== "EXECUTE" || call.effectiveMode !== "SIMULATE" || call.actionClass === "READ_ONLY") return output;
    const verdict = actionPolicyVerdict(workspace, call);
    const reasons = verdict?.mode === "SIMULATE" ? (verdict.reasons ?? []) : [];
    const onApproval = verdict?.mode === "SIMULATE" && call.approved !== true && actionPolicyVerdict(workspace, { ...call, approved: true })?.mode === "EXECUTE";
    const why = onApproval
      ? `the signed Action Policy runs ${call.actionClass} only after a person approves the call, and nobody was asked (start the agent with --approval-mode default to be asked)`
      : verdict?.mode === "SIMULATE"
      ? `the signed Action Policy runs ${call.actionClass} as SIMULATE${reasons.length === 0 ? "" : ` (${reasons.slice(0, 2).join("; ")}${reasons.length > 2 ? `; +${reasons.length - 2} more` : ""})`}`
      : otherNarrowing ?? `${call.actionClass} was narrowed to SIMULATE`;
    return `${output}\nsimulated, not executed: ${why}; see \`amc governor check --agent ${call.agentId} --action ${call.actionClass} --risk med --mode execute\``;
  };
}

/**
 * The guard, evaluated again immediately before the body. A policy that narrowed after the call entered (for example a
 * freeze declared meanwhile) denies an EXECUTE call rather than letting it run with the mode it entered with.
 */
export function actionPolicyGuard(workspace: string): ToolGuard {
  return (execution) => {
    // The preflight only decides whether to ask. The executable pass has no preApproval flag and needs a bound record.
    const verdict = actionPolicyVerdict(workspace, { ...execution, approved: approvalBound(execution) || ruleStands(workspace, execution) });
    if (verdict === null) return undefined;
    if (verdict.sensitive && execution.preApproval) {
      const preview = actionPolicyVerdict(workspace, { ...execution, approved: true });
      return preview?.denial ?? undefined;
    }
    if (verdict.denial !== null) return verdict.denial;
    return execution.effectiveMode === "EXECUTE" && verdict.mode !== "EXECUTE"
      ? `Action Policy now permits only SIMULATE for ${execution.actionClass}` : undefined;
  };
}

/** What the native runtime does with one class of action in this workspace (UX-06), from the verdict the guard uses. */
type ActionOutcome = "runs" | "asks a person" | "dry run" | "blocked" | "no signed policy";

/** What a person's yes leads to. */
export type AfterYes = "runs" | "simulated" | "refused" | "unknown";

export interface PolicyOutcome {
  readonly actionClass: ActionClass;
  readonly outcome: ActionOutcome;
  readonly reasons: readonly string[];
  readonly afterYes: AfterYes;
  /** The conditions of the decision that still fail once a person approved the call. */
  readonly failed: readonly string[];
}

/**
 * For each class, what really happens to a call that asks to run it: read from the signed Action Policy in force through
 * the same verdict `actionPolicyGuard` and `actionPolicyMode` apply, with and without a person's approval
 * (`executeOnApproval`). A read returns real results even as a dry run, so a readable READ_ONLY class runs. `given` are
 * rules already read, or rules nobody signed yet (the preview of a switch).
 */
export function actionPolicyOutcomes(workspace: string, agentId: string, classes: readonly ActionClass[],
  given?: { readonly state: ActionPolicyState; readonly inputs: () => GovernorInputs }): PolicyOutcome[] {
  // One read of the policy state and the governor's inputs serves every class of this request (each read alone scans
  // the ledger for budget usage); the guard and the mode still read them fresh for every call.
  let inputs: GovernorInputs | undefined;
  const read = given ?? { state: actionPolicyState(workspace), inputs: () => (inputs ??= readGovernorInputs(workspace, agentId)) };
  return classes.map((actionClass): PolicyOutcome => {
    const call = { name: "governor-outcome", agentId, actionClass, requestedMode: "EXECUTE" as const };
    const alone = actionPolicyVerdict(workspace, call, read);
    if (alone === null) return { actionClass, outcome: "no signed policy", reasons: ["No signed Action Policy applies in this workspace."], afterYes: "unknown", failed: [] };
    const really = (one: { readonly mode: ToolMode }) => one.mode === "EXECUTE" || actionClass === "READ_ONLY", reasons = alone.denial === null ? alone.reasons ?? [] : [alone.denial];
    if (alone.denial === null && really(alone)) return { actionClass, outcome: "runs", reasons, afterYes: "runs", failed: alone.failed ?? [] };
    const approved = actionPolicyVerdict(workspace, { ...call, approved: true }, read) ?? alone, failed = approved.failed ?? [];
    const afterYes = approved.denial !== null ? "refused" : really(approved) ? "runs" : "simulated";
    return { actionClass, outcome: afterYes === "runs" ? "asks a person" : alone.denial === null ? "dry run" : "blocked", reasons, afterYes, failed };
  });
}
