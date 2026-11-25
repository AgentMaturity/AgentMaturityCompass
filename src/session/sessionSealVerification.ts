import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { legacySessionSealAdmission, openSessionSealBoundary, sqliteLegacyEmptySealDigest, type SessionSealBoundary } from "./sessionSealBoundary.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";

export const SEAL_DOWNGRADE_UNCHECKED = "Session seal downgrade check is unchecked on this machine.";
export const SEAL_CUTOVER_FIRST_USE = "This machine established its session seal checkpoint on first use.";

export interface SessionSealDowngradeStatus {
  readonly sealDowngradeChecked: boolean;
  readonly sealDowngradeRequired: boolean;
  readonly sealCutover?: "first-use";
}

type Backend = "sqlite" | "jsonl";

/** Only use this with the corresponding physical store's authenticated, globally ordered snapshot. */
export class SessionSealVerification {
  private readonly boundary;
  private readonly last = new Map<string, number>();
  private readonly legacy = new Map<string, boolean>();
  private count = 0;
  private boundaryHash: string | undefined;
  private observed = false;

  constructor(workspace: string, private readonly backend: Backend) {
    this.boundary = openSessionSealBoundary(workspace, backend);
  }

  get cutoverEventCount(): number | null { return this.boundary.cutoverEventCount; }
  get hasObservation(): boolean { return this.observed || this.count !== 0 || this.cutoverEventCount !== null; }

  observe(event: Pick<EvidenceEvent, "session_id" | "event_hash">): void {
    this.count++;
    this.last.set(event.session_id, this.count);
    if (this.count === this.boundary.cutoverEventCount) this.boundaryHash = event.event_hash;
  }

  /** Call only after verifying the record's signature and matching its observed tail. */
  admit(record: Pick<SessionRecord, "session_id" | "session_seal_sig">, hasEvents: boolean): void {
    this.observed = true;
    if (decodeSessionSeal(record.session_seal_sig ?? "")?.version === 1) this.legacy.set(record.session_id, hasEvents);
  }

  private verifyBoundary(records: readonly SessionRecord[]): SessionSealBoundary {
    return this.boundary.verify({
      eventCount: this.count,
      eventHashAt: position => position === this.cutoverEventCount ? this.boundaryHash : undefined,
      ...(this.backend === "sqlite" ? { legacyEmptySealDigest: sqliteLegacyEmptySealDigest(records) } : {})
    });
  }

  private legacyAdmitted(boundary: Extract<SessionSealBoundary, { status: "checked" }>, sessionId: string, hasEvents: boolean): boolean {
    if (!hasEvents) return this.backend === "sqlite";
    const last = this.last.get(sessionId);
    return last !== undefined && legacySessionSealAdmission(boundary, last) === "admitted";
  }

  /** A scoped verification can reuse the same authenticated rows and checkpoint for several seals. */
  verifiedLegacyAdmission(records: readonly SessionRecord[]): (record: SessionRecord, hasEvents: boolean) => boolean {
    try {
      const boundary = this.verifyBoundary(records);
      if (boundary.status === "checked") return (record, hasEvents) => this.legacyAdmitted(boundary, record.session_id, hasEvents);
    } catch {
      // A seal depending on an unauthenticated checkpoint has no verified admission.
      return () => false;
    }
    return () => false;
  }

  finish(errors: string[], records: readonly SessionRecord[] = []): SessionSealDowngradeStatus {
    const sealDowngradeRequired = this.legacy.size !== 0;
    try {
      const boundary = this.verifyBoundary(records);
      if (boundary.status === "checked") {
        for (const [sessionId, hasEvents] of this.legacy) {
          if (!this.legacyAdmitted(boundary, sessionId, hasEvents)) {
            errors.push(`Session ${oneLineText(sessionId)} has a legacy seal after the session seal format cutover.`);
          }
        }
        return { sealDowngradeChecked: true, sealDowngradeRequired,
          ...(boundary.sealCutover === "first-use" ? { sealCutover: boundary.sealCutover } : {}) };
      }
    } catch {
      errors.push("Session seal format cutover could not be authenticated against this store's recorded history.");
    }
    return { sealDowngradeChecked: false, sealDowngradeRequired };
  }
}

export function combinedSealDowngradeStatus(...statuses: (SessionSealDowngradeStatus | undefined)[]): SessionSealDowngradeStatus | undefined {
  const active = statuses.filter(status => status !== undefined);
  if (!active.length) return undefined;
  const required = active.filter(status => status.sealDowngradeRequired);
  return { sealDowngradeChecked: (required.length ? required : active).every(status => status.sealDowngradeChecked),
    sealDowngradeRequired: required.length !== 0,
    ...(active.some(status => status.sealCutover === "first-use") ? { sealCutover: "first-use" } : {}) };
}

export function sessionSealVerification(workspace: string, backend: Backend, events: readonly EvidenceEvent[] = []): SessionSealVerification {
  const verification = new SessionSealVerification(workspace, backend);
  for (const event of events) verification.observe(event);
  return verification;
}

export function sealDowngradeUnchecked(status: Partial<SessionSealDowngradeStatus>): boolean {
  return status.sealDowngradeRequired === true && status.sealDowngradeChecked !== true;
}

export function onlyUncheckedSealDowngrade(errors?: readonly string[]): boolean {
  return errors?.length === 1 && errors[0] === SEAL_DOWNGRADE_UNCHECKED;
}

// Agent-run verification already consumes the authoritative ledger verdict. Carry its seal status to
// the CLI without rereading the store or altering the run report's protected integrity checks.
const reportScope = new AsyncLocalStorage<{
  workspace: string; target: string; status?: SessionSealDowngradeStatus;
}>();

export function recordSessionSealStatus(workspace: string, target: string | undefined, status: SessionSealDowngradeStatus): void {
  const scope = reportScope.getStore();
  if (scope && scope.status === undefined && target === scope.target && resolve(workspace) === scope.workspace) scope.status = status;
}

export async function captureSessionSealStatus<T>(workspace: string, target: string, operation: () => Promise<T>) {
  const scope: { workspace: string; target: string; status?: SessionSealDowngradeStatus } = { workspace: resolve(workspace), target };
  const result = await reportScope.run(scope, operation);
  return { result, sealStatus: scope.status };
}
