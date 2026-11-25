/**
 * HP-37 part B: the evolve rows of a deployment workspace (evaluator key pins, safety suite approvals, proposals and
 * refusals) and their anti-rollback mark.
 *
 * Writing: each row is one signed audit row in its own session `evolve-row-<uuid>` (binary `amc-evolve`, binary digest
 * = the row's canonical digest), opened, written and sealed in one immediate ledger transaction.
 *
 * Reading (strict admission): a row counts only when the verified ledger holds it in a sealed session of exactly that
 * shape, alone, and it parses against the schema of its audit type. Anything else that claims an evolve audit type is
 * ignored and reported.
 *
 * Anti-rollback: after every write the count and digest of the admitted rows are recorded in AMC home's high-water state
 * (the store the update-policy publisher uses, `src/keys/highWater.ts`), so on this machine a restored older ledger, which
 * would re-enable a removed key or forget spent test digests, reads as rolled back. A machine with no mark for a
 * workspace that has rows cannot check that ("unanchored").
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { budgetMeta, readBudgetEvents } from "../budgets/nativeBudgetUsage.js";
import { highWaterKey, readHighWater, recordHighWater, workspaceScope } from "../keys/highWater.js";
import { openLedger } from "../ledger/ledger.js";
import { withControlFileLock } from "../lifecycle/controlFileLock.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

export const TRUST_AUDIT = "EVOLVE_TRUST_CHANGED";
export const PROPOSED_AUDIT = "EVOLVE_PROPOSED";
const REFUSED_AUDIT = "EVOLVE_PROPOSE_REFUSED";
const BINARY = "amc-evolve";
const SESSION = /^evolve-row-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const base = { trustTier: z.literal("OBSERVED"), at: z.number().int().nonnegative() };
const numbers = z.strictObject({ families: z.number(), discordant: z.number(), wins: z.number(), losses: z.number(), ties: z.number(), pValue: z.number().nullable(), alpha: z.number(),
  baselinePassRate: z.number().nullable(), candidatePassRate: z.number().nullable(), passRateDelta: z.number().nullable(), requiredLosses: z.number() });
const preset = z.strictObject({ id: z.string().min(1), digest: sha });
const SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  [TRUST_AUDIT]: z.strictObject({ ...base, auditType: z.literal(TRUST_AUDIT), change: z.enum(["add", "remove"]), kind: z.enum(["evaluator-key", "safety-suite"]), id: z.string().min(1),
    value: z.string().nullable(), actor: z.string().min(1) }),
  [PROPOSED_AUDIT]: z.strictObject({ ...base, auditType: z.literal(PROPOSED_AUDIT), loopId: z.string().min(1), agentId: z.string().min(1), receiptDigest: sha, evaluatorKey: sha,
    note: z.string(), isolation: z.string(), numbers, basePreset: preset, baselinePersonaDigest: sha, derivedPreset: preset, candidatePersonaDigest: sha, safetySuitePin: sha,
    testDigests: z.array(z.string()), testPromptDigests: z.array(z.string()), actor: z.string().min(1) }),
  [REFUSED_AUDIT]: z.strictObject({ ...base, auditType: z.literal(REFUSED_AUDIT), command: z.string(), loopId: z.string().nullable(), actor: z.string().nullable(), reason: z.string() })
};

export interface EvolveRow { readonly auditType: string; readonly meta: Record<string, unknown>; readonly eventHash: string }
export type Anchor = { readonly state: "anchored" | "unanchored" } | { readonly state: "rolled-back"; readonly reason: string };

const markKey = (workspace: string): string => highWaterKey("native-update-policy", `evolve-rows@${workspaceScope(workspace)}`);

/** The admitted evolve rows, oldest first, and a plain line for every row that claims an evolve type and is ignored. */
export function evolveRows(workspace: string): { rows: EvolveRow[]; ignored: string[] } {
  const ledger = openLedger(workspace);
  try {
    const sessions = new Map(ledger.getAllSessions().map((one) => [one.session_id, one]));
    const all = readBudgetEvents(workspace, ledger, { trust: workspaceSelfTrust(workspace) });
    const perSession = new Map<string, number>();
    for (const row of all) perSession.set(row.session_id, (perSession.get(row.session_id) ?? 0) + 1);
    const rows: EvolveRow[] = [], ignored: string[] = [];
    for (const row of all) {
      if (row.event_type !== "audit") continue;
      const meta = budgetMeta(row), schema = SCHEMAS[String(meta.auditType)];
      if (schema === undefined) continue;
      const session = sessions.get(row.session_id);
      const why = session === undefined || !SESSION.test(row.session_id) || session.binary_path !== BINARY ? "not written by an evolve command"
        : !session.session_seal_sig || !session.session_final_event_hash ? "its session is not sealed"
          : perSession.get(row.session_id) !== 1 || session.binary_sha256 !== sha256Hex(canonicalize(meta)) ? "its session holds other rows"
            : schema.safeParse(meta).success ? null : "it does not match its schema";
      if (why === null) rows.push({ auditType: String(meta.auditType), meta, eventHash: row.event_hash });
      else ignored.push(`row ${row.id} (${String(meta.auditType)}) ignored: ${why}`);
    }
    return { rows, ignored };
  } finally { ledger.close(); }
}

