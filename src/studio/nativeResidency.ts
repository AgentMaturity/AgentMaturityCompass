/** Admission refusals in a native task's words (split from nativeTaskService.ts for its line budget). */
import { BUSY_AT_START, busyWords, RECORDS_BUSY, recordsBusy } from "../ledger/recordsBusy.js";
import { aiCodes, aiWords } from "../llm/aiFailures.js";
import { z } from "zod";
import { ACP_ERROR } from "../acp/acpErrors.js";
import { UPDATE_POLICY_REFUSED } from "../lifecycle/updatePolicyEvidence.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { AI_RULE_WORDS, residencyRouteWords, ROUTE_REFUSAL_START, storageAdmissionRefusal } from "../residency/admissionWords.js";
import { EGRESS_CHANNELS, type EgressChannel } from "../residency/types.js";
import { AMCNativeRefusedError, AMCNativeUnresponsiveError } from "../sdk/nativeAgentErrors.js";
import { NATIVE_TASK_MAX_MESSAGES, NativeTaskServiceError } from "./nativeTaskTypes.js";
import { NEVER_CLOSED_FINDING, NEVER_CLOSED_NEXT_STEP, TRUST_LIST_NEXT_STEP } from "../session/startRefusal.js";
import { SKILL_TOOLS_UNKNOWN } from "../skills/skillEvidence.js";

/**
 * The check SessionService.open runs, asked first, so a refused start uses no task slot and names its reason in words
 * (409 NATIVE_RESIDENCY_REFUSED, with the decision's reason and detail codes). It refuses exactly what session open would.
 */
export function assertNativeStorageAdmission(workspace: string): void {
  const refusal = storageAdmissionRefusal(workspace);
  if (refusal !== null) throw new NativeTaskServiceError("RESIDENCY_REFUSED", 409, refusal.message, { reason: refusal.reason, detail: refusal.detail });
}

/** Preserve the runtime's coded update refusal without exposing other startup exceptions. */
export function nativeUpdateStartupRefusal(error: unknown): unknown {
  const code = error instanceof AMCNativeRefusedError ? (error.data as { code?: unknown } | null)?.code : undefined;
  if (code === BUSY_AT_START || code === RECORDS_BUSY) return new NativeTaskServiceError(code, 409, busyWords(code));
  if (recordsBusy(error)) return new NativeTaskServiceError(BUSY_AT_START, 409, busyWords(BUSY_AT_START));
  // A start refused because the history failed authentication: its code and the fixed next step (src/acp/acpConnection.ts).
  if (error instanceof AMCNativeRefusedError && (error.data as { code?: unknown } | null | undefined)?.code === "AMC_EVIDENCE_INTEGRITY") {
    if ((error.data as { reason?: unknown }).reason === "RECORD_NEVER_CLOSED") return new NativeTaskServiceError("RECORD_NEVER_CLOSED", 409, `${NEVER_CLOSED_FINDING} ${NEVER_CLOSED_NEXT_STEP}`);
    const guidance = nativeFailureGuidance("AMC_EVIDENCE_INTEGRITY");
    return new NativeTaskServiceError("AMC_EVIDENCE_INTEGRITY", 409, `AMC_EVIDENCE_INTEGRITY: ${guidance.summary} Next: ${guidance.nextAction}`);
  }
  // The AMC home trust list stopped the start (src/acp/acpConnection.ts): its fixed code and the renewal step only.
  const trustList = error instanceof AMCNativeRefusedError ? (error.data as { code?: unknown } | null | undefined)?.code : undefined;
  if (typeof trustList === "string" && /^(TRUST_LIST_[A-Z_]{1,40}|ROLLBACK_DETECTED|FORK_DETECTED)$/.test(trustList)) {
    return new NativeTaskServiceError(trustList, 409, `${trustList}: The AMC home trust list on this machine cannot be used, so the session did not start. Next: ${TRUST_LIST_NEXT_STEP}`);
  }
  // The chat cannot go on, because AMC cannot read which tools a skill closed in it (src/session/sessionResume.ts).
  if (error instanceof AMCNativeRefusedError && (error.data as { reason?: unknown } | null | undefined)?.reason === "SKILL_TOOLS_UNKNOWN") {
    return new NativeTaskServiceError("SKILL_TOOLS_UNKNOWN", 409, SKILL_TOOLS_UNKNOWN);
  }
  if (!(error instanceof AMCNativeRefusedError) || error.code !== ACP_ERROR.startupRefused) return error;
  if ((error.data as { reason?: unknown } | null)?.reason !== UPDATE_POLICY_REFUSED) return error;
  return new NativeTaskServiceError("UPDATE_POLICY_REFUSED", 409, oneLineText(error.message, 512));
}

