/**
 * How many people have to say yes to one call. The signed rule of its kind decides. For a command in the fence an owner
 * who works alone may have signed that the own yes is enough: the rule then names the tool, and its number stays. So
 * everything else of this kind keeps its number, and an older AMC, which does not know the name, asks for it here too.
 */
import { approvalRuleForAction, loadVerifiedApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import type { ApprovalClassPolicy, ApprovalPolicy } from "../approvals/approvalPolicySchema.js";
import { nativeShellReadiness } from "../sandbox/nativeShellGate.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import type { ToolsConfig } from "../toolhub/toolsSchema.js";
import type { ActionClass } from "../types.js";

/** The question how an earlier action ended. `settles` names the tool of that action. */
export const RESOLVE_TOOL = "amc.action.resolve";
/** Any other name in the file changes nothing. */
export const OWN_YES_TOOLS: ReadonlySet<string> = new Set(["bash"]);
const OWN_YES_MINUTES = 15;

export interface AskedCall { readonly toolName: string; readonly actionClass: ActionClass; readonly settles?: string }

export function approvalRuleForCall(policy: ApprovalPolicy, { toolName, actionClass, settles }: AskedCall): ApprovalClassPolicy {
  const rule = approvalRuleForAction(policy, actionClass), tool = toolName === RESOLVE_TOOL ? settles : toolName;
  if (tool === undefined || !OWN_YES_TOOLS.has(tool) || rule.ownYesFor?.includes(tool) !== true) return rule;
  return { ...rule, requiredApprovals: Math.min(rule.requiredApprovals, 1), requireDistinctUsers: false, ttlMinutes: Math.min(rule.ttlMinutes, OWN_YES_MINUTES) };
}

/** Whether AMC runs commands here behind its own fence. Another computer and the way without a fence do not count. */
export function commandsFenced(workspace: string, tools?: ToolsConfig | null): boolean {
  const list = tools ?? loadVerifiedToolsConfigSnapshot(workspace), config = "tools" in list ? list : list.signatureValid ? list.config : null;
  const fence = config?.tools.allowedTools.find(({ name }) => name === "bash")?.nativeSandbox;
  return fence !== undefined && fence.remote === undefined && nativeShellReadiness(workspace).decision === "confined";
}

/** Whether the own yes may count for a question that a chat of AMC asks. Nobody else asks this: a hook, ToolHub and an agent build keep the number of the rule. */
export function ownYesCounts(workspace: string, toolName: string): boolean {
  if (!OWN_YES_TOOLS.has(toolName)) return false;
  const { policy } = loadVerifiedApprovalPolicy(workspace);
  return policy?.approvalPolicy.actionClasses.WRITE_HIGH?.ownYesFor?.includes(toolName) === true && commandsFenced(workspace);
}
