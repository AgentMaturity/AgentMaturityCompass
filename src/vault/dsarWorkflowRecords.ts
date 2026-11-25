import { z } from "zod";
import { openLedger, verifyEvidenceEventIntegrity, type Ledger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { CONTENT_OMISSION_CODES, COVERAGE_FAILURE_CODES } from "../session/subjectSearchOmissions.js";
import type { EvidenceEvent } from "../types.js";

const AUDIT_TYPE = "DSAR_WORKFLOW";
const BINARY = "amc-dsar-workflow";
const MAX_STEPS = 64;
const MAX_STEP_BYTES = 128 * 1024;
const MAX_ERASURE_RECEIPTS = 400; // One intention and one outcome per reviewed hit (at most 200).
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/);
const field = z.enum(["inline", "blob", "metadata", "spill", "pre-image"]);
const hitSchema = z.strictObject({
  sessionId: id, eventId: id, eventHash: hex, field, identifierIndex: z.number().int().min(0).max(31),
  matchKind: z.enum(["exact", "normalized", "detector"]), wholeField: z.boolean()
});
const omission = z.enum([...COVERAGE_FAILURE_CODES, ...CONTENT_OMISSION_CODES]);
const rectificationReason = z.enum(["subject-reported-inaccuracy", "source-correction-requested", "manual-follow-up"]);
const exclusion = z.strictObject({
  hit: z.number().int().min(0).max(255), reason: z.enum(["unrelated", "another-subject", "duplicate", "uncertain"])
});
export const INTERRUPTED_ERASURE_MESSAGE = "absent after an interrupted attempt; AMC cannot confirm that this request removed it";
const erasureEntry = z.union([z.strictObject({
  eventId: id, field,
  status: z.enum(["removed", "missing", "manual-action", "held", "hold-unknown", "retention-conflict", "failed"]),
  reason: z.enum(["local-spill-removed", "spill-absence-unconfirmed", "signed-row-retained", "mixed-content",
    "history-unavailable", "row-changed", "session-open", "spill-not-verified", "spill-shared", "retention-minimum",
    "retention-unknown", "legal-hold", "hold-registry-unavailable", "spill-operation-failed"])
}), z.strictObject({ eventId: id, field, status: z.literal("interrupted-absence"),
  reason: z.literal("spill-absence-after-interruption"), recovered: z.literal(true), message: z.literal(INTERRUPTED_ERASURE_MESSAGE) })]);

export function erasureEntrySettled({ status }: z.infer<typeof erasureEntry>): boolean {
  return status === "removed" || status === "interrupted-absence";
}
const approvalId = z.string().regex(/^apprreq_[a-f0-9]{32}$/);
const count = z.number().int().nonnegative();
const quarantinedSessions = z.array(id).optional();
const historyRefusal = z.string().min(1).max(4096).optional();
const searchCoverage = z.strictObject({ rowsScanned: count, sessionsScanned: count, rowsChecked: count, sessionsChecked: count,
  quarantinedSessionCount: count.positive().optional(), quarantinedSessions });
const coverageFailures = z.array(z.enum(COVERAGE_FAILURE_CODES)).max(COVERAGE_FAILURE_CODES.length);
const contentOmissions = z.array(z.strictObject({ code: z.enum(CONTENT_OMISSION_CODES), count: count.positive(),
  rows: z.array(z.strictObject({ sessionId: id, eventId: id })) })).max(CONTENT_OMISSION_CODES.length);
const stepSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), type: z.enum(["access", "erasure", "rectification-note"]),
    identifiers: z.array(hex).min(1).max(8) }),
  z.strictObject({ action: z.literal("search"), hits: z.array(hitSchema).max(200), complete: z.boolean(),
    omissions: z.array(omission).max(omission.options.length), coverage: searchCoverage.optional(),
    coverageFailures: coverageFailures.optional(), contentOmissions: contentOmissions.optional(), historyRefusal }),
  z.strictObject({ action: z.literal("review"), exclusions: z.array(exclusion).max(256), reviewSha256: hex,
    contentOmissions: contentOmissions.optional(), omissionDigest: hex.optional(), quarantinedSessions }),
  z.strictObject({ action: z.literal("approval"), approvalId, agentId: id, requestBindingDigest: hex, requesterUserId: id.optional() }),
  z.strictObject({ action: z.literal("access"), packageSha256: hex, fragments: z.number().int().min(0).max(256),
    complete: z.boolean(), omissions: z.array(omission).max(omission.options.length),
    coverageFailures: coverageFailures.optional(), contentOmissions: contentOmissions.optional(), quarantinedSessions, historyRefusal }),
  z.strictObject({ action: z.literal("erase-started"), approvalId, reviewSha256: hex, pendingSha256: hex }),
  z.strictObject({ action: z.literal("erase-interrupted") }),
  z.strictObject({ action: z.literal("erasure"), entries: z.array(erasureEntry).max(256), auditEventIds: z.array(id).max(MAX_ERASURE_RECEIPTS) }),
  z.strictObject({ action: z.literal("rectification-note"), reason: rectificationReason }),
  z.strictObject({ action: z.literal("close"), outcome: z.enum(["access", "erasure", "erase-interrupted", "rectification-note"]),
    manualAction: z.array(id).max(12), outside: z.array(id).max(12) })
]);

export type DsarStep = z.infer<typeof stepSchema>;
export type VerifiedDsarStep = { body: DsarStep; eventId: string; eventHash: string };
type SearchStep = Extract<DsarStep, { action: "search" }>;
type ReviewStep = Extract<DsarStep, { action: "review" }>;
type AccessStep = Extract<DsarStep, { action: "access" }>;
type OmissionAcknowledgement = { contentOmissions: z.infer<typeof contentOmissions>; omissionDigest: string; quarantinedSessions?: string[] };

const fitsStep = (step: DsarStep) => Buffer.byteLength(JSON.stringify(step)) <= MAX_STEP_BYTES / 2;

export function fitDsarSearchStep(step: SearchStep): SearchStep {
  if (fitsStep(step)) return step;
  const reduced: SearchStep = { ...step, complete: false,
    omissions: [...new Set([...step.omissions, "omission-address-limit" as const])],
    coverageFailures: [...new Set([...(step.coverageFailures ?? []), "omission-address-limit" as const])],
    coverage: step.coverage && { ...step.coverage, quarantinedSessions: undefined },
    contentOmissions: step.contentOmissions?.map(entry => ({ ...entry, rows: [] })) };
  return fitsStep(reduced) ? reduced : { ...reduced, hits: [] };
}

/** The encrypted package carries all recheck IDs that fit the package. Bound its summary before writing that package. */
export function fitDsarAccessStep(step: AccessStep): AccessStep {
  if (fitsStep(step)) return step;
  const reduced: AccessStep = { ...step, quarantinedSessions: undefined, complete: false,
    omissions: [...new Set([...step.omissions, "omission-address-limit" as const])],
    coverageFailures: [...new Set([...(step.coverageFailures ?? []), "omission-address-limit" as const])] };
  if (!fitsStep(reduced)) throw new Error("The access index exceeds the limits for its signed summary.");
  return reduced;
}

/** Verify that the signed review acknowledged exactly the omission list in the signed search. */
export function boundReviewOmissions(search: SearchStep, review: ReviewStep): OmissionAcknowledgement | undefined {
  const expected = search.contentOmissions;
  if (searchCoverageFailed(search)) throw new Error("Search coverage must be complete before this review can be used.");
  if (canonicalize(search.coverage?.quarantinedSessions ?? []) !== canonicalize(review.quarantinedSessions ?? [])) {
    throw new Error("The review does not bind the quarantined session list.");
  }
  if (!expected?.length && review.contentOmissions === undefined && review.omissionDigest === undefined) return undefined;
  if (!expected?.length || review.contentOmissions === undefined) throw new Error("The review does not bind the search omissions.");
  const preimage = canonicalize(expected);
  const omissionDigest = sha256Hex(preimage);
  if (canonicalize(review.contentOmissions) !== preimage || review.omissionDigest !== omissionDigest) {
    throw new Error("The review does not bind the search omissions.");
  }
  return { contentOmissions: review.contentOmissions, omissionDigest,
    ...(review.quarantinedSessions?.length ? { quarantinedSessions: review.quarantinedSessions } : {}) };
}

