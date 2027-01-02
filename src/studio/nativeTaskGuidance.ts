import { loadApprovalPolicy, verifyApprovalPolicySignature } from "../approvals/approvalPolicyEngine.js";
import { approvalStatusPayload, cancelApprovalRequestForIntent } from "../approvals/approvalEngine.js";
import { verifyBudgetsConfigSignature } from "../budgets/budgets.js";
import { inspectRuntimeFirewallPolicy } from "../runtime/firewall.js";
import { requireWorkspaceTrust, suppliedTrustConsent } from "../security/workspaceTrust.js";
import { NativeTaskServiceError, type NativeTaskSteerResult } from "./nativeTaskTypes.js";
import { timeWords, type ChatTimes } from "./chatTimes.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { nativeTurnFailure, nativeTurnFailureWords, turnFailureWords, withdrawalWords, type TurnFailure, type Withdrawal } from "./nativeResidency.js";
import { readNativeTaskProjection } from "./nativeTaskProjection.js";
import type { PersonWait } from "../acp/acpRuntimeContracts.js";
import type { AMCNativeClientOptions } from "../sdk/nativeAgentClient.js";
import { bindStudioPersonWaitCheck } from "../sdk/nativeSdkLaunch.js";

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
export const keptFailureWords = (d: NativeTaskDescriptor, workspace?: string): string | null => d.lastFailure?.revision === d.revision ? turnFailureWords(d.lastFailure, d.provider === "chatgpt", workspace) : null;
/** A task's error when no runtime of this process holds it: the kept failure of its latest turn, else a possibly started one. */
export const restingError = (d: NativeTaskDescriptor, workspace?: string): string | null => keptFailureWords(d, workspace)
  ?? (!d.sessionId && d.retiringLeaseIds?.length
    ? "No session is attached. If the start was interrupted, choose End temporary permission. Studio will not resend the prompt." : null)
  ?? (d.trial?.approvedPlan && !d.sessionId ? d.pendingTurn
    ? "Studio saved this request. No session is attached yet. Check its status or cancel the pending start."
    : "The start stopped with no attached model session. Review a new run when you are ready." : null)
  ?? (d.pendingTurn && !d.sessionId && d.tools === "workspace"
    ? "No session is attached. Check the earlier request before sending another prompt. Studio did not replay it." : null)
  ?? (d.pendingTurn ? "AMC stopped before the last answer was finished. It did not send your message a second time. Read the chat, then go on with your next message." : null);
/** A running turn Studio stopped at the end of its runtime's lifetime (the lease it was minted with ends then), with what was withdrawn. */
export const lifetimeStopWords = ({ lifetimeMs }: ChatTimes) => (result: Withdrawal): string => [`AMC ends the program behind a chat after ${timeWords(lifetimeMs)}, so the answer that was being written was stopped.`,
  withdrawalWords(result), "Send a message to go on. The action is asked for again."].filter(Boolean).join(" ");
/** A plan chat has no tools, so nothing is withdrawn; its pass from OpenAI ends before the runtime does. */
export const planPassStopWords = (): string => "The pass from OpenAI for this chat ended, so AMC stopped the answer. If some words arrived, they are not a finished answer. "
  + "Go on with this chat and send it again. AMC says so if you must sign in first.";

/**
 * Review M1-4: after a failed or force-closed turn, re-read the session's own pending approval requests from the store
 * (a fresh authenticated projection, never a cached view) and withdraw each, so a grant arriving later is not a grant for
 * an action nobody is asking about. Returns what was withdrawn; one already settled is left and not counted.
 */