const UNCLEAN = "AMC could not finish this answer. Look on the page Evidence before you send your message again.";
const FIXED = /^[a-z_]{1,64}$/;
const fixed = (value: unknown): value is string => typeof value === "string" && FIXED.test(value);
/** AMC's own budget refused the turn's next model request, as the runtime's ACP error data names it (P0-59). */
const BUDGET_GUIDANCE = nativeFailureGuidance("AMC_NATIVE_BUDGET_REFUSED");

/**
 * Why the turn of one task revision failed, as Studio keeps it on the signed task descriptor so the words survive a restart:
 * fixed codes only (re-checked on every read), never a provider message or anything secret.
 */
const HOOK_CODES = ["AMC_PROMPT_HOOK_UNTRUSTED", "AMC_PROMPT_HOOK_REFUSED", "AMC_AGENT_RULES_REFUSED", "AMC_ABOUT_YOU_REFUSED", "AMC_NO_CHANGE_TO_SHOW", "AMC_CHANGE_NOT_READ", "KILL_SWITCH_ACTIVE"] as const; // refusals whose fixed words say everything
/**
 * Review M1-4: what Studio withdrew after the failed turn, from a fresh read of the session's approval rows: the ids
 * withdrawn (none is an empty list), or `withdrawalUnread` when they could not be read. A failure kept before this
 * field existed carries neither, and its words then claim no withdrawal.
 */
const withdrawal = { withdrawn: z.array(z.string().min(1).max(256)).max(32).optional(), withdrawalUnread: z.literal(true).optional() };
export type Withdrawal = { withdrawn?: string[]; withdrawalUnread?: true };
const revision = z.number().int().min(1).max(NATIVE_TASK_MAX_MESSAGES);
export const turnFailureSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("ai"), revision, code: z.enum(aiCodes), returnsAt: z.number().int().nonnegative().max(8640000000000000).optional(), ...withdrawal }),
  z.object({ kind: z.literal("budget"), revision, ...withdrawal }).strict(),
  z.object({ kind: z.literal("hook"), revision, code: z.enum(HOOK_CODES), ...withdrawal }).strict(),
  z.object({ kind: z.literal("unresponsive"), revision, during: z.enum(["work", "person-wait", "person-wait-limit"]),
    limitMs: z.number().int().min(1).max(2_147_483_647), ...withdrawal }).strict(),
  z.object({ kind: z.literal("residency"), revision, channel: z.enum(EGRESS_CHANNELS),
    reason: z.string().regex(FIXED), detail: z.string().regex(FIXED), ...withdrawal }).strict()
]);

/** What was withdrawn, in words: which requests, none, or that they could not be read; "" when nothing was recorded. */
export function withdrawalWords(result: Withdrawal): string {
  if (result.withdrawalUnread === true) return "The session's approval requests could not be read, so none was withdrawn; check the signed approval inbox.";
  if (result.withdrawn === undefined) return "";
  if (result.withdrawn.length === 0) return "No approval request was left pending.";
  return result.withdrawn.length === 1 ? `Approval request ${result.withdrawn[0]} was withdrawn.` : `Approval requests ${result.withdrawn.join(", ")} were withdrawn.`;
}
const withWithdrawal = (words: string, failure: Withdrawal): string => [words, withdrawalWords(failure)].filter(Boolean).join(" ");
export type TurnFailure = z.infer<typeof turnFailureSchema>;

