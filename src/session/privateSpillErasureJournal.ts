import { z } from "zod";
import { getPublicKeyHistory } from "../crypto/keys.js";
import { openLedger } from "../ledger/ledger.js";
import { verifySeal } from "../transparency/sessionRootDescriptor.js";
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { readEventPayload } from "./eventPayload.js";
import { spillLifecycleEventAuthenticityError, type SpillRetrievalOptions } from "./spill/spillEvidence.js";

const INTENDED = "SESSION_SPILL_ERASURE_INTENDED";
const FINISHED = "SESSION_SPILL_ERASURE_FINISHED";
const MAX_ROWS = 4096;
const MAX_RECEIPT_BYTES = 128 * 1024;
const scope = z.literal("local-referenced-spill-objects-only");
const ids = z.array(z.string().min(1).max(128)).min(1).max(200);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const recordSchema = z.discriminatedUnion("auditType", [
  z.strictObject({ auditType: z.literal(INTENDED), scope, requestId: z.uuid(), selectionSha256: digest,
    eventIds: ids, sessionHashes: z.array(digest).min(1).max(200), verifiedPresent: z.literal(true) }),
  z.strictObject({ auditType: z.literal(FINISHED), scope, requestId: z.uuid(), selectionSha256: digest,
    intentionEventId: z.string().min(1).max(128), ok: z.boolean(), recovered: z.boolean(), outcomeSha256: digest,
    outcomes: z.tuple([z.strictObject({ locator: z.null(), eventIds: ids,
      status: z.enum(["removed", "missing", "held", "hold_unknown"]), detail: z.null() })]) })
]);

interface Selection {
  workspace: string;
  requestId: string;
  selectionSha256: string;
  eventIds: readonly string[];
  sessionHashes: readonly string[];
  options?: SpillRetrievalOptions;
}

type Finish = { readonly id: string; readonly status: "removed" | "missing" | "held" | "hold_unknown" };

function journalIds(db: ReturnType<typeof openLedger>["db"], requestId: string): { id: string }[] {
  return db.prepare(`SELECT id FROM evidence_events WHERE session_id GLOB 'ops-session_spill_erasure_*'
    AND event_type = 'audit' AND CASE WHEN json_valid(meta_json) THEN json_extract(meta_json, '$.subjectId') END = ?
    ORDER BY rowid DESC LIMIT ?`).all(requestId, MAX_ROWS + 1) as { id: string }[];
}

function verifiedProof(ledger: ReturnType<typeof openLedger>, row: EvidenceEvent, input: Selection, keys: readonly string[]) {
  const errors: string[] = [];
  const record = ledger.db.prepare("SELECT * FROM sessions WHERE session_id = ?").get(row.session_id) as SessionRecord | undefined;
  verifySeal(keys, record ?? null, [row], row.session_id, errors);
  const meta = JSON.parse(row.meta_json) as { source?: unknown; auditType?: unknown; subjectId?: unknown };
  if (errors.length || meta.source !== "ops" || meta.subjectId !== input.requestId
      || spillLifecycleEventAuthenticityError(input.workspace, row, input.options) !== null) {
    throw new Error("The signed spill erasure journal could not be verified.");
  }
  const read = readEventPayload(input.workspace, row, { maxBytes: MAX_RECEIPT_BYTES });
  if (read.status !== "ok") throw new Error("The signed spill erasure journal could not be read.");
  const proof = recordSchema.safeParse(JSON.parse(read.bytes.toString("utf8")) as unknown);
  if (!proof.success || proof.data.auditType !== meta.auditType || proof.data.requestId !== input.requestId) {
    throw new Error("The signed spill erasure journal could not be verified.");
  }
  return proof.data;
}

/** A finished receipt or an acknowledged intent that observed the exact object present before the interrupted attempt. */
export function findPrivateSpillErasureProof(input: Selection): { intentionId: string; finished?: Finish } | null {
  const ledger = openLedger(input.workspace, { readonly: true });
  try {
    const rows = journalIds(ledger.db, input.requestId);
    if (rows.length > MAX_ROWS) throw new Error("The signed spill erasure journal exceeds its review limit.");
    if (rows.length === 0) return null;
    const keys = getPublicKeyHistory(input.workspace, "monitor");
    const finished = new Map<string, Finish>();
    const readRow = ledger.db.prepare(`SELECT * FROM evidence_events WHERE id = ?
      AND length(CAST(meta_json AS BLOB)) <= ? AND coalesce(length(CAST(payload_inline AS BLOB)), 0) <= ?
      AND coalesce(length(CAST(canonical_payload_inline AS BLOB)), 0) <= ?`);
    for (const { id } of rows) {
      const row = readRow.get(id, MAX_RECEIPT_BYTES, MAX_RECEIPT_BYTES, MAX_RECEIPT_BYTES) as EvidenceEvent | undefined;
      if (row === undefined) throw new Error("A signed spill erasure receipt is missing or too large.");
      const proof = verifiedProof(ledger, row, input, keys);
      if (proof.selectionSha256 !== input.selectionSha256) continue;
      if (proof.auditType === FINISHED) {
        const outcome = proof.outcomes[0];
        if (canonicalize(outcome.eventIds) !== canonicalize(input.eventIds) || proof.ok !== (outcome.status === "removed")
          || sha256Hex(canonicalize(proof.outcomes)) !== proof.outcomeSha256 || finished.has(proof.intentionEventId)) {
          throw new Error("The signed spill erasure outcome does not match its selection.");
        }
        finished.set(proof.intentionEventId, { id: row.id, status: outcome.status });
        continue;
      }
      if (canonicalize(proof.eventIds) !== canonicalize(input.eventIds) || canonicalize(proof.sessionHashes) !== canonicalize(input.sessionHashes)) {
        throw new Error("The signed spill erasure intention does not match its selection.");
      }
      const outcome = finished.get(row.id);
      return { intentionId: row.id, ...(outcome === undefined ? {} : { finished: outcome }) };
    }
    if (finished.size) throw new Error("The signed spill erasure outcome has no matching intention.");
    return null;
  } finally { ledger.close(); }
}
