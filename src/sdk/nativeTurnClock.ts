import { AMCNativeProtocolError, AMCNativeUnresponsiveError } from "./nativeAgentErrors.js";

import { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD, type PersonWait } from "../acp/acpRuntimeContracts.js";
export { PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD };

/** How often a waiting runtime repeats its notice: a quarter of the client's clock, from 50 ms to 15 s. */
export function personWaitHeartbeatMs(timeoutMs: number): number {
  return Math.max(50, Math.min(15_000, Math.floor(timeoutMs / 4)));
}
/** Notices a client may miss before the wait reads as a runtime that stopped answering. */
const MISSED_NOTICES = 3;

/** The notice's params, checked; anything else is a protocol violation. */
export function admitPersonWait(params: unknown): { readonly sessionId: string; readonly wait: PersonWait | null } {
  const value = params as { sessionId?: unknown; wait?: { kind?: unknown; approvalRequestId?: unknown; expiresTs?: unknown } | null } | null;
  const wait = value?.wait;
  if (value === null || typeof value !== "object" || typeof value.sessionId !== "string" || !value.sessionId
    || (wait !== null && (typeof wait !== "object" || wait.kind !== "approval" || typeof wait.approvalRequestId !== "string"
      || !wait.approvalRequestId || wait.approvalRequestId.length > 256 || !Number.isSafeInteger(wait.expiresTs)))) {
    throw new AMCNativeProtocolError("invalid person-wait notice");
  }
  return { sessionId: value.sessionId, wait: wait === null ? null : { kind: "approval", approvalRequestId: wait.approvalRequestId as string, expiresTs: wait.expiresTs as number } };
}

/**
 * One turn's clock. It counts the runtime's work against `timeoutMs` and stops while the runtime waits on a person, so
 * an approval that takes an hour is bounded by its own expiry (the signed policy's TTL), not by the client's clock.
 * While stopped, the runtime's repeated notice is the liveness signal: MISSED_NOTICES missed in a row stop the runtime
 * as unresponsive. Exactly one timer is armed at a time, and `arm` hands it to the request that owns it.
 */
export class NativeTurnClock {
  private budgetMs = 0;
  private remaining = 0;
  private runningSince = 0;
  private waitingSince: number | null = null;
  private waitedMs = 0;
  private arm: (handle: ReturnType<typeof setTimeout>) => void = () => {};
  private expire: (error: Error) => void = () => {};

  constructor(private readonly heartbeatMs: number) {}

  /** Starts the work budget; `arm` receives each timer, `expire` the error that ends the turn. */
  start(budgetMs: number, arm: (handle: ReturnType<typeof setTimeout>) => void, expire: (error: Error) => void): void {
    this.budgetMs = budgetMs; this.remaining = budgetMs; this.arm = arm; this.expire = expire; this.run();
  }

  private run(): void {
    this.runningSince = performance.now();
    this.arm(setTimeout(() => this.expire(new AMCNativeUnresponsiveError("work", this.budgetMs)), Math.max(0, this.remaining)));
  }

  /** A wait notice: the first stops the work budget; each one re-arms the watchdog for the next. */
  waiting(): void {
    if (this.waitingSince === null) {
      this.remaining -= performance.now() - this.runningSince;
      this.waitingSince = performance.now();
    }
    const gap = this.heartbeatMs * MISSED_NOTICES;
    this.arm(setTimeout(() => this.expire(new AMCNativeUnresponsiveError("person-wait", gap)), gap));
  }

  /** The wait ended: the work budget resumes with what was left of it. */
  resumed(): void {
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
