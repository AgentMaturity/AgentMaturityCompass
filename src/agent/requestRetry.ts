/**
 * Turn-boundary retry — which in AMC means a REQUEST boundary INSIDE one step.
 *
 * WHY IT LIVES HERE AND NOT IN THE TRANSPORT. `src/llm/retryPolicy.ts` decides
 * whether a failure class is worth repeating and says, in its own header, that
 * it will never execute a retry: a retry executor inside the transport could not
 * write the evidence a retry owes, because the transport has no turn, no step
 * and no session position to write it at. The loop has all three. So the policy
 * is read here, from the route the failed call PINNED, and the loop is what
 * sleeps, re-dispatches, and records.
 *
 * WHY THE STEP NUMBER DOES NOT ADVANCE. A step is "one model request plus the
 * tool calls it asked for" — that is the unit the crash-loss bound is stated in
 * (ADR-0009) and the unit `step/end` closes. A retried request is the SAME
 * question asked again, not a new step: advancing the counter would make a
 * transient 429 indistinguishable in the log from the model having taken another
 * turn of thought, and would inflate `maxStepsPerTurn` against a bound the
 * operator set for model steps.
 *
 * WHAT THE LOG THEREFORE HOLDS FOR A RETRIED STEP.
 *
 *   step/start(turn, step)
 *     request/header  … request/failure     ← attempt 1, settled by the seam
 *     loop/retry {attempt: 1, decision: "retry", delayMs, delaySource}
 *     request/header  … request/response    ← attempt 2, SAME step number
 *   step/end(turn, step)
 *
 * Two headers in one step is a shape a reader would otherwise have to guess at.
 * The `loop/retry` row between them is what makes it self-explaining, and it is
 * signed and hash-chained like everything else the loop writes.
 *
 * WHAT IS NOT RETRIED, AND WHY EACH ONE IS DELIBERATE.
 *
 *   - A CANCELLED dispatch. The signal aborting is not a provider failure; the
 *     turn is on its way to `cancelled` and re-asking the model would be the
 *     loop overriding the person who pressed stop.
 *   - A PROTOCOL violation (`AMC_LLM_STREAM_*`). That is AMC's own bug, it is in
 *     no policy's retryable set by construction, and repeating it repeats the
 *     bug.
 *   - Anything that is not an {@link LlmError}. An unclassified throw has no
 *     provider facts for a policy to read, and guessing one is how a terminal
 *     failure retries forever.
 *   - A protected-data refusal ({@link DataFlowRefused}, P2-02). Admission
 *     refuses at prepare, before a header exists; the refusal is recorded as a
 *     `DATA_FLOW_REFUSED` audit row and thrown, because the same request would
 *     be refused again.
 *
 * WHY AN UNWRITABLE `loop/retry` IS FATAL TO THE STEP. If the row cannot be
 * committed, the log cannot explain the second header that is about to appear —
 * so the second request is not sent. The throw propagates, the step closes in
 * its `finally`, and the turn ends `error` with exactly one request in it.
 * Evidence first: AMC does not take an action it cannot record.
 */
import { recordProviderOutage } from "../actions/actionRecovery.js";
import { DataFlowRefused } from "../dataflow/purposePolicy.js";
import type { SettledStream } from "../llm/adapter/streamRecorder.js";
import { isLlmError, LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import type { LlmFailure } from "../llm/llmFailure.js";
import { nobodyListens } from "../llm/programAway.js";
import { DEFAULT_MAX_RETRIES, isRetryableFailure } from "../llm/retryPolicy.js";
import type { ResolvedRetryPolicy } from "../llm/retryPolicy.js";
import type { ToolSchema } from "../llm/request/requestSpec.js";
import type { SessionService } from "../session/sessionService.js";
import type { LoopNotification, LoopRetryRuntime } from "./loopTypes.js";
import type { LoopLlm, LoopRoute } from "./stepRunner.js";
import type { GiveUp } from "./routeFailover.js";
import { minuteWait, MOST_MINUTE_WAITS, refusedForTheMinute } from "../budgets/minuteWait.js";

/**
 * The default wait and jitter.
 *
 * `unref()` is not used: a pending retry is work the process owes, and letting
 * Node exit through it would end a turn with no `turn/end` — the exact shape
 * this loop exists to never produce.
 */
export const DEFAULT_RETRY_RUNTIME: LoopRetryRuntime = Object.freeze({
  sleep(ms: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      function onAbort(): void {
        clearTimeout(timer);
        resolve();
      }
      signal.addEventListener("abort", onAbort, { once: true });
    });
  },
  random(): number {
    return Math.random();
  }
});

