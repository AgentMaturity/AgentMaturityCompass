/**
 * The terminal answerer: AMC's own approvals engine (plan P3.3, ADR-4).
 *
 * The seam does NOT decide approvals and does not store them. `src/approvals/`
 * already does that, with signed hash-chained request and decision files, a
 * quorum evaluator that understands distinct approvers and role allowlists, a
 * TTL, delivery to humans, and an inbox. This module is a THIN FAIL-CLOSED
 * ADAPTER over that engine — a translation from its six-state vocabulary into
 * the seam's three-valued one, and nothing else. Building a second approval
 * system beside it would mean two answers to "was this approved", which is one
 * answer too many.
 *
 * WHY THE SEAM DOES THE WAITING. The engine is create-then-poll:
 * `createApprovalForIntent` returns PENDING synchronously and the decision
 * arrives later, in a DIFFERENT PROCESS — `amc approvals decide`, the studio
 * server, a webhook — as new signed files on disk. There is no in-process event
 * to await, so somebody has to watch. That somebody is here.
 *
 * WHY POLLING AND NOT A WATCHER. `fs.watch` misses events on network
 * filesystems and behaves differently on every platform, and a missed event on
 * an approval seam is not a slow prompt, it is a hang. Every poll re-reads the
 * authoritative signed state, so a dropped notification cannot cause a stall —
 * the next read still sees the truth. The cost of that choice is bounded by the
 * backoff schedule.
 *
 * WHY THERE IS NO SEAM-LOCAL TIMEOUT ON THIS WAIT. The bound is `expiresTs` on
 * the SIGNED request, which comes from the signed approval policy's `ttlMinutes`
 * for this action class. A stopwatch here that was shorter than that TTL would
 * clamp a genuine, in-time, multi-approver grant to `unavailable` — and a human
 * who takes eleven minutes on a fifteen-minute TTL is not an error condition,
 * they are the entire point of human-in-the-loop. The operator's policy decides
 * how long a question may stay open; this module obeys it.
 */
import { verifiedActionPolicy } from "../../governor/actionPolicyStore.js";
import { readContainedOrNull } from "../../utils/containedFs.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { sha256Hex } from "../../utils/hash.js";
import { ownYesHere, programYesCounts } from "../../rules/programYes.js";
import {
  approvalStatusPayload,
  cancelApprovalRequestForIntent,
  createApprovalForIntent,
  verifyApprovalForExecution
} from "../approvalEngine.js";
import {
  DEFAULT_POLL_SCHEDULE,
  type ApprovalAnswer,
  type ApprovalAsk,
  type ApprovalPollSchedule,
  type ApprovalWaitRuntime
} from "./approvalSeamTypes.js";
import { ON_CHAT_YES } from "../../session/approvalEventMeta.js";
import type { ApprovalRequestRecord } from "../approvalSchemas.js";
import { denialWords, yesWords } from "./denialWords.js";
import { refusedForNobody } from "../../vault/nobodyHere.js";

export interface EngineApprovalInput {
  readonly workspace: string;
  readonly agentId: string;
  /** The seam's audit id. Passed to the engine as its `intentId`, so the two records name each other. */
  readonly approvalId: string;
  /** The signed chat that asks. With it, and only then, a yes for this chat can answer (standing/grant.ts). */
  readonly sessionId?: string | null;
  readonly ask: ApprovalAsk;
  readonly runtime: ApprovalWaitRuntime;
  readonly poll?: ApprovalPollSchedule;
  /** Called once the engine request exists, so a UI can render the pending prompt. */
  readonly onRaised?: (approvalRequestId: string) => void;
  /** Who started the session asking (P1-78); recorded on the engine request. */
  readonly initiator?: string;
  /** Work without a person: what needs a yes is refused before a request is written, so nobody can answer it later. */
  readonly refuses?: true;
}

/** The sentence for the record, and what the AI reads after it. */
const NOBODY_HERE = "Nobody is here to say yes, so AMC did not do this step. Do what you can without it, and say at the end what is missing.";