export function searchCoverageFailed(search: SearchStep): boolean {
  return Boolean(search.coverageFailures?.length) || (!search.complete && (!search.coverageFailures || !search.contentOmissions?.length));
}
const envelope = z.object({
  auditType: z.literal(AUDIT_TYPE), subjectId: z.string(), dsarVersion: z.literal(1), previous: hex.nullable(), dsarStep: stepSchema
});

export function validDsarRequestId(requestId: string): boolean {
  return /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId);
}

function stepSession(requestId: string, sequence: number): string {
  return `dsar-${requestId}-${sequence}`;
}

function readSteps(ledger: Ledger, requestId: string): VerifiedDsarStep[] {
  const rows = ledger.db.prepare(
    "SELECT id, session_id, event_type, event_hash, CASE WHEN length(CAST(meta_json AS BLOB)) <= ? THEN meta_json ELSE '' END AS meta_json FROM evidence_events WHERE session_id GLOB ? ORDER BY rowid LIMIT ?"
  ).all(MAX_STEP_BYTES, stepSession(requestId, 0).slice(0, -1) + "*", MAX_STEPS + 1) as EvidenceEvent[];
  const head = rows.at(-1);
  if (!head) return [];
  if (rows.length > MAX_STEPS || !verifyEvidenceEventIntegrity({ ledger, eventId: head.id, requireSealedSession: true }).chain.ok) {
    throw new Error("Request record verification failed.");
  }
  return rows.map((row, index) => {
    const parsed = envelope.parse(JSON.parse(row.meta_json) as unknown);
    if (row.event_type !== "audit" || row.session_id !== stepSession(requestId, index + 1) ||
      parsed.subjectId !== requestId || parsed.previous !== (rows[index - 1]?.event_hash ?? null)) {
      throw new Error("Request record verification failed.");
    }
    return { body: parsed.dsarStep, eventId: row.id, eventHash: row.event_hash };
  });
}

/** Trusted operation and verifier entry. The person-facing workflow separately checks its caller. */
export function readDsarWorkflowSteps(workspace: string, requestId: string): VerifiedDsarStep[] {
  if (!validDsarRequestId(requestId)) throw new Error("The request ID is invalid.");
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try { return readSteps(ledger, requestId); } finally { ledger.close(); }
  } catch (cause) {
    throw new Error("Request record verification failed.", { cause });
  }
}

export function appendDsarWorkflowStep(workspace: string, requestId: string, prior: readonly VerifiedDsarStep[], body: DsarStep): string {
  if (!validDsarRequestId(requestId) || prior.length >= MAX_STEPS || process.env.AMC_NO_SIGN === "1") {
    throw new Error("Cannot sign another step for this request.");
  }
  const step = stepSchema.safeParse(body);
  if (!step.success || !fitsStep(step.data)) {
    throw new Error("The request step exceeds the signed record limits.");
  }
  const ledger = openLedger(workspace);
  try {
    return runImmediateTransaction(ledger.db, () => {
      const sessionId = stepSession(requestId, prior.length + 1);
      ledger.startSession({ sessionId, runtime: "unknown", binaryPath: BINARY, binarySha256: sha256Hex(BINARY) });
      const entry = ledger.appendEvidenceDetailed({ sessionId, runtime: "unknown", eventType: "audit",
        meta: { auditType: AUDIT_TYPE, source: "ops", trustTier: "OBSERVED", subjectId: requestId, dsarVersion: 1,
          previous: prior.at(-1)?.eventHash ?? null, dsarStep: step.data } });
      ledger.sealSession(sessionId);
      return entry.id;
    });
  } finally {
    ledger.close();
  }
}
