import { loadApprovalPolicy, verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { cancelApprovalRequestForIntent } from "../approvals/approvalEngine.js";
import { verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { requireWorkspaceTrust, suppliedTrustConsent } from "../security/workspaceTrust.js";
import { NativeTaskServiceError, type NativeTaskSteerResult } from "./nativeTaskTypes.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { turnFailureWords, withdrawalWords, type Withdrawal } from "./nativeResidency.js";
import { readNativeTaskProjection } from "./nativeTaskProjection.js";
import type { PersonWait } from "../acp/acpRuntimeContracts.js";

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

/** The kept failure of the descriptor's current revision in words (a refusal, or a runtime stopped as unresponsive), or null. */
export const keptFailureWords = (d: NativeTaskDescriptor): string | null => d.lastFailure?.revision === d.revision ? turnFailureWords(d.lastFailure) : null;
/** A task's error when no runtime of this process holds it: the kept failure of its latest turn, else a possibly started one. */
export const restingError = (d: NativeTaskDescriptor): string | null => keptFailureWords(d)
  ?? (d.pendingTurn ? "The prior submission may have started. No request was replayed; inspect evidence and explicitly resume before a new turn." : null);
/** A running turn Studio stopped at the end of its runtime's lifetime (the lease it was minted with ends then), with what was withdrawn. */
export const lifetimeStopWords = (result: Withdrawal): string => ["Studio stopped this task's runtime at the end of its one-hour lifetime, so the running turn was stopped.",
  withdrawalWords(result), "Resume the task to continue; the action is asked for again."].filter(Boolean).join(" ");

/**
 * Review M1-4: after a failed or force-closed turn, re-read the session's own pending approval requests from the store
 * (a fresh authenticated projection, never a cached view) and withdraw each, so a grant arriving later is not a grant for
 * an action nobody is asking about. Returns what was withdrawn; one already settled is left and not counted.
 */
export function withdrawStrandedApprovals(workspace: string, sessionId: string | null | undefined, agentId: string): Withdrawal {
  if (!sessionId) return { withdrawn: [] };
  let approvals: readonly { readonly approvalRequestId: string }[];
  try {
    const projection = readNativeTaskProjection(workspace, sessionId, agentId);
    if (projection.approvalError !== null) return { withdrawalUnread: true };
    approvals = projection.approvals;
  } catch { return { withdrawalUnread: true }; }
  const withdrawn: string[] = [];
  for (const { approvalRequestId } of approvals) {
    try { cancelApprovalRequestForIntent({ workspace, agentId, approvalId: approvalRequestId }); withdrawn.push(approvalRequestId); }
    catch { /* already decided, expired or withdrawn */ }
  }
  return { withdrawn };
}

/** Both passes of one stop together: what the failed turn withdrew and what the stop withdrew after it. */
export const joinWithdrawals = (a: Withdrawal | undefined, b: Withdrawal): Withdrawal => a?.withdrawalUnread || b.withdrawalUnread ? { withdrawalUnread: true }
  : { withdrawn: [...(a?.withdrawn ?? []), ...(b.withdrawn ?? [])] };

/**
 * Review M1-1, Studio side: Studio reads the signed approval store, so a person-wait notice pauses the turn clock only
 * while the approval it names is one of this task's session's own pending requests (signed, integrity-checked, matched to
 * the session's approval rows, PENDING) with the expiry the notice claims. Anything else reads as no wait at all.
 */
export function sessionWaitJustified(workspace: string, sessionId: string | null | undefined, agentId: string, noticeSession: string, wait: PersonWait): boolean {
  if (!sessionId || noticeSession !== sessionId) return false;
  try {
    return readNativeTaskProjection(workspace, sessionId, agentId).approvals
      .some(approval => approval.approvalRequestId === wait.approvalRequestId && approval.status === "PENDING" && approval.expiresTs === wait.expiresTs);
  } catch { return false; }
}
