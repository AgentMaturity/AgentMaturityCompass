/**
 * The operational (provider-delegated ledger-row) checks over the rows after an earlier pass's positions, for a session
 * start's verified mark (src/session/sessionStartMark.ts). The rows before were authenticated by passes that this
 * machine recorded; what those passes accumulated is the carry (operationalDelegation.ts), and the checks continue from
 * it exactly as a whole pass would.
 */
import type { Ledger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { readEventRows } from "../persistence/jsonl/jsonlEventLog.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent, OutcomeEvent } from "../types.js";
import { boundProviderKey } from "./keyset.js";
import { delegationRowOfEvidence, delegationRowOfOutcome, legacyLedgerRowKeys } from "./operationalLedgerReader.js";
import { EMPTY_OPERATIONAL_CARRY, foldOperationalCarry, verifyOperationalRowsFrom, type DelegationRows, type OperationalCarry } from "./operationalDelegation.js";
import { readOperationalDelegationState } from "./operationalDelegationState.js";

/** The carry and delegation chain a full pass over this snapshot reaches; null when ledger-row is not provider-bound. */
export function operationalCarryOf(workspace: string, ledger: Ledger): { carry: OperationalCarry; grants: readonly string[] } | null {
  if (boundProviderKey(workspace, "ledger-row") === null) return null;
  const chain = readOperationalDelegationState(workspace)?.chain ?? [], ignored: string[] = [];
  const rows: DelegationRows = {
    "sqlite-evidence": (ledger.db.prepare("SELECT * FROM evidence_events ORDER BY rowid").all() as EvidenceEvent[]).map(row => delegationRowOfEvidence(row, ignored, workspace)),
    "jsonl-evidence": readEventRows(workspace).map(row => delegationRowOfEvidence(row, ignored, workspace)),
    "sqlite-outcome": hasTable(ledger.db, "outcome_events")
      ? (ledger.db.prepare("SELECT * FROM outcome_events ORDER BY rowid").all() as OutcomeEvent[]).map(row => delegationRowOfOutcome(row, ignored)) : []
  };
  return { carry: foldOperationalCarry(chain, EMPTY_OPERATIONAL_CARRY, rows), grants: chain.map(grant => grant.sha256) };
}

/**
 * The operational findings for the rows after `carry`'s positions, and the carry after them. Null, so the caller takes
 * the full check, when the carried point cannot be continued exactly: a store whose row ids do not run 1..count, JSONL
 * session rows, or a delegation the carry has not seen whose signed start lies before the carried position.
 */
export function operationalRowProblemsFrom(workspace: string, ledger: Ledger, from: { carry: OperationalCarry; grants: readonly string[] },
  trust: TrustContext): { errors: string[]; carry: OperationalCarry; grants: string[] } | null {
  const chain = readOperationalDelegationState(workspace)?.chain ?? [];
  const { carry } = from, db = ledger.db, known = new Set(from.grants);
  for (const grant of chain) {
    if (known.has(grant.sha256)) continue;
    for (const [stream, start] of Object.entries(grant.statement.scope.starts) as Array<[keyof OperationalCarry["streams"], { count: number }]>) {
      if (start.count < carry.streams[stream].count) return null;
    }
  }
  if (readEventRows(workspace).length !== carry.streams["jsonl-evidence"].count || carry.streams["jsonl-evidence"].count !== 0) return null;
  const outcomes = hasTable(db, "outcome_events");
  // Positions are row ids only when the rows after the carried position run on from it without a gap. Only that window
  // is read, so the cost does not grow with the store; the prefix was checked when the carry was recorded.
  const contiguous = (table: "evidence_events" | "outcome_events", from: number) => {
    const shape = db.prepare(`SELECT count(*) AS n, coalesce(max(rowid), ?) AS last FROM ${table} WHERE rowid > ?`).get(from, from) as { n: number; last: number };
    return shape.n === shape.last - from && (from === 0 || db.prepare(`SELECT 1 FROM ${table} WHERE rowid = ?`).get(from) !== undefined);
  };
  if (!contiguous("evidence_events", carry.streams["sqlite-evidence"].count)
    || (outcomes && !contiguous("outcome_events", carry.streams["sqlite-outcome"].count))) return null;
  const errors: string[] = [];
  const rows: DelegationRows = {
    "sqlite-evidence": (db.prepare("SELECT * FROM evidence_events WHERE rowid > ? ORDER BY rowid").all(carry.streams["sqlite-evidence"].count) as EvidenceEvent[])
      .map(row => delegationRowOfEvidence(row, errors, workspace)),
    "jsonl-evidence": [],
    "sqlite-outcome": outcomes ? (db.prepare("SELECT * FROM outcome_events WHERE rowid > ? ORDER BY rowid").all(carry.streams["sqlite-outcome"].count) as OutcomeEvent[])
      .map(row => delegationRowOfOutcome(row, errors)) : []
  };
  const evidenceHash = db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = ?").pluck();
  const outcomeHash = outcomes ? db.prepare("SELECT event_hash FROM outcome_events WHERE rowid = ?").pluck() : null;
  const headAt = (stream: keyof OperationalCarry["streams"], count: number) => stream === "sqlite-evidence" ? evidenceHash.get(count) as string | undefined
    : stream === "sqlite-outcome" ? outcomeHash?.get(count) as string | undefined : undefined;
  const checked = verifyOperationalRowsFrom(chain, rows, legacyLedgerRowKeys(workspace), trust, carry, headAt);
  return { errors: [...errors, ...checked.errors], carry: foldOperationalCarry(chain, carry, rows), grants: chain.map(grant => grant.sha256) };
}