/** What the loop decided to do after one failed dispatch. */
export interface RetryVerdict {
  readonly decision: "retry" | "give-up";
  readonly reason: string;
  /** The wait taken before re-dispatching. Null exactly when the decision is `give-up`. */
  readonly delayMs: number | null;
  readonly delaySource: "provider" | "backoff" | null;
  /** Retries still permitted under the policy after this decision; null when unbounded. */
  readonly attemptsRemaining: number | null;
}

/**
 * Decide, from the frozen policy and the failure's own facts, what happens next.
 *
 * Pure: it takes the randomness as an argument and returns a delay rather than
 * taking one. That is what makes the recorded `delayMs` assertable — a test pins
 * `random` and the signed row has to contain the number the schedule computes.
 *
 * ORDER MATTERS. Retryability is checked BEFORE the budget, because "AUTH is not
 * retryable" is the useful sentence and "budget exhausted" would be a misleading
 * one for a failure that was never eligible.
 *
 * @param policy the policy frozen when the failed call pinned its route.
 * @param failure provider facts from the typed error.
 * @param attempt 1-based index of the dispatch that just failed.
 * @param random uniform [0,1) source for the jitter.
 */
export function decideRetry(
  policy: ResolvedRetryPolicy,
  failure: LlmFailure,
  attempt: number,
  random: () => number
): RetryVerdict {
  // `maxRetries` counts retries AFTER the first request, so attempt 1 has the
  // whole budget still in hand.
  const remaining = policy.mode === "always" ? null : policy.maxRetries - (attempt - 1);

  if (!isRetryableFailure(policy, failure)) {
    return {
      decision: "give-up",
      reason: `failure code ${failure.code} is not retryable under this route's ${policy.mode} policy`,
      delayMs: null,
      delaySource: null,
      attemptsRemaining: remaining
    };
  }
  if (policy.mode === "normal" && remaining !== null && remaining <= 0) {
    return {
      decision: "give-up",
      reason: `retry budget of ${policy.maxRetries} is exhausted after ${attempt} attempts`,
      delayMs: null,
      delaySource: null,
      attemptsRemaining: 0
    };
  }

  const wait = retryDelay(policy, failure, attempt, random);
  const header = failure.providerDelayHeader === undefined ? "" : ` (${failure.providerDelayHeader})`;
  return {
    decision: "retry",
    reason:
      wait.source === "provider"
        ? wait.clampedFromMs === undefined
          ? `retryable ${failure.code}; the provider asked for ${wait.ms}ms${header}`
          : `retryable ${failure.code}; the provider asked for ${wait.clampedFromMs}ms${header}, clamped to the route's ${wait.ms}ms provider ceiling`
        : `retryable ${failure.code}; local backoff of ${wait.ms}ms`,
    delayMs: wait.ms,
    delaySource: wait.source,
    attemptsRemaining: remaining === null ? null : remaining - 1
  };
}

/** How often AMC asks an AI on this computer when nothing listens at its address. A program that a person starts now takes longer than any try. */
const TRIES_WITHOUT_PROGRAM = 3;

/** The end of the tries for a program that does not run. A number of tries that somebody chose counts as it stands. */
function programAway(policy: ResolvedRetryPolicy, address: string, settled: SettledStream, attempt: number): RetryVerdict | null {
  if (attempt < TRIES_WITHOUT_PROGRAM || policy.mode !== "normal" || policy.maxRetries !== DEFAULT_MAX_RETRIES || !nobodyListens(address, settled.connectFailed)) return null;
  return { decision: "give-up", reason: `no program listens at this address of this computer after ${attempt} attempts`, delayMs: null, delaySource: null,
    attemptsRemaining: policy.maxRetries - (attempt - 1) };
}

/**
 * How long to wait before asking again.
 *
 * A provider that named a delay gets that delay VERBATIM (clamped to the
 * policy's PROVIDER ceiling, `maxProviderDelayMs`, which is separate from and
 * never below the local backoff ceiling: a `Retry-After: 30` is honoured where
 * a 10 s backoff cap would have retried early and failed again, while an
 * unbounded remote-controlled sleep stays a remote denial of service). A clamp
 * is reported, so the signed `loop/retry` reason never hides it. No jitter is added to it: `Retry-After: 2` means the
 * provider will not serve this caller for two seconds, and jittering downward
 * would produce a second refusal that the operator then pays for twice.
 *
 * Otherwise: bounded exponential backoff with symmetric jitter, which is the
 * shape `resolveRetryPolicy` already validates its inputs for.
 */
