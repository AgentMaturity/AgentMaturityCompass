/**
 * The delegated ledger writer's use floor (operationalLedgerWriter.ts) at a cost independent of store size.
 *
 * `usageFloor` must say how many uses a delegation already has, from fully verified global prefixes, so a use number
 * never repeats and never goes backwards within its signed quota. A whole read re-verified every row on every write
 * (about 0.1 ms per existing row per write). This keeps the same guarantee from a carried, verified state:
 *
 * - the state is the operational carry (each stream's position and last hash, and every delegation use number seen)
 *   that a session start's verified pass recorded (src/session/sessionStartSummary.ts, filed under the start's mark
 *   key in this machine's high-water store, digest-named, never written by this module), or that this process reached;
 * - before each use, inside the caller's write transaction, the row at the carried position must still be the carried
 *   row; then only the rows after it (rows another writer appended included) are verified, exactly as a whole read
 *   would (operationalLedgerWindow.ts), and the carry advances with them;
 * - anything that does not parse, match or apply takes the whole read. A carried row that no longer matches is an
 *   integrity refusal.
 */
import type { Ledger } from "../ledger/ledger.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { markKeys, trustDigest } from "../session/sessionStartKeys.js";
import { loadStartSummary } from "../session/sessionStartSummary.js";
import { readHighWater } from "./highWater.js";
import { EMPTY_OPERATIONAL_CARRY, foldOperationalCarry, type OperationalCarry } from "./operationalDelegation.js";
import { readOperationalDelegationState } from "./operationalDelegationState.js";
import { readOperationalLedgerContext } from "./operationalLedgerReader.js";
import { operationalRowProblemsFrom } from "./operationalLedgerWindow.js";

interface Carried { readonly carry: OperationalCarry; readonly grants: readonly string[]; readonly trust: string; readonly genesis: string }

/** Per workspace, what this process last verified. */
const inProcess = new Map<string, Carried>();

/** What the last floor did, for tests: "carried" or "whole", and how many rows it verified. */
let lastFloor: { readonly source: "carried" | "whole"; readonly rows: number } = { source: "whole", rows: 0 };
export const lastUsageFloor = () => lastFloor;

const highest = (carry: OperationalCarry, sha256: string) => carry.used[sha256]?.at(-1) ?? 0;

function unverified(errors: readonly string[]): never {
  throw new Error(`delegation quota floor is unverified: ${errors.slice(0, 3).join("; ")}`);
}

/** What this process verified, if it applies to this store and trust. */
function heldInProcess(workspace: string, trust: string, genesis: string): Carried | null {
  const held = inProcess.get(workspace);
  return held !== undefined && held.trust === trust && held.genesis === genesis ? held : null;
}

/** The newest start summary filed under the current mark key: committed, fully verified, machine-local. */
function fromStartSummary(workspace: string, trust: string, genesis: string): Carried | null {
  try {
    const entry = readHighWater(markKeys(workspace, workspaceSelfTrust(workspace), genesis).summary);
    const summary = entry === null ? null : loadStartSummary(entry.sha256);
    if (summary?.operational == null) return null;
    return { carry: summary.operational.carry, grants: summary.operational.grants, trust, genesis };
  } catch { return null; }
}

/** The row at each carried position must still be the carried row; otherwise the store changed before that point. */
function carriedRowsHold(ledger: Ledger, carry: OperationalCarry): boolean {
  const at = (table: "evidence_events" | "outcome_events", position: { count: number; head: string }) => position.count === 0
    || (hasTable(ledger.db, table) && ledger.db.prepare(`SELECT event_hash FROM ${table} WHERE rowid = ?`).pluck().get(position.count) === position.head);
  return at("evidence_events", carry.streams["sqlite-evidence"]) && at("outcome_events", carry.streams["sqlite-outcome"]);
}

function wholeRead(workspace: string, ledger: Ledger, sha256: string, trust: string, genesis: string): number {
  const context = readOperationalLedgerContext(workspace, { ledger });
  const floor = context.usageFloor(sha256);
  const chain = readOperationalDelegationState(workspace)?.chain ?? [];
  inProcess.set(workspace, { carry: foldOperationalCarry(chain, EMPTY_OPERATIONAL_CARRY, context.rows), grants: chain.map(grant => grant.sha256), trust, genesis });
  lastFloor = { source: "whole", rows: context.rows["sqlite-evidence"].length + context.rows["sqlite-outcome"].length };
  return floor;
}

/**
 * The highest use of delegation `sha256` in the verified global prefixes, as `readOperationalLedgerContext(...).usageFloor`
 * returns it, and refusing where it refuses. Call it inside the write transaction that appends the row.
 */
export function delegatedUsageFloor(workspace: string, ledger: Ledger, sha256: string): number {
  const trustContext = workspaceSelfTrust(workspace), trust = trustDigest(trustContext);
  const genesis = (ledger.db.prepare("SELECT event_hash FROM evidence_events ORDER BY rowid LIMIT 1").pluck().get() as string | undefined) ?? "GENESIS";
  // What this process carried can name a row a rolled-back transaction wrote; then the start summary is the seed.
  let carried = heldInProcess(workspace, trust, genesis);
  if (carried !== null && !carriedRowsHold(ledger, carried.carry)) { inProcess.delete(workspace); carried = null; }
  if (carried === null) {
    carried = fromStartSummary(workspace, trust, genesis);
    if (carried === null) return wholeRead(workspace, ledger, sha256, trust, genesis);
    // A committed, verified position that no longer holds its row: the store changed before it.
    if (!carriedRowsHold(ledger, carried.carry)) unverified(["the evidence at this machine's verified position changed; run amc verify"]);
  }
  const window = operationalRowProblemsFrom(workspace, ledger, { carry: carried.carry, grants: carried.grants }, trustContext);
  if (window === null) return wholeRead(workspace, ledger, sha256, trust, genesis);
  if (window.errors.length) { inProcess.delete(workspace); unverified(window.errors); }
  const rows = window.carry.streams["sqlite-evidence"].count - carried.carry.streams["sqlite-evidence"].count
    + window.carry.streams["sqlite-outcome"].count - carried.carry.streams["sqlite-outcome"].count;
  inProcess.set(workspace, { carry: window.carry, grants: window.grants, trust, genesis });
  lastFloor = { source: "carried", rows };
  return highest(window.carry, sha256);
}

/** For tests: forget what this process verified. */
export function forgetUsageFloorState(): void { inProcess.clear(); }
