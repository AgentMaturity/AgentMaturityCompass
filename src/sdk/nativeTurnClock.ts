import { AMCNativeProtocolError, AMCNativeUnresponsiveError } from "./nativeAgentErrors.js";

import { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD, type PersonWait } from "../acp/acpRuntimeContracts.js";
import { PERSON_WAIT_STALE_MS } from "../acp/acpPersonWait.js";
export { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD };

/** How often a waiting runtime repeats its notice: a quarter of the client's clock, from 50 ms to 15 s. */
export function personWaitHeartbeatMs(timeoutMs: number): number {
  return Math.max(50, Math.min(15_000, Math.floor(timeoutMs / 4)));
}
/** Notices a client may miss before the wait reads as a runtime that stopped answering. */
const MISSED_NOTICES = 3;

/**
 * The notice's params, read: null when it names no session (nothing to apply it to); `wait: "invalid"` when the session
 * is named but the wait is malformed. Neither is a protocol violation any more (review M1-1): a notice the client cannot
 * trust is simply not a heartbeat, and the work clock runs.
 */
export function admitPersonWait(params: unknown): { readonly sessionId: string; readonly wait: PersonWait | null | "invalid" } | null {
  const value = params as { sessionId?: unknown; wait?: { kind?: unknown; approvalRequestId?: unknown; expiresTs?: unknown } | null } | null;
  if (value === null || typeof value !== "object" || typeof value.sessionId !== "string" || !value.sessionId) return null;
  const wait = value.wait;
  if (wait === null) return { sessionId: value.sessionId, wait: null };
  if (typeof wait !== "object" || wait.kind !== "approval" || typeof wait.approvalRequestId !== "string" || !wait.approvalRequestId
    || wait.approvalRequestId.length > 256 || !Number.isSafeInteger(wait.expiresTs)) return { sessionId: value.sessionId, wait: "invalid" };
  return { sessionId: value.sessionId, wait: { kind: "approval", approvalRequestId: wait.approvalRequestId, expiresTs: wait.expiresTs as number } };
}

/**
 * One turn's clock. It counts the runtime's work against `timeoutMs` and stops while the runtime waits on a person, so
 * an approval that takes an hour is bounded by its own expiry (the signed policy's TTL), not by the client's clock.
 * The pause is admitted only while it is justified (review M1-1): a notice that is malformed, past its approval's
 * expiry by more than PERSON_WAIT_STALE_MS, rejected by the caller's own check, or names a different approval with no
 * `wait: null` in between resumes the work clock at once; the expiry itself resumes it too. While stopped, the runtime's
 * repeated notice is the liveness signal: MISSED_NOTICES missed in a row stop the runtime as unresponsive. All waits of
 * one turn together are capped at `capMs` (review M1-3); past it the turn ends with that reason. Exactly one timer is
 * armed at a time, and `arm` hands it to the request that owns it.
 */
export class NativeTurnClock {
  private cancelWork?: () => void;
  private cancelling = false;
  private budgetMs = 0;
  private remaining = 0;
  private runningSince = 0;
  private waitingSince: number | null = null;
  private waitedMs = 0;
  /** The approval the current wait names, kept until a `wait: null`. */
  private waitId: string | null = null;
  private arm: (handle: ReturnType<typeof setTimeout>) => void = () => {};
  private expire: (error: Error) => void = () => {};

  constructor(private readonly heartbeatMs: number, private readonly capMs: number, private readonly wallNow: () => number = Date.now) {}

  /** Starts the work budget; `arm` receives each timer, `expire` the error that ends the turn. */
  start(budgetMs: number, arm: (handle: ReturnType<typeof setTimeout>) => void, expire: (error: Error) => void, cancelWork?: () => void): void {
    this.cancelWork = cancelWork;
    this.budgetMs = budgetMs; this.remaining = budgetMs; this.arm = arm; this.expire = expire; this.run();
  }

  private run(): void {
    this.runningSince = performance.now();
    this.arm(setTimeout(() => {
      const error = new AMCNativeUnresponsiveError("work", this.budgetMs);
      if (!this.cancelWork) return this.expire(error);
      // A chat first gets the same cancellation as Stop. Bound cleanup if the program ignores it.
      this.cancelling = true;
      this.arm(setTimeout(() => this.expire(error), 5_000));
      try { this.cancelWork(); } catch { this.expire(error); }
    }, Math.max(0, this.remaining)));
  }

  /** One notice for this turn; `trusted` is false when the caller's own check (Studio's approval store) refuses it. */
  notice(wait: PersonWait | null | "invalid", trusted = true): void {
    if (this.cancelling) return;
    if (wait === null) { this.waitId = null; this.resumed(); return; }
    if (wait === "invalid" || !trusted || this.capMs <= 0 || (this.waitId !== null && this.waitId !== wait.approvalRequestId)
      || this.wallNow() > wait.expiresTs + PERSON_WAIT_STALE_MS) { this.resumed(); return; }
    this.waitId = wait.approvalRequestId;
    this.waiting(wait.expiresTs);
  }

  /** A justified wait: the first stops the work budget; each one re-arms the one timer for whichever comes first. */
  private waiting(expiresTs: number): void {
    if (this.waitingSince === null) {
      this.remaining -= performance.now() - this.runningSince;
      this.waitingSince = performance.now();
    }
    const left = this.capMs - this.waited();
    if (left <= 0) { this.expire(new AMCNativeUnresponsiveError("person-wait-limit", this.capMs)); return; }
    const gap = this.heartbeatMs * MISSED_NOTICES, expiry = expiresTs + PERSON_WAIT_STALE_MS - this.wallNow();
    const next = Math.min(gap, expiry, left);
    this.arm(setTimeout(() => {
      if (next === left) this.expire(new AMCNativeUnresponsiveError("person-wait-limit", this.capMs));
      else if (next === expiry) this.resumed(); // the approval's own lifetime is over: the wait no longer justifies a pause
      else this.expire(new AMCNativeUnresponsiveError("person-wait", gap));
    }, Math.max(0, next)));
  }

  /** The wait ended (or is no longer justified): the work budget resumes with what was left of it. */
  private resumed(): void {
    if (this.waitingSince === null) return;
    this.waitedMs += performance.now() - this.waitingSince;
    this.waitingSince = null;
    this.run();
  }

  /** Time spent waiting on people so far, which a turn's total deadline does not count. */
  waited(): number {
    return this.waitedMs + (this.waitingSince === null ? 0 : performance.now() - this.waitingSince);
  }
}
