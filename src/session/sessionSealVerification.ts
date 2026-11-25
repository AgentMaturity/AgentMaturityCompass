import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { legacySessionSealAdmission, openSessionSealBoundary, sqliteLegacyEmptySealDigest } from "./sessionSealBoundary.js";
import { decodeSessionSeal } from "../trust/sessionSealFormat.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";

export const SEAL_DOWNGRADE_UNCHECKED = "Session seal downgrade check is unchecked on this machine.";

export interface SessionSealDowngradeStatus {
  readonly sealDowngradeChecked: boolean;
  readonly sealDowngradeRequired: boolean;
}

type Backend = "sqlite" | "jsonl";

/** Only use this with the corresponding physical store's authenticated, globally ordered snapshot. */
export class SessionSealVerification {
  private readonly boundary;
  private readonly first = new Map<string, number>();
  private count = 0;
  private boundaryHash: string | undefined;
  private legacy = false;
  private bound = false;
  private observed = false;

  constructor(workspace: string, private readonly backend: Backend) {
    this.boundary = openSessionSealBoundary(workspace, backend);
  }

  get cutoverEventCount(): number | null { return this.boundary.cutoverEventCount; }
  get hasObservation(): boolean { return this.observed || this.count !== 0 || this.cutoverEventCount !== null; }

  observeBoundSealFormat(): void { this.bound = true; }

  observe(event: Pick<EvidenceEvent, "session_id" | "event_hash">): void {
    this.count++;
    if (!this.first.has(event.session_id)) this.first.set(event.session_id, this.count);
    if (this.count === this.boundary.cutoverEventCount) this.boundaryHash = event.event_hash;
  }

  /** Call only after verifying the record's signature and matching its observed tail. */
  admit(record: Pick<SessionRecord, "session_id" | "session_seal_sig">, hasEvents: boolean, errors: string[]): void {
    const version = decodeSessionSeal(record.session_seal_sig ?? "")?.version;
    this.observed = true;
    if (version === 2) this.bound = true;
    if (version !== 1) return;
    this.legacy = true;
    if (!hasEvents) return;
    const first = this.first.get(record.session_id);
    const count = this.cutoverEventCount;
    const boundary = count === null ? { status: "unchecked" as const } : { status: "checked" as const, cutoverEventCount: count };
    if (first === undefined || legacySessionSealAdmission(boundary, first) === "refused") {
      errors.push(`Session ${oneLineText(record.session_id)} has a legacy seal after the session seal format cutover.`);
    }
  }

  finish(errors: string[], records: readonly SessionRecord[] = []): SessionSealDowngradeStatus {
    let checked = false;
    try {
      checked = this.boundary.verify({
        eventCount: this.count,
        eventHashAt: position => position === this.cutoverEventCount ? this.boundaryHash : undefined,
        ...(this.backend === "sqlite" ? { legacyEmptySealDigest: sqliteLegacyEmptySealDigest(records) } : {})
      }).status === "checked";
    } catch {
      errors.push("Session seal format cutover could not be authenticated against this store's recorded history.");
    }
    return { sealDowngradeChecked: checked, sealDowngradeRequired: this.legacy && this.bound };
  }
}

export function combinedSealDowngradeStatus(...statuses: (SessionSealDowngradeStatus | undefined)[]): SessionSealDowngradeStatus | undefined {
  const active = statuses.filter(status => status !== undefined);
  if (!active.length) return undefined;
  const checked = active.every(status => status.sealDowngradeChecked);
  return { sealDowngradeChecked: checked,
    sealDowngradeRequired: checked ? active.some(status => status.sealDowngradeRequired) : active.some(sealDowngradeUnchecked) };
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