function retryDelay(
  policy: ResolvedRetryPolicy,
  failure: LlmFailure,
  attempt: number,
  random: () => number
): { readonly ms: number; readonly source: "provider" | "backoff"; readonly clampedFromMs?: number } {
  const asked = failure.providerRetryAfterMs;
  if (asked !== undefined) {
    const rounded = Math.round(asked);
    const ms = Math.min(rounded, policy.maxProviderDelayMs);
    return { ms, source: "provider", ...(ms === rounded ? {} : { clampedFromMs: rounded }) };
  }
  // Exponent capped before the multiply: `initialDelayMs * 2 ** 40` overflows to
  // Infinity, and `setTimeout(Infinity)` fires immediately — a backoff that
  // becomes a hot loop at exactly the moment the provider is struggling.
  const doublings = Math.min(attempt - 1, 30);
  const base = Math.min(policy.initialDelayMs * 2 ** doublings, policy.maxDelayMs);
  const jitter = 1 + (random() * 2 - 1) * policy.jitterRatio;
  const ms = Math.round(base * jitter);
  return { ms: Math.max(0, Math.min(ms, policy.maxDelayMs)), source: "backoff" };
}

/**
 * Failure row 7 (P1-03): a final request failure in a session that journaled actions is recorded as an incident. The
 * turn ends with `error` either way, so no journaled action starts after it. A failed incident write is reported and
 * never replaces the provider's error.
 */
function noteFinalFailure(session: SessionService, outcomeEventId: string, reason: string): void {
  try {
    recordProviderOutage({ workspace: session.workspace, sessionId: session.sessionId, outcomeEventId, reason });
  } catch (failure: unknown) {
    process.stderr.write(`[amc] the provider-outage incident could not be recorded: ${failure instanceof Error ? failure.message : String(failure)}\n`);
  }
}

/** A turn that ends on a context-window overflow: the final request failure is recorded as an outage incident then. */
export function noteOverflowOutage(session: SessionService, error: unknown): void {
  if (!isLlmError(error) || error.code !== LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED) return;
  let failure: { readonly id: string } | undefined;
  // Never replaces the provider's error: a failed read is reported, as a failed incident write is.
  try { failure = session.readEvents().filter(row => row.event_type === "request/failure").at(-1); }
  catch (readFailure: unknown) { process.stderr.write(`[amc] the provider-outage incident could not be recorded: ${readFailure instanceof Error ? readFailure.message : String(readFailure)}\n`); }
  if (failure !== undefined) noteFinalFailure(session, failure.id, "the request was too large for the model's context window, and the turn ended on it");
}

/** Everything one step's model request needs, minus the turn machine. */
export interface StepRequestInit {
  readonly session: SessionService;
  readonly llm: LoopLlm;
  readonly route: LoopRoute;
  /** The `system/prompt` row this run's requests cite. */
  readonly systemPromptEventId: string;
  /**
   * The schemas to offer, read ONCE for the whole step.
   *
   * Deliberately not re-read per attempt. A retry is the same question asked
   * again; if the registry changed underneath it, re-encoding would make the two
   * headers in one step commit to different bytes and a reader could no longer
   * tell a retry from a different request that happened to share a step.
   */
  readonly tools: readonly ToolSchema[] | null;
  readonly retry: LoopRetryRuntime;
  readonly notify: (notification: LoopNotification) => void;
  /** HP-09: the run's limits, checked before a move to a fallback route. */
  readonly beforeMove?: () => boolean;
  /** False when the reply is no part of the answer; see `LlmCallSpec.liveText`. */
  readonly liveText?: false;
}

/**
 * Dispatch one step's request, retrying at the request boundary.
 *
 * Returns the settlement of the attempt that succeeded. Throws the typed error
 * of the last attempt when the policy stops retrying — the caller's `finally`
 * closes the step, and the turn machine turns the throw into `error` or, if the
 * signal aborted, into `cancelled`.
 */
export async function dispatchStepRequest(
  init: StepRequestInit,
  turn: number,
  step: number,
  signal: AbortSignal
): Promise<SettledStream> {
  const failover = init.route.failover;
  if (failover === undefined) return dispatchOnRoute(init, init.route, turn, step, signal, () => false);
  // HP-09: the signed fallback list, walked forward only on a failure class the rule allows (./routeFailover.ts).
  return failover.dispatch(init.route, (route, handOver) => dispatchOnRoute(init, route, turn, step, signal, handOver),
    { session: init.session, llm: init.llm, notify: init.notify, turn, step, signal, ...(init.beforeMove === undefined ? {} : { beforeMove: init.beforeMove }),
      noteFinalFailure: (outcomeEventId, reason) => noteFinalFailure(init.session, outcomeEventId, reason) });
}

