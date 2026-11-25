import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { legacySessionSealAdmission, openSessionSealBoundary, sqliteLegacyEmptySealDigest, type SessionSealBoundary } from "./sessionSealBoundary.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";

export interface SessionSealDowngradeStatus {
  readonly sealDowngradeChecked: boolean;
  readonly legacySeals: number;
  readonly legacySealsWithoutPosition?: number;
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

  /**
   * The observation a full pass over the store would leave, from positions read directly: the store's event count, the
   * last position of each session the caller will judge, and the hash at the cutover position. For a start that judges
   * only some sessions (sessionStartMark.ts); every other session keeps the verdict it had when the store was marked.
   */
  seed(count: number, lastPositions: ReadonlyMap<string, number>, hashAtCutover: string | undefined): void {
    this.count = count;
    for (const [sessionId, position] of lastPositions) this.last.set(sessionId, position);
    this.boundaryHash = hashAtCutover;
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
      return (_record, hasEvents) => hasEvents || this.backend === "sqlite";
    } catch {
      // A seal depending on an unauthenticated checkpoint has no verified admission.
      return () => false;
    }
  }

  finish(errors: string[], records: readonly SessionRecord[] = []): SessionSealDowngradeStatus {
    const legacySeals = this.legacy.size;
    const unpositioned = [...this.legacy.values()].filter(hasEvents => !hasEvents).length;
    const legacy = { legacySeals, ...(unpositioned ? { legacySealsWithoutPosition: unpositioned } : {}) };
    try {
      const boundary = this.verifyBoundary(records);
      if (boundary.status === "checked") {
        for (const [sessionId, hasEvents] of this.legacy) {
          if (hasEvents && !this.legacyAdmitted(boundary, sessionId, hasEvents)) {
            errors.push(`Session ${oneLineText(sessionId)} has a legacy seal after the session seal format cutover.`);
          }
        }
        return { sealDowngradeChecked: true, ...legacy };
      }
    } catch {
      errors.push("Session seal format cutover could not be authenticated against this store's recorded history.");
    }
    return { sealDowngradeChecked: false, ...legacy };
  }
}

export function combinedSealDowngradeStatus(...statuses: (SessionSealDowngradeStatus | undefined)[]): SessionSealDowngradeStatus | undefined {
  const active = statuses.filter(status => status !== undefined);
  if (!active.length) return undefined;
  const unpositioned = active.reduce((sum, status) => sum + (status.legacySealsWithoutPosition ?? 0), 0);
  return { sealDowngradeChecked: active.every(status => status.sealDowngradeChecked),
    legacySeals: active.reduce((sum, status) => sum + status.legacySeals, 0),
    ...(unpositioned ? { legacySealsWithoutPosition: unpositioned } : {}) };
}

export function sessionSealVerification(workspace: string, backend: Backend, events: readonly EvidenceEvent[] = []): SessionSealVerification {
  const verification = new SessionSealVerification(workspace, backend);
  for (const event of events) verification.observe(event);
  return verification;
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