function withdrawStrandedApprovals(workspace: string, sessionId: string | null | undefined, agentId: string): Withdrawal {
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
const joinWithdrawals = (a: Withdrawal | undefined, b: Withdrawal): Withdrawal => a?.withdrawalUnread || b.withdrawalUnread ? { withdrawalUnread: true }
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

/** Who a task is, for its withdrawals: the workspace, the task's session (none before it opened) and its agent. */
interface TaskRef { readonly workspace: string; readonly sessionId: string | null | undefined; readonly agentId: string }

/**
 * Review M1-4, a turn that failed with an error: withdraw from a fresh read, and the task's words and the failure to keep
 * (with what was withdrawn), or no kept failure for an error that has no fixed words.
 */
export function failedTurnOutcome(task: TaskRef, error: unknown, revision: number): { readonly withdrawal: Withdrawal; readonly failure: TurnFailure | null; readonly error: string } {
  const withdrawal = withdrawStrandedApprovals(task.workspace, task.sessionId, task.agentId);
  const turnFailure = nativeTurnFailure(error, revision), failure = turnFailure && { ...turnFailure, ...withdrawal };
  const words = failure ? turnFailureWords(failure, false, task.workspace)
    : `${error instanceof NativeTaskServiceError ? error.message : nativeTurnFailureWords(error)} ${withdrawalWords(withdrawal)}`.trim();
  return { withdrawal, failure, error: words };
}

/**
 * The task's state after a signed turn ending: idle, or for `error` or `interrupted` failed, with what a fresh read
 * withdrew (review M1-4) and the words that say so.
 */
export function endedTurnState(task: TaskRef, reason: string): { readonly withdrawal: Withdrawal | undefined; readonly state: "idle" | "failed"; readonly error: string | null } {
  if (reason !== "error" && reason !== "interrupted") return { withdrawal: undefined, state: "idle", error: null };
  const withdrawal = withdrawStrandedApprovals(task.workspace, task.sessionId, task.agentId);
  return { withdrawal, state: "failed", error: `The signed native turn ended with ${reason}; no successful task is claimed. ${withdrawalWords(withdrawal)}`.trim() };
}

/** Review M1-1: Studio options whose client pauses only for a notice `sessionWaitJustified` confirms for this task. */
export const bindTaskWaitCheck = (options: AMCNativeClientOptions, task: () => TaskRef, raised?: (id: string) => void): AMCNativeClientOptions =>
  bindStudioPersonWaitCheck(options, (noticeSession, wait) => {
    const ref = task();
    if (!sessionWaitJustified(ref.workspace, ref.sessionId, ref.agentId, noticeSession, wait)) return false;
    raised?.(wait.approvalRequestId);
    return true;
  });

/** `CHAT_WAITS`: an answer ended with a plan or a question. Which of the two, and in which chat, stands only in the list of its person. */
export type ApprovalNotice = (type: "CHAT_WAITS" | "APPROVAL_REQUEST_CREATED" | "APPROVAL_CANCELLED" | "APPROVAL_EXPIRED" | "APPROVAL_CONSUMED", agentId: string) => void;

/** Heartbeats repeat. Announce each verified wait once, and check for withdrawals made inside the child at turn end. */
export function approvalUpdates(workspace: string, notify?: ApprovalNotice): {
  raised(task: NativeTaskDescriptor, id: string): void;
  settled(task: NativeTaskDescriptor): void;
} {
  const waiting = new Map<string, Set<string>>();
  return {
    raised({ taskId, agentId }, id) {
      if (!notify) return;
      const ids = waiting.get(taskId) ?? new Set<string>();
      if (ids.has(id)) return;
      ids.add(id);
      waiting.set(taskId, ids);
      notify("APPROVAL_REQUEST_CREATED", agentId);
    },
    settled({ taskId, agentId }) {
      const ids = waiting.get(taskId);
      waiting.delete(taskId);
      for (const approvalId of ids ?? []) {
        try {
          const { status } = approvalStatusPayload({ workspace, agentId, approvalId });
          if (status === "CANCELLED" || status === "EXPIRED" || status === "CONSUMED") notify?.(`APPROVAL_${status}`, agentId);
        } catch { /* A missing record cannot confirm a change. */ }
      }
    }
  };
}

/**
 * Review M1-4, a stop during a turn (the runtime is gone): withdraw what is still pending, joined with what the failed turn
 * withdrew, and the task's words: the stop's own words, or a failed release's words with what was withdrawn.
 */
export function stopOutcomeWords(task: TaskRef, earlier: Withdrawal | undefined, failedWords: string | null, why: (withdrawal: Withdrawal) => string): string {
  const withdrawal = joinWithdrawals(earlier, withdrawStrandedApprovals(task.workspace, task.sessionId, task.agentId));
  return failedWords !== null ? `${failedWords} ${withdrawalWords(withdrawal)}`.trim() : why(withdrawal);
}
