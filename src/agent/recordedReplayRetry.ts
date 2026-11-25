/**
 * HP-43: replay of request-boundary retries inside one step (src/agent/requestRetry.ts).
 *
 * A retried step holds, per failed attempt, `request/header`, `request/failure` and `loop/retry` with decision
 * `retry`, then the final attempt's `request/header` and `request/response`. Replay gives each attempt its recorded
 * failure through the stock stream recorder, so the real `decideRetry` runs under the route's retry policy rebuilt from
 * the signed run settings, and then compares the decision this build took with the recorded one, attempt by attempt.
 *
 * Refused by name: a failed attempt that produced blocks (partial reply), a give-up followed by another route
 * (failover), a context-window overflow (compact and retry), a residency refusal, and a retry policy recorded only as
 * a digest. Jitter is not recorded, so a local backoff wait is checked to lie inside the policy's jitter range; a
 * provider-requested wait is checked exactly.
 */
import { z } from "zod";
import { LLM_FAILURE_CODE, LlmError } from "../llm/llmFailure.js";
import { resolveRetryPolicy, type ResolvedRetryPolicy, type RetryPolicyConfig } from "../llm/retryPolicy.js";
import { readLoopRetryMeta, type LoopRetryMeta } from "../session/loopEventMeta.js";
import type { RequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { decideRetry } from "./requestRetry.js";

export interface RecordedFailedAttempt {
  readonly header: RequestHeaderMeta;
  readonly error: LlmError;
  readonly kind: "error" | "aborted";
  readonly httpStatus: number | null;
  readonly connectFailed?: string;
  readonly policy: { readonly mode: "normal" | "always"; readonly retryable: boolean };
  readonly retry: LoopRetryMeta;
}

export class RetryRefused extends Error {
  constructor(readonly reason: string) { super(reason); }
}

const failureSchema = z.object({
  outcome: z.literal("failed"), finishReason: z.enum(["error", "aborted"]), httpStatus: z.number().int().nullable(),
  blocks: z.array(z.unknown()), residency: z.never().optional(), connectFailed: z.string().min(1).max(64).optional(),
  usage: z.object({ reported: z.boolean().optional() }).passthrough().optional(),
  failure: z.object({ message: z.string().min(1), code: z.string().min(1).max(64), status: z.number().int().nullable(),
    providerRetryAfterMs: z.number().positive().nullable(), providerDelayHeader: z.string().optional(), requestId: z.string().min(1).nullable() }),
  policy: z.object({ mode: z.enum(["normal", "always"]), retryable: z.boolean() })
});

function meta(row: EvidenceEvent): Record<string, unknown> {
  return JSON.parse(row.meta_json) as Record<string, unknown>;
}

function failedAttempt(rows: readonly EvidenceEvent[], headerRow: EvidenceEvent, header: RequestHeaderMeta, attempt: number): RecordedFailedAttempt {
  const failureRow = rows.find(row => row.event_type === "request/failure" && meta(row).headerEventId === headerRow.id);
  const retryRow = failureRow && rows.find(row => row.event_type === "loop/retry" && meta(row).outcomeEventId === failureRow.id);
  if (!failureRow || !retryRow || rows.indexOf(failureRow) > rows.indexOf(retryRow)) throw new RetryRefused("unsupported-history");
  const parsed = failureSchema.safeParse(meta(failureRow));
  if (!parsed.success) throw new RetryRefused("unsupported-history");
  const { failure, blocks, usage } = parsed.data;
  if (failure.code === LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED) throw new RetryRefused("unsupported-overflow-retry");
  if (blocks.length > 0 || usage?.reported === true) throw new RetryRefused("unsupported-partial-reply");
  const retry = readLoopRetryMeta(retryRow.meta_json);
  if (retry === null || retry.attempt !== attempt || retry.headerEventId !== headerRow.id) throw new RetryRefused("unsupported-history");
  // In a step that completed, a give-up is followed only by another route.
  if (retry.decision !== "retry") throw new RetryRefused("unsupported-failover");
  let error: LlmError;
  try {
    error = new LlmError(failure.message, failure.code, { ...(failure.status === null ? {} : { status: failure.status }),
      ...(failure.providerRetryAfterMs === null ? {} : { providerRetryAfterMs: failure.providerRetryAfterMs }),
      ...(failure.providerDelayHeader === undefined ? {} : { providerDelayHeader: failure.providerDelayHeader }),
      ...(failure.requestId === null ? {} : { requestId: failure.requestId }) });
  } catch { throw new RetryRefused("unsupported-history"); }
  return { header, error, kind: parsed.data.finishReason, httpStatus: parsed.data.httpStatus, policy: parsed.data.policy, retry,
    ...(parsed.data.connectFailed === undefined ? {} : { connectFailed: parsed.data.connectFailed }) };
}

/** The failed attempts before a step's final header, in recorded order. Every failure and retry row must be accounted for. */
export function recordedFailedAttempts(rows: readonly EvidenceEvent[], headers: readonly { row: EvidenceEvent; meta: RequestHeaderMeta }[]): RecordedFailedAttempt[] {
  const attempts = headers.slice(0, -1).map(({ row, meta: header }, index) => failedAttempt(rows, row, header, index + 1));
  const count = (type: EvidenceEvent["event_type"]) => rows.filter(row => row.event_type === type).length;
  if (count("request/failure") !== attempts.length || count("loop/retry") !== attempts.length) throw new RetryRefused("unsupported-history");
  return attempts;
}

/** The route's retry policy from the signed run setting: absent means the default; a digest-only setting cannot be rebuilt. */
export function recordedRetryConfig(setting: unknown): RetryPolicyConfig | undefined {
  if (setting === null) return undefined;
  if (typeof setting !== "string" || setting.startsWith("sha256:")) throw new RetryRefused("unsupported-retry-policy");
  try {
    const config = JSON.parse(setting) as RetryPolicyConfig;
    resolveRetryPolicy(config, "replay.retry");
    return config;
  } catch { throw new RetryRefused("unsupported-retry-policy"); }
}

export interface RetryDifference {
  /** Index into the recorded failed attempts, in run order. */
  readonly index: number;
  readonly attempt: number;
  readonly fields: string[];
  readonly expected: string;
  readonly actual: string;
}

type ReplayedRetry = { readonly retry: LoopRetryMeta | null; readonly policy: { mode: unknown; retryable: unknown } | null };

function delayAllowed(policy: ResolvedRetryPolicy, recorded: RecordedFailedAttempt, actual: LoopRetryMeta): boolean {
  if (recorded.retry.delaySource === "provider") return recorded.retry.delayMs === actual.delayMs;
  const low = decideRetry(policy, recorded.error.failure, recorded.retry.attempt, () => 0).delayMs;
  const high = decideRetry(policy, recorded.error.failure, recorded.retry.attempt, () => 1 - Number.EPSILON).delayMs;
  const wait = recorded.retry.delayMs;
  return low !== null && high !== null && wait !== null && wait >= low && wait <= high;
}

/** The first attempt whose retry decision, as this build took it in the replay, differs from the recorded one. */
export function firstRetryDifference(policy: ResolvedRetryPolicy, recorded: readonly RecordedFailedAttempt[], replayed: readonly ReplayedRetry[]): RetryDifference | null {
  for (const [index, expected] of recorded.entries()) {
    const { retry, policy: replayPolicy } = replayed[index] ?? { retry: null, policy: null };
    const fields = retry === null ? ["decision"] : [
      retry.attempt === expected.retry.attempt ? null : "attempt",
      retry.decision === expected.retry.decision ? null : "decision",
      retry.delaySource === expected.retry.delaySource ? null : "delaySource",
      retry.attemptsRemaining === expected.retry.attemptsRemaining ? null : "attemptsRemaining",
      retry.decision !== "retry" || retry.delaySource !== expected.retry.delaySource || delayAllowed(policy, expected, retry) ? null : "delayMs",
      replayPolicy?.mode === expected.policy.mode ? null : "policyMode",
      replayPolicy?.retryable === expected.policy.retryable ? null : "retryable"
    ].filter(field => field !== null);
    if (fields.length > 0) {
      const project = (value: unknown) => sha256Hex(canonicalize(value ?? null));
      return { index, attempt: expected.retry.attempt, fields,
        expected: project([expected.retry.decision, expected.retry.delaySource, expected.retry.attemptsRemaining, expected.policy]),
        actual: project([retry?.decision, retry?.delaySource, retry?.attemptsRemaining, replayPolicy]) };
    }
  }
  return null;
}
