/**
 * How many people have to say yes to one call. The signed rule of its kind decides. For a command in the fence, for AMC's own
 * tools for web pages, and for the tools of a tool program, an owner who works alone may have signed that the own yes is enough: the rule then names the tool or the program, and its number stays. So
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
/** The tools for which an own yes may be enough, each in its own kind. Any other name in the file changes nothing. */
export const OWN_YES_TOOLS: ReadonlyMap<string, ActionClass> = new Map([["bash", "WRITE_HIGH"], ["web_fetch", "NETWORK_EXTERNAL"], ["web_search", "NETWORK_EXTERNAL"]]);
const OWN_YES_MINUTES = 15;
/** AMC's own name of a tool of a program. The rule names the program with the fingerprint of the person's yes to it, and programYes.ts looks at that before a question. */
const PROGRAM_TOOL = /^mcp_([a-zA-Z0-9_-]{1,32})_[0-9a-f]{16}$/;
const named = ({ ownYesFor = [] }: ApprovalClassPolicy, tool: string, actionClass: ActionClass): boolean => {
  if (OWN_YES_TOOLS.get(tool) === actionClass) return ownYesFor.includes(tool);
  const id = actionClass === "WRITE_HIGH" ? PROGRAM_TOOL.exec(tool)?.[1] : undefined;
  return id !== undefined && ownYesFor.some((name) => name.startsWith(`mcp:${id}:`));
};

export interface AskedCall { readonly toolName: string; readonly actionClass: ActionClass; readonly settles?: string }

export function approvalRuleForCall(policy: ApprovalPolicy, { toolName, actionClass, settles }: AskedCall): ApprovalClassPolicy {
  const rule = approvalRuleForAction(policy, actionClass), tool = toolName === RESOLVE_TOOL ? settles : toolName;
  if (tool === undefined || !named(rule, tool, actionClass)) return rule;
  return { ...rule, requiredApprovals: Math.min(rule.requiredApprovals, 1), requireDistinctUsers: false, ttlMinutes: Math.min(rule.ttlMinutes, OWN_YES_MINUTES) };
}

/** Whether AMC runs commands here behind its own fence. Another computer and the way without a fence do not count. */
export function commandsFenced(workspace: string, tools?: ToolsConfig | null): boolean {
  const list = tools ?? loadVerifiedToolsConfigSnapshot(workspace), config = "tools" in list ? list : list.signatureValid ? list.config : null;
  const fence = config?.tools.allowedTools.find(({ name }) => name === "bash")?.nativeSandbox;
  return fence !== undefined && fence.remote === undefined && nativeShellReadiness(workspace).decision === "confined";
}

/** Whether the own yes may count for a question that a chat of AMC asks about a command or a web page. Nobody else asks this: a hook, ToolHub and an agent build keep the number of the rule. */
export function ownYesCounts(workspace: string, toolName: string): boolean {
  const kind = OWN_YES_TOOLS.get(toolName);
  if (kind === undefined || loadVerifiedApprovalPolicy(workspace).policy?.approvalPolicy.actionClasses[kind]?.ownYesFor?.includes(toolName) !== true) return false;
  if (toolName === "bash") return commandsFenced(workspace);
  // A tool of a program gets no own yes by its name, whatever it calls itself (programYes.ts).
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace);
  return signatureValid && config?.tools.allowedTools.some(({ name, context }) => name === toolName && context?.kind !== "mcp") === true;
}
