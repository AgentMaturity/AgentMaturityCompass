import { loadApprovalPolicy, verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { requireWorkspaceTrust, suppliedTrustConsent } from "../security/workspaceTrust.js";
import { NativeTaskServiceError, type NativeTaskSteerResult } from "./nativeTaskTypes.js";

/** How long a steer request waits for the agent to read the text before it answers "pending". */
const STEER_ANSWER_MS = 10_000;
const STEER_UNREAD = "The agent has not read it yet. It reads it at its next safe point, after the step it is on now (a tool call, or a wait for approval), and the conversation then shows it. If the turn ends first, it is not used.";

/**
 * The runtime answers a steer when the agent reads the text, and a turn waiting on a tool call or an approval reads
 * nothing for minutes. Answer the person after a short wait instead; what happens later is in the session record.
 */
export function answerSteerWithin(answer: Promise<NativeTaskSteerResult>): Promise<NativeTaskSteerResult> {
  let timer: NodeJS.Timeout | undefined;
  const unread = new Promise<NativeTaskSteerResult>(done => { timer = setTimeout(() => done({ status: "pending", turn: null, reason: STEER_UNREAD }), STEER_ANSWER_MS); });
  answer.catch(() => { /* After the window a failure is the runtime's record, not this request's. */ });
  return Promise.race([answer, unread]).finally(() => clearTimeout(timer));
}

/**
 * SH-SANDBOX-07: a folder this machine never trusted is refused by the runtime as it opens the session, where the reason
 * cannot cross ACP. Ask the same question before any runtime starts, so the task says why and what to run. Consent given
 * at Studio start (AMC_TRUST_WORKSPACE=1) goes to the runtime, which records it.
 */
export function assertFolderTrustedForRuntime(workspace: string, childEnv: NodeJS.ProcessEnv): void {
  if (suppliedTrustConsent(undefined, childEnv) !== null) return;
  const trust = requireWorkspaceTrust(workspace, null, { env: childEnv });
  if (!trust.ok) throw new NativeTaskServiceError("WORKSPACE_NOT_TRUSTED", 409, trust.reason);
}

/** Every unmet workspace-tool condition by name, after the toolset's own blockers (a missing firewall is one of those). */
export function workspaceToolBlockers(workspace: string, readinessBlockers: readonly string[]): { readonly blockers: readonly string[]; readonly firewallTrusted: boolean } {
  const policy = loadApprovalPolicy(workspace).approvalPolicy.actionClasses.WRITE_HIGH, firewall = inspectRuntimeFirewallPolicy(workspace);
  return { firewallTrusted: firewall.integrity === "trusted", blockers: [...readinessBlockers,
    ...(firewall.integrity === "invalid" ? [`${firewall.reason ?? "the runtime firewall policy does not verify"} — inspect: amc firewall status`] : []),
    ...(verifyApprovalPolicySignature(workspace).valid ? [] : ["the approval policy signature does not verify"]),
    ...(verifyBudgetsConfigSignature(workspace).valid ? [] : ["the budgets signature does not verify"]),
    ...(policy && policy.requiredApprovals > 0 ? [] : ["the WRITE_HIGH approval policy has no reviewer quorum"])] };
}