/** The fixed codes of a turn refused by AMC's budget or a residency check (ACP error data, src/acp/acpAgentServer.ts); null otherwise. */
export function nativeTurnFailure(error: unknown, revision: number): TurnFailure | null {
  // The client stopped a runtime that stopped answering; its own fixed words (src/sdk/nativeAgentErrors.ts).
  if (error instanceof AMCNativeUnresponsiveError) return { kind: "unresponsive", revision, during: error.during, limitMs: error.limitMs };
  if (recordsBusy(error)) return { kind: "ai", revision, code: RECORDS_BUSY };
  if (!(error instanceof AMCNativeRefusedError)) return null;
  const data = error.data as { code?: unknown; failureCodes?: unknown; residency?: { code?: unknown; reason?: unknown; detail?: unknown; channel?: unknown } } | undefined;
  const busy: unknown = Array.isArray(data?.failureCodes) ? data.failureCodes.at(-1) : data?.code;
  if (busy === RECORDS_BUSY || busy === BUSY_AT_START) return { kind: "ai", revision, code: busy };
  if (Array.isArray(data?.failureCodes) && data.failureCodes.includes(BUDGET_GUIDANCE.code)) return { kind: "budget", revision };
  const hook = HOOK_CODES.find(code => Array.isArray(data?.failureCodes) && data.failureCodes.includes(code));
  if (hook !== undefined) return { kind: "hook", revision, code: hook };
  const { code, reason, detail, channel } = data?.residency ?? {};
  if (code !== "AMC_RESIDENCY_EGRESS_BLOCKED" || !fixed(reason) || !fixed(detail) || !(EGRESS_CHANNELS as readonly unknown[]).includes(channel)) return null;
  return { kind: "residency", revision, channel: channel as EgressChannel, reason, detail };
}

/** A kept turn failure in words: which limit or which kind of destination, why and the next step. */
export function turnFailureWords(failure: TurnFailure, plan = false, workspace?: string): string {
  if (failure.kind === "ai") return withWithdrawal(aiWords(failure, plan), failure);
  if (failure.kind === "hook") { const guidance = nativeFailureGuidance(failure.code); return withWithdrawal(`${guidance.summary} ${guidance.nextAction}`, failure); }
  if (failure.kind === "unresponsive") {
    const withdrawn = withdrawalWords(failure) || "Check the signed approval inbox for any request left pending.";
    return `${new AMCNativeUnresponsiveError(failure.during, failure.limitMs).message} ${withdrawn} Refresh status, then resume the task to continue; nothing was retried.`;
  }
  return withWithdrawal(failure.kind === "budget" ? `${BUDGET_GUIDANCE.summary} No provider request was sent for it. ${BUDGET_GUIDANCE.nextAction}`
    : `${residencyRouteWords(failure.channel, failure.reason, failure.detail, workspace)} No automatic retry was sent.`, failure);
}

/**
 * Why a turn did not complete, for a task's error. A residency check that refused one of its requests is said in words
 * (which kind of destination, why and the next step) from the ACP error data's fixed codes only (src/acp/acpAgentServer.ts);
 * any other failure keeps the generic sentence.
 */
export function nativeTurnFailureWords(error: unknown): string {
  const failure = nativeTurnFailure(error, 1);
  return failure !== null && failure.kind !== "budget" ? turnFailureWords(failure) : UNCLEAN;
}

/** Whether a task's error is nativeTurnFailureWords' residency sentence (Studio writes it; A4 shows it on the project page). */
export const isResidencyTurnWords = (error: string | null): error is string => error?.startsWith(ROUTE_REFUSAL_START) === true || error?.startsWith(AI_RULE_WORDS) === true;