async function dispatchOnRoute(
  init: StepRequestInit,
  route: LoopRoute,
  turn: number,
  step: number,
  signal: AbortSignal,
  handOver: (giveUp: GiveUp) => boolean
): Promise<SettledStream> {
  // Pinned once per STEP (D11): a retry re-sends on the adapter the step's first attempt pinned, so a route replaced or
  // removed during the backoff cannot change which adapter answers this step.
  let pinned = route.pinned;
  let params = route.params, waits = 0;
  for (let attempt = 1; ; attempt += 1) {
    signal.throwIfAborted();
    let call: ReturnType<LoopLlm["prepare"]>;
    try {
      call = init.llm.prepare({
        providerId: route.providerId,
        model: route.model,
        params,
        systemPromptEventId: init.systemPromptEventId,
        tools: init.tools,
        signal,
        ...(pinned === undefined ? {} : { pinned }),
        ...(init.liveText === undefined ? {} : { liveText: init.liveText })
      });
    } catch (error: unknown) {
      // P2-02: protected-data admission refused before any header or dispatch. A decision, not a provider failure: recorded
      // by its code, reason and registry identifiers (never the refused content) and never retried.
      if (error instanceof DataFlowRefused) init.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: error.evidence() });
      throw error;
    }
    pinned ??= call.route;

    try {
      // The chunks are folded and recorded inside the seam; the loop pulls them
      // only to drive the stream and to notice a cancellation between frames.
      for await (const _chunk of call.stream()) {
        signal.throwIfAborted();
      }
    } catch (error: unknown) {
      // Cancellation is not a provider failure and must not consume a retry.
      if (signal.aborted) throw error;
      if (!isLlmError(error)) throw error;
      const settled = call.settled;
      if (settled === null) {
        // Unreachable: the seam settles on every exit from a dispatch. Stated
        // rather than assumed, because retrying without a settlement row would
        // leave a header in the log that nothing ever answered.
        throw error;
      }
      // AMC's own number for one minute: nothing was sent, so the wait counts as no attempt of the company.
      const minute = waits < MOST_MINUTE_WAITS && refusedForTheMinute(error.failure) ? minuteWait(init.session) : null;
      if (minute !== null) {
        waits += 1;
        const delayMs = minute + Math.round(init.retry.random() * 1000); // chats that wait do not all begin in the same moment
        init.session.recordLoopEvent({ kind: "retry", attempt, headerEventId: call.headerEventId, outcomeEventId: settled.outcomeEventId, decision: "retry",
          reason: `the signed number for one minute is used up; the next request fits in ${delayMs}ms`, delayMs, delaySource: "backoff", attemptsRemaining: MOST_MINUTE_WAITS - waits });
        init.notify({ kind: "retry", turn, step, attempt, decision: "retry", delayMs, minute: true });
        await init.retry.sleep(delayMs, signal);
        signal.throwIfAborted();
        continue;
      }
      const policy = call.route.retryPolicy;
      // A silent Studio chat gets one more attempt. Keep every other failure on its own pinned policy.
      const retry = call.route.studioChat && error.failure.code === "TIMEOUT" && policy.mode === "normal"
        ? { ...policy, maxRetries: 1 } : policy;
      const verdict = programAway(policy, call.route.baseUrl, settled, attempt - waits) ?? decideRetry(retry, error.failure, attempt - waits, init.retry.random);
      // Recorded BEFORE the wait: if the process dies during a backoff, the log
      // still says a retry was decided rather than showing an unexplained gap.
      init.session.recordLoopEvent({
        kind: "retry",
        attempt,
        headerEventId: call.headerEventId,
        outcomeEventId: settled.outcomeEventId,
        decision: verdict.decision,
        reason: verdict.reason,
        delayMs: verdict.delayMs,
        delaySource: verdict.delaySource,
        attemptsRemaining: verdict.attemptsRemaining
      });
      init.notify({ kind: "retry", turn, step, attempt: attempt - waits, decision: verdict.decision, delayMs: verdict.delayMs, asked: { provider: route.providerId, code: error.failure.code } });
      if (verdict.decision === "give-up") {
        // A context-window overflow may still be compacted and asked once more (HP-05); the driver records the outage
        // only when the turn ends on it (noteOverflowOutage).
        // A failure the next signed fallback route takes over is not the run's final one (HP-09).
        if (error.code !== LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED && !handOver({ outcomeEventId: settled.outcomeEventId, headerEventId: call.headerEventId })) {
          noteFinalFailure(init.session, settled.outcomeEventId, verdict.reason);
        }
        throw error;
      }
      await init.retry.sleep(verdict.delayMs ?? 0, signal);
      // A cancel that landed during the wait ends the turn here rather than
      // spending another request on an agent somebody already stopped.
      signal.throwIfAborted();
      continue;
    }

    const settled = call.settled;
    if (settled === null) {
      throw new Error(`agent loop: step ${turn}.${step} finished with no settled request`);
    }
    if (settled.webContinuation && attempt - waits < 3) {
      params = { ...route.params, webContinuation: settled.webContinuation };
      continue;
    }
    return settled;
  }
}