const headOf = (rows: readonly EvolveRow[]): string => sha256Hex(canonicalize(rows.map((row) => row.eventHash)));

/**
 * Whether this machine can tell that the admitted rows are not an older copy: the rows this machine marked must still be
 * the first rows, unchanged (a prefix check, so rows appended to a restored copy cannot hide it).
 */
export function anchorOf(workspace: string, rows: readonly EvolveRow[]): Anchor {
  let mark: ReturnType<typeof readHighWater>;
  try { mark = readHighWater(markKey(workspace)); }
  catch (error) { return { state: "rolled-back", reason: `the evolve mark in AMC home cannot be read (${error instanceof Error ? error.message : String(error)})` }; }
  if (mark === null) return { state: rows.length === 0 ? "anchored" : "unanchored" };
  if (rows.length >= mark.sequence && headOf(rows.slice(0, mark.sequence)) === mark.sha256) return { state: "anchored" };
  return { state: "rolled-back", reason: `this machine recorded ${mark.sequence} evolve rows for this workspace, and the ledger no longer starts with them (it holds ${rows.length}); an older copy of the ledger was restored or it was rewritten` };
}

const REFUSAL_ONLY = new Set([REFUSED_AUDIT]);

/**
 * Appends one row (sealed, alone in its session), then raises this machine's mark to the admitted rows. On rows that
 * read as rolled back only a refusal is written, and the mark is left alone; on unanchored rows a change needs
 * `acceptUnanchored` (the person accepted that this machine cannot check them), and a refusal leaves the mark alone.
 */
export function appendEvolveRow(workspace: string, meta: Record<string, unknown>, options: { acceptUnanchored?: boolean } = {}): void {
  const row = { trustTier: "OBSERVED", ...meta, at: Date.now() };
  const refusal = REFUSAL_ONLY.has(String(meta.auditType));
  withControlFileLock({ root: join(workspace, ".amc"), name: "evolve-rows", operation: () => {
    const before = anchorOf(workspace, evolveRows(workspace).rows);
    if (!refusal && before.state === "rolled-back") throw new Error(`the evolve records here cannot be trusted: ${before.reason}`);
    if (!refusal && before.state === "unanchored" && options.acceptUnanchored !== true) throw new Error(UNANCHORED);
    const sessionId = `evolve-row-${randomUUID()}`;
    const ledger = openLedger(workspace);
    try {
      ledger.db.transaction(() => {
        ledger.startSession({ sessionId, runtime: "amc", binaryPath: BINARY, binarySha256: sha256Hex(canonicalize(row)) });
        ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload: JSON.stringify(row), payloadExt: "json", inline: true, meta: row });
        ledger.sealSession(sessionId);
      }).immediate();
    } finally { ledger.close(); }
    if (refusal && before.state !== "anchored") return;
    const { rows } = evolveRows(workspace);
    if (!recordHighWater(markKey(workspace), rows.length, headOf(rows))) throw new Error("AMC could not write the evolve mark in AMC home; make AMC home writable and try again");
  } });
}

export const UNANCHORED = "this machine has no record of this workspace's evolve pins and proposals, so it cannot tell whether an older copy of the ledger was restored (rollback not checkable here). Check amc evolve trust list, then run the command again with --accept-unanchored-trust to accept them as they are";

/** Records a refusal as a signed row; when that write fails too, throws an error that names both. */
export function recordRefusal(workspace: string, input: { command: string; loopId: string | null; actor: string | null; error: unknown }): void {
  const reason = input.error instanceof Error ? input.error.message : String(input.error);
  try { appendEvolveRow(workspace, { auditType: REFUSED_AUDIT, command: input.command, loopId: input.loopId, actor: input.actor, reason }); }
  catch (recordError) { throw new Error(`${reason} (the refusal could not be recorded: ${recordError instanceof Error ? recordError.message : String(recordError)})`, { cause: input.error }); }
}
