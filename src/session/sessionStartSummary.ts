/**
 * What a session start's authentication pass accumulated up to its verified mark (sessionStartMark.ts), kept beside
 * this machine's high-water store: each SQLite stream's row count and last hash, and for a provider-bound ledger-row
 * key the operational carry (delegation use sequences seen) and the delegations known then. The file is named by the
 * digest of its bytes, and the high-water store holds that digest at the marked row count, so an altered, missing or
 * unreadable summary takes the full check.
 */
import { dirname } from "node:path";
import { z } from "zod";
import { highWaterPath } from "../keys/highWater.js";
import { operationalCarryOf } from "../keys/operationalLedgerWindow.js";
import type { OperationalCarry } from "../keys/operationalDelegation.js";
import { hasTable } from "../ledger/ledgerSchema.js";
import type { Ledger } from "../ledger/ledger.js";
import { ensureContainedDir, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";

const hex64 = z.string().regex(/^[0-9a-f]{64}$/);
const position = z.strictObject({ count: z.number().int().nonnegative().safe(), head: z.union([hex64, z.literal("GENESIS"), z.literal("GENESIS_OUTCOME")]) });
const summarySchema = z.strictObject({
  v: z.literal(1),
  streams: z.strictObject({ evidence: position, outcome: position }),
  // SHA-256 of each session id: fixed length whatever the store holds.
  sessions: z.strictObject({ recorded: z.array(hex64), sealed: z.array(hex64) }),
  /** The head anchor epoch when this was recorded: a later person-accepted older head explains sessions it dropped. */
  headEpoch: z.number().int().nonnegative().safe(),
  operational: z.strictObject({
    carry: z.strictObject({
      streams: z.strictObject({ "sqlite-evidence": position, "jsonl-evidence": position, "sqlite-outcome": position }),
      used: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.array(z.number().int().positive().safe()))
    }),
    grants: z.array(z.string().regex(/^[0-9a-f]{64}$/))
  }).nullable()
});
export interface StartSummary {
  readonly v: 1;
  readonly streams: z.infer<typeof summarySchema>["streams"];
  /** Digests of every session record, and every sealed one, at the marked point: a later loss is tampering, not an orphan. */
  readonly sessions: { readonly recorded: readonly string[]; readonly sealed: readonly string[] };
  readonly headEpoch: number;
  readonly operational: { readonly carry: OperationalCarry; readonly grants: readonly string[] } | null;
}

const DIR = "session-start";

/** A summary that would not read back under its own schema; the start reports it instead of recording a mark. */
export class StartSummaryInvalid extends Error {
  constructor() { super("This machine's record of the store would not read back, so it was not saved."); this.name = "StartSummaryInvalid"; }
}

/** The summary a full pass over this snapshot reaches. A function of the rows (and the delegation chain they were written under). */
export function startSummaryOf(workspace: string, ledger: Ledger, headEpoch: number): StartSummary {
  const db = ledger.db;
  const last = (table: "evidence_events" | "outcome_events", genesis: string) => {
    if (!hasTable(db, table)) return { count: 0, head: genesis };
    const head = db.prepare(`SELECT event_hash FROM ${table} ORDER BY rowid DESC LIMIT 1`).pluck().get() as string | undefined;
    return { count: db.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number, head: head ?? genesis };
  };
  return { v: 1, streams: { evidence: last("evidence_events", "GENESIS"), outcome: last("outcome_events", "GENESIS_OUTCOME") },
    sessions: sessionsOf(ledger), headEpoch, operational: operationalCarryOf(workspace, ledger) };
}

const idDigest = (id: string) => sha256Hex(Buffer.from(id, "utf8"));

/** The session records and the sealed ones, sorted. */
export function sessionsOf(ledger: Ledger): StartSummary["sessions"] {
  const records = ledger.db.prepare("SELECT session_id, session_seal_sig FROM sessions ORDER BY session_id").all() as Array<{ session_id: string; session_seal_sig: string | null }>;
  return { recorded: records.map(record => idDigest(record.session_id)).sort(),
    sealed: records.filter(record => record.session_seal_sig !== null).map(record => idDigest(record.session_id)).sort() };
}

/**
 * Sessions this machine saw recorded, or sealed, when it last verified the store, that have lost their record or seal
 * since. A lifecycle orphan is isolated at start only when nothing says it was whole before (C16); this does. A lost
 * session is named by its id when its rows remain, else by the start of its id digest.
 */
export function lostSessionFindings(ledger: Ledger, known: StartSummary["sessions"]): string[] {
  const records = ledger.db.prepare("SELECT session_id, session_seal_sig FROM sessions").all() as Array<{ session_id: string; session_seal_sig: string | null }>;
  const now = new Map(records.map(record => [idDigest(record.session_id), record] as const));
  const sealed = new Set(known.sealed);
  const gone = new Set(known.recorded.filter(digest => !now.has(digest)));
  const unsealed = new Set(known.recorded.filter(digest => now.has(digest) && sealed.has(digest) && now.get(digest)!.session_seal_sig === null));
  if (gone.size === 0 && unsealed.size === 0) return [];
  // Names are looked up only when something was lost: a lost record's id survives only on its remaining rows.
  const named = new Map(records.map(record => [idDigest(record.session_id), record.session_id] as const));
  if (gone.size) for (const id of ledger.db.prepare("SELECT DISTINCT session_id FROM evidence_events").pluck().all() as string[]) named.set(idDigest(id), id);
  const name = (digest: string) => named.has(digest) ? `Session ${oneLineText(named.get(digest)!)}` : `The session with id digest ${digest.slice(0, 16)}`;
  return known.recorded.flatMap(digest => gone.has(digest) ? [`${name(digest)} had a record when this machine last verified the store, and its record is gone`]
    : unsealed.has(digest) ? [`${name(digest)} was sealed when this machine last verified the store, and its seal is gone`] : []);
}

/** Writes the summary and returns its digest. Throws when it cannot be written; the caller then records no mark. */
export function saveStartSummary(summary: StartSummary): string {
  // Validated before it is written, so a summary this machine saves always reads back.
  const parsed = summarySchema.safeParse(summary);
  if (!parsed.success) throw new StartSummaryInvalid();
  const bytes = canonicalize(parsed.data), digest = sha256Hex(bytes), root = dirname(highWaterPath());
  ensureContainedDir(root, DIR);
  writeContained(root, `${DIR}/${digest}.json`, bytes, 0o600);
  return digest;
}

/** The summary with this digest, or null when it is missing, altered or does not parse. */
export function loadStartSummary(digest: string): StartSummary | null {
  if (!/^[0-9a-f]{64}$/.test(digest)) return null;
  try {
    const bytes = readContainedOrNull(dirname(highWaterPath()), `${DIR}/${digest}.json`, 16 * 1024 * 1024);
    if (bytes === null || sha256Hex(bytes) !== digest) return null;
    const parsed = summarySchema.safeParse(JSON.parse(bytes.toString("utf8")));
    return parsed.success ? parsed.data as StartSummary : null;
  } catch { return null; }
}