/** What the engine decided, in the seam's vocabulary. */
export interface EngineVerdict {
  readonly answer: ApprovalAnswer;
  readonly approvalRequestId: string | null;
  readonly reason: string;
  /** An owner signed another list of tools while the question waited, so nobody can answer it any more. The asker looks at the call again. */
  readonly listChanged?: true;
  /** What the person wrote with the answer, for the asker. The signed decision holds it; the answer row does not repeat it. */
  readonly said?: string;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Whether the asker has withdrawn the question.
 *
 * A FUNCTION rather than an inline `signal?.aborted` check, because the control
 * flow analyser narrows the inline form to `false` after the first test and then
 * refuses to compile the second — which is precisely backwards for a value that
 * exists in order to change while the loop below is waiting.
 */
function withdrawn(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Why the asker withdrew, in words: a runtime that shut down says so; any other stop keeps the general sentence. */
function withdrawnWords(signal: AbortSignal | undefined): string {
  const cause = (signal?.reason as { kind?: unknown } | undefined)?.kind;
  return cause === "disposed" ? "withdrawn because the runtime shut down before an answer arrived"
    : "withdrawn by the asker before an answer arrived";
}

/**
 * Withdraw a question nobody answered.
 *
 * Not hygiene — safety. A PENDING request that is abandoned stays approvable,
 * and a grant arriving after the asker gave up is a grant for an action nobody
 * is still asking about. Cancelling closes it. A throw here is swallowed because
 * the request may already be terminal, and failing to tidy up must not change
 * the verdict the caller is about to receive.
 */
function withdraw(workspace: string, agentId: string, approvalRequestId: string): void {
  try {
    cancelApprovalRequestForIntent({ workspace, agentId, approvalId: approvalRequestId });
  } catch {
    // Already denied, expired, consumed or cancelled. Nothing left to withdraw.
  }
}

/** The question is bound to the list of tools and the House rules that it was asked under. Only files that verify count as other ones. */
function rulesChangedSince(workspace: string, { boundHashes }: ApprovalRequestRecord): boolean {
  try {
    const fingerprint = (file: string): string => sha256Hex(readContainedOrNull(workspace, `.amc/${file}`, 4 * 1024 * 1024) ?? "");
    if (fingerprint("tools.yaml") === boundHashes.toolsHash) {
      if (fingerprint("action-policy.yaml") === boundHashes.policyHash) return false;
      const house = verifiedActionPolicy(workspace);
      return house !== null && house.digest !== boundHashes.policyHash;
    }
    const { signatureValid, digestSha256 } = loadVerifiedToolsConfigSnapshot(workspace);
    return signatureValid && digestSha256 !== boundHashes.toolsHash;
  } catch { return false; } // half written: the next look tells
}

/** Whether a yes for this chat has just answered the question. Then nobody is asked and no notice goes out. */
async function answeredForChat({ workspace, sessionId, ask }: EngineApprovalInput, request: ApprovalRequestRecord): Promise<boolean> {
  if (ask.mayStand !== true || ask.humanRequired === true || !sessionId || ask.display === undefined) return false;
  const { answerOnStandingYes } = await import("../standing/grant.js");
  return answerOnStandingYes(workspace, request, { sessionId, call: { toolName: ask.toolName, ...ask.display }, mayStand: true });
}

/**
 * Raise one approval and wait for the engine to settle it.
 *
 * Returns `unavailable` — never a throw — for every failure that is not a
 * decision, because the caller's contract is three-valued and `unavailable`
 * already means "nobody decided, do not proceed".
 */
export async function decideThroughApprovalsEngine(input: EngineApprovalInput): Promise<EngineVerdict> {
  const { workspace, agentId, approvalId, ask, runtime } = input;
  const schedule = input.poll ?? DEFAULT_POLL_SCHEDULE;
  const mode = ask.mode ?? "EXECUTE";

  if (withdrawn(ask.signal)) {
    return {
      answer: "unavailable",
      approvalRequestId: null,
      reason: "withdrawn before the approval was raised"
    };
  }

  if (input.refuses === true) return { answer: "unavailable", approvalRequestId: null, reason: NOBODY_HERE };

  // Nobody sits at a terminal and AMC opened the folder by itself: a question would only wait until it runs out.
  const nobody = refusedForNobody(workspace, ask);
  if (nobody !== null) return { answer: "unavailable", approvalRequestId: null, reason: nobody };

  let raised: ReturnType<typeof createApprovalForIntent>;
  let ownYes = false;
  try {
    ownYes = ownYesHere(workspace, ask.toolName);
    raised = createApprovalForIntent({
      workspace,
      agentId,
      // The seam's audit id IS the engine's intent id. That is the whole
      // correlation mechanism: the signed session rows carry `approvalId`, the
      // signed engine request carries the same string as `intentId`, and neither
      // schema had to learn about the other.
      intentId: approvalId,
      toolName: ask.toolName,
      actionClass: ask.actionClass,
      ...(ask.classFloor ? { classFloor: ask.classFloor } : {}),
      ...(ownYes ? { ownYes: true } : {}),
      requestedMode: mode,
      effectiveMode: mode,
      riskTier: ask.riskTier,
      intentPayload: ask.intentPayload,
      ...(ask.reviewFiles ? { files: ask.reviewFiles() } : {}),
      ...(ask.humanRequired === true ? { quorumFloor: { requiredApprovals: 1 } } : {}),
      ...(ask.workOrderId === undefined ? {} : { workOrderId: ask.workOrderId }),
      ...(input.initiator === undefined ? {} : { initiator: input.initiator })
    });
  } catch (error) {
    // FAIL CLOSED, and say so in the row. The engine refuses to raise a question
    // it cannot raise honestly — an approval policy that exists but is unsigned,
    // an action class the policy has no rule for. None of those is a grant, and
    // none of them may be quietly turned into one.
    return {
      answer: "unavailable",
      approvalRequestId: null,
      reason: `the approvals engine refused to raise the question: ${messageOf(error)}`
    };
  }

  const approvalRequestId = raised.request.approvalRequestId;
  const onChatYes = await answeredForChat(input, raised.request);
  if (!onChatYes) {
    input.onRaised?.(approvalRequestId);
    void import("../../integrations/connectionNotices.js").then(m => m.reconcileNotices(workspace, "requests")).catch(() => {});
  }
  const deadline = raised.request.expiresTs;
  let delay = schedule.firstDelayMs;

  for (;;) {
    if (withdrawn(ask.signal)) {
      withdraw(workspace, agentId, approvalRequestId);
      return {
        answer: "unavailable",
        approvalRequestId,
        reason: withdrawnWords(ask.signal)
      };
    }

    let status: string;
    let quorum: { required: number; received: number };
    try {
      const state = approvalStatusPayload({ workspace, agentId, approvalId: approvalRequestId });
      status = state.status;
      quorum = { required: state.quorum.required, received: state.quorum.received };
    } catch (error) {
      // The request record no longer loads or no longer verifies. Something
      // tampered with the chain the answer would come from, so there is no
      // trustworthy answer to have.
      return {
        answer: "unavailable",
        approvalRequestId,
        reason: `the approval request could not be read back: ${messageOf(error)}`
      };
    }

    // The person signed meanwhile that the own yes is enough for this tool program: the next question asks for one yes.
    const signedSince = status === "PENDING" && !ownYes && raised.request.requiredApprovals > 1 && programYesCounts(workspace, ask.toolName);
    if (signedSince || (status === "PENDING" && rulesChangedSince(workspace, raised.request))) {
      withdraw(workspace, agentId, approvalRequestId);
      return { answer: "unavailable", approvalRequestId, listChanged: true, reason: "the signed rules changed while the question waited, so AMC looks at this step again" };
    }

    if (status !== "PENDING") {
      return settle(input, approvalRequestId, status, quorum, onChatYes);
    }

    if (runtime.now() >= deadline) {
      // Belt and braces. The engine's own quorum evaluation reports EXPIRED once
      // the TTL passes, so this branch is normally unreachable; it exists so a
      // clock that disagrees with the engine's cannot turn the wait into an
      // unbounded loop.
      withdraw(workspace, agentId, approvalRequestId);
      return {
        answer: "unavailable",
        approvalRequestId,
        reason: `approval expired with ${quorum.received}/${quorum.required} approvals`
      };
    }

    await runtime.sleep(delay, ask.signal);
    delay = Math.min(delay * 2, schedule.maxDelayMs);
  }
}

/**
 * Translate one terminal engine status into the seam's vocabulary.
 *
 * Only QUORUM_MET can become `allow`, and even then only after
 * `verifyApprovalForExecution` re-checks the grant. That second check is not
 * ceremony: it re-verifies the request signature and the whole decision chain,
 * and it re-compares the action policy, tool config and budget digests the
 * request was BOUND to against what is on disk now. An approval collected before
 * an operator swapped the tool config is not an approval for what is about to
 * run, and this is where that is caught.
 */
function settle(
  input: EngineApprovalInput,
  approvalRequestId: string,
  status: string,
  quorum: { required: number; received: number },
  onChatYes: boolean
): EngineVerdict {
  if (status === "DENIED") {
    const said = denialWords(input.workspace, input.agentId, approvalRequestId);
    return { answer: "deny", approvalRequestId, reason: "an approver denied the request", ...(said === null ? {} : { said }) };
  }
  if (status === "EXPIRED") {
    // The signed request's TTL passed: the same words as the belt-and-braces branch, whichever side noticed first.
    return { answer: "unavailable", approvalRequestId, reason: `approval expired with ${quorum.received}/${quorum.required} approvals` };
  }
  if (status !== "QUORUM_MET") {
    // EXPIRED, CANCELLED, CONSUMED. None is a decision about THIS ask: an
    // expired question was never answered, a cancelled one was withdrawn, and a
    // consumed grant has already been spent on some execution.
    return {
      answer: "unavailable",
      approvalRequestId,
      reason: `the approval settled ${status} without granting this request`
    };
  }

  const verified = verifyApprovalForExecution({
    workspace: input.workspace,
    approvalId: approvalRequestId,
    expectedAgentId: input.agentId,
    expectedIntentId: input.approvalId,
    expectedToolName: input.ask.toolName,
    expectedActionClass: input.ask.actionClass
  });
  if (!verified.ok) {
    return {
      answer: "unavailable",
      approvalRequestId,
      reason: `quorum was met but the grant did not verify: ${verified.error ?? "unknown"}`
    };
  }
  const remark = onChatYes ? null : yesWords(input.workspace, input.agentId, approvalRequestId);
  return {
    answer: "allow",
    ...(remark === null ? {} : { said: remark }),
    approvalRequestId,
    reason: onChatYes ? ON_CHAT_YES : `quorum met and verified (${quorum.received}/${quorum.required} approvals)`
  };
}
