import { approvalRequestBindingDigest, listApprovalDecisions, loadApprovalConsumed, loadApprovalRequestRecord } from "../approvals/approvalChainStore.js";
import { SUBJECT_ERASURE_APPROVAL_TOOL } from "../approvals/approvalEngine.js";
import { evaluateApprovalQuorum } from "../approvals/approvalQuorum.js";
import { boundProviderKey } from "../keys/keyset.js";
import { openLedger } from "../ledger/ledger.js";
import type { MissingRequestSpill } from "../llm/request/requestSources.js";
import { regimeFloor } from "../ops/retention/regimeRetention.js";
import { DeletionDenied } from "../residency/deletionGate.js";
import { holdVerdict } from "../residency/legalHoldRegistry.js";
import type { DeletionRequest } from "../residency/types.js";
import { readBoundedSubjectEvidence, type SessionSubjectHit } from "../session/sessionSubjectSearch.js";
import { findPrivateSpillErasureProof, readLinkedSpillErasureOutcomes } from "../session/privateSpillErasureJournal.js";
import { createSpillReferenceAuthenticator, type SpillRetrievalOptions } from "../session/spill/spillEvidence.js";
import { eraseSessionSpills, inventorySessionSpillReferences } from "../session/spill/spillLifecycle.js";
import { inspectSpillObject, readSpilled } from "../session/spill/spillStore.js";
import { SPILL_COMMITMENT_EVENT_TYPE, SPILL_INBOX_SUBJECT, SPILL_SUBJECT_META_KEY } from "../session/spill/spillInput.js";
import type { SpillRef } from "../session/spill/spillTypes.js";
import { FILE_CHECKPOINT_AUDIT } from "../tools/builtin/fileCheckpoint.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { subjectErasureApprovalIntent } from "./dsarApprovalAuthority.js";
import { boundReviewOmissions, erasureEntrySettled, INTERRUPTED_ERASURE_MESSAGE, readDsarWorkflowSteps, validDsarRequestId, type DsarStep, type VerifiedDsarStep } from "./dsarWorkflowRecords.js";
import { interactiveOperator } from "./operatorContext.js";

const DAY_MS = 86_400_000;
const MAX_ERASURE_SPILL_BYTES = 16 * 1024 * 1024;
const APPROVAL_TOOL = SUBJECT_ERASURE_APPROVAL_TOOL;
const INTERRUPTED_ABSENCE = {
  status: "interrupted-absence", reason: "spill-absence-after-interruption", recovered: true, message: INTERRUPTED_ERASURE_MESSAGE
} as const;

type Disposition =
  | { status: "removed"; reason: "local-spill-removed" }
  | { status: "missing"; reason: "spill-absence-unconfirmed" }
  | typeof INTERRUPTED_ABSENCE
  | { status: "manual-action"; reason: "signed-row-retained" | "mixed-content" | "history-unavailable" | "row-changed" | "session-open" | "spill-not-verified" | "spill-shared" }
  | { status: "held"; reason: "legal-hold" }
  | { status: "hold-unknown"; reason: "hold-registry-unavailable" }
  | { status: "retention-conflict"; reason: "retention-minimum" | "retention-unknown" }
  | { status: "failed"; reason: "spill-operation-failed" };

export type SubjectErasureResult = { entries: Array<Pick<SessionSubjectHit, "eventId" | "field"> & Disposition>; auditEventIds: string[] };

interface Input {
  workspace: string;
  requestId: string;
  hits: readonly SessionSubjectHit[];
  expectedMonitorFingerprint?: string;
}

type History = ReturnType<typeof readBoundedSubjectEvidence>;
type RefEntry = ReturnType<typeof inventorySessionSpillReferences>["entries"][number];
type Step<Action extends DsarStep["action"]> = Extract<DsarStep, { action: Action }>;

function lastStep<Action extends DsarStep["action"]>(records: readonly VerifiedDsarStep[], action: Action): Step<Action> | undefined {
  return [...records].reverse().find(record => record.body.action === action)?.body as Step<Action> | undefined;
}

function reviewedHits(records: readonly VerifiedDsarStep[]) {
  const search = [...records].reverse().find(record => record.body.action === "search");
  const review = lastStep(records, "review");
  if (search?.body.action !== "search" || review === undefined) return null;
  const excluded = new Set(review.exclusions.map(entry => entry.hit));
  const hits = search.body.hits.filter((_, index) => !excluded.has(index));
  const reviewSha256 = sha256Hex(canonicalize({ hits, exclusions: review.exclusions, search: search.eventHash }));
  return reviewSha256 === review.reviewSha256 ? { hits, reviewSha256, omissionDigest: boundReviewOmissions(search.body, review)?.omissionDigest } : null;
}

function exactConsumedApproval(workspace: string, requestId: string, approval: Step<"approval">,
  review: NonNullable<ReturnType<typeof reviewedHits>>, intentionTs?: number): boolean {
  if (approval.requesterUserId === undefined) return false;
  const selection = { workspace, agentId: approval.agentId, approvalRequestId: approval.approvalId };
  const consumed = loadApprovalConsumed(selection);
  const intentId = `dsar:${requestId}`;
  if (consumed?.executionId !== intentId || (intentionTs !== undefined && consumed.consumedTs > intentionTs)) return false;
  const request = loadApprovalRequestRecord(selection);
  const intentHash = sha256Hex(canonicalize(subjectErasureApprovalIntent(requestId, review.reviewSha256, approval.requesterUserId, review.omissionDigest)));
  if (request.approvalRequestId !== approval.approvalId || request.agentId !== approval.agentId || request.intentId !== intentId
      || request.toolName !== APPROVAL_TOOL || request.actionClass !== "WRITE_HIGH" || request.status !== "CONSUMED"
      || request.initiator !== approval.requesterUserId
      || request.boundHashes.intentHash !== intentHash || !request.requireDistinctUsers || request.requiredApprovals < 2) return false;
  const digest = approvalRequestBindingDigest(request);
  if (digest !== approval.requestBindingDigest) return false;
  const decisions = listApprovalDecisions(selection).filter(decision => decision.authentication === "authenticated"
    && decision.requestDigestSha256 === digest && decision.decisionTs <= consumed.consumedTs);
  return evaluateApprovalQuorum({ request: { ...request, status: "PENDING" }, decisions, now: consumed.consumedTs }).status === "QUORUM_MET";
}

function pendingErasureHits(records: readonly VerifiedDsarStep[], hits: readonly SessionSubjectHit[]): readonly SessionSubjectHit[] {
  const prior = lastStep(records, "erasure");
  return hits.filter(hit => !prior?.entries.some(entry => entry.eventId === hit.eventId && entry.field === hit.field && erasureEntrySettled(entry)));
}

function assertErasureAuthorization(input: Input): void {
  if (!interactiveOperator({ workspace: input.workspace }).ok || process.env.AMC_NO_SIGN === "1") {
    throw new Error("A person at a terminal must run subject erasure with signed records.");
  }
  const authorized = () => {
    const records = readDsarWorkflowSteps(input.workspace, input.requestId);
    const start = records.at(-1)?.body, approval = lastStep(records, "approval"), review = reviewedHits(records);
    if (records[0]?.body.action !== "open" || records[0].body.type !== "erasure" || start?.action !== "erase-started"
      || approval === undefined || review === null || start.approvalId !== approval.approvalId || start.reviewSha256 !== review.reviewSha256) return false;
    const pending = pendingErasureHits(records, review.hits);
    const pendingSha256 = sha256Hex(canonicalize(pending));
    return start.pendingSha256 === pendingSha256 && sha256Hex(canonicalize(input.hits)) === pendingSha256
      && exactConsumedApproval(input.workspace, input.requestId, approval, review);
  };
  let admitted = false;
  try { admitted = authorized(); } catch { /* Unverified records never authorize deletion. */ }
  if (!admitted) throw new Error("Subject erasure requires two separately signed-in reviewer accounts, neither of them the requester.");
}

function deletionTarget(sessionId: string, kind: DeletionRequest["target"]["kind"]): DeletionRequest["target"] {
  return { kind, sessionHashes: [sha256Hex(sessionId)] };
}

function readHold(workspace: string, sessionId: string, isSpill: boolean): Disposition | null {
  const kinds = isSpill ? ["evidence-payloads", "spills"] as const : ["evidence-payloads"] as const;
  const verdicts = kinds.map(kind => holdVerdict({ workspace, target: deletionTarget(sessionId, kind) }).verdict);
  if (verdicts.includes("held")) return { status: "held", reason: "legal-hold" };
  return verdicts.includes("unknown") ? { status: "hold-unknown", reason: "hold-registry-unavailable" } : null;
}

function retentionConflict(workspace: string, row: EvidenceEvent): Disposition | null {
  try {
    // Regime log floors also govern expiry of evidence payloads (regimeRetention's prunePayloadsAfterDays mapping).
    const minimumDays = Math.max(regimeFloor(workspace, "payloads")?.days ?? 0, regimeFloor(workspace, "logs")?.days ?? 0);
    return minimumDays > 0 && Date.now() - row.ts < minimumDays * DAY_MS
      ? { status: "retention-conflict", reason: "retention-minimum" } : null;
  } catch {
    return { status: "retention-conflict", reason: "retention-unknown" };
  }
}

function metadata(row: EvidenceEvent): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(row.meta_json);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch { return null; }
}

function hasIndirectReference(row: EvidenceEvent, ref: RefEntry, history: History): boolean {
  const meta = metadata(row);
  if (meta === null || meta.subject === SPILL_INBOX_SUBJECT) return true;
  const aliases = history.rows.filter(candidate => candidate.session_id === row.session_id
    && !ref.eventIds.includes(candidate.id) && metadata(candidate)?.locator === ref.locator);
  if (aliases.length === 0) return false;
  // The single original checkpoint twin names these same bytes for the same call. Further twins can share that
  // retained copy. Without review of every alias, leave it in place.
  if (meta.subject !== "file/checkpoint" || aliases.length !== 1) return true;
  const twin = metadata(aliases[0]!);
  return twin?.auditType !== FILE_CHECKPOINT_AUDIT || twin.callId !== meta.callId;
}

function inspectObject(workspace: string, ref: SpillRef): Disposition | null {
  if (ref.bytes > MAX_ERASURE_SPILL_BYTES) return { status: "manual-action", reason: "spill-not-verified" };
  const status = ref.v === 2 ? inspectSpillObject(workspace, ref).status : readSpilled(workspace, ref).status;
  if (status === "ok") return null;
  return status === "missing" ? { status, reason: "spill-absence-unconfirmed" } : { status: "manual-action", reason: "spill-not-verified" };
}

class ErasureRetentionConflict extends Error {
  constructor(readonly disposition: Disposition) { super("Retention prevents this erasure attempt."); }
}

function eraseObject(input: Input, history: History, row: EvidenceEvent, resource: RefEntry, auditEventIds: Set<string>): Disposition {
  try {
    const sessionIds = new Set(resource.sessionIds);
    const events = history.rows.filter(event => sessionIds.has(event.session_id));
    const result = eraseSessionSpills({ workspace: history.workspace, events,
      scope: { eventIds: resource.eventIds }, reason: "Data subject erasure",
      options: { expectedMonitorFingerprint: history.monitorFingerprint },
      privateRequest: { id: input.requestId, maxBytes: MAX_ERASURE_SPILL_BYTES, beforeRemove: () => {
        const conflict = retentionConflict(history.workspace, row);
        if (conflict) throw new ErasureRetentionConflict(conflict);
      } } });
    const entry = result.entries[0];
    if (entry?.status === "missing" && result.recovered) {
      for (const id of result.auditEventIds) auditEventIds.add(id);
      return INTERRUPTED_ABSENCE;
    }
    if (entry?.status === "removed") {
      for (const id of result.auditEventIds) auditEventIds.add(id);
      return { status: "removed", reason: "local-spill-removed" };
    }
    if (entry?.status === "missing") return { status: "missing", reason: "spill-absence-unconfirmed" };
    if (entry?.status === "held") return { status: "held", reason: "legal-hold" };
    if (entry?.status === "hold_unknown") return { status: "hold-unknown", reason: "hold-registry-unavailable" };
    if (entry?.status === "failed") return { status: "failed", reason: "spill-operation-failed" };
    return { status: "manual-action", reason: "spill-not-verified" };
  } catch (error) {
    if (error instanceof ErasureRetentionConflict) return error.disposition;
    if (error instanceof DeletionDenied) return error.verdict.verdict === "held"
      ? { status: "held", reason: "legal-hold" } : { status: "hold-unknown", reason: "hold-registry-unavailable" };
    return { status: "failed", reason: "spill-operation-failed" };
  }
}

function assessHit(input: Input, hit: SessionSubjectHit, history: History, rows: ReadonlyMap<string, EvidenceEvent>,
  refs: ReadonlyMap<string, RefEntry>, reviewed: ReadonlySet<string>, outcomes: Map<string, Disposition>, auditEventIds: Set<string>): Disposition {
  const row = rows.get(hit.eventId);
  if (row === undefined || row.session_id !== hit.sessionId || row.event_hash !== hit.eventHash) return { status: "manual-action", reason: "row-changed" };
  const isSpill = hit.field === "spill" || hit.field === "pre-image";
  if (!isSpill || !hit.wholeField) return readHold(history.workspace, row.session_id, isSpill) ?? retentionConflict(history.workspace, row)
    ?? { status: "manual-action", reason: isSpill ? "mixed-content" : "signed-row-retained" };
  if (!history.sealedSessionIds.has(row.session_id)) return { status: "manual-action", reason: "session-open" };
  const resource = refs.get(row.id);
  if (!resource?.locator) return { status: "manual-action", reason: "spill-not-verified" };
  if (!resource.eventIds.every(id => reviewed.has(id) && !hasIndirectReference(rows.get(id)!, resource, history))) {
    return { status: "manual-action", reason: "spill-shared" };
  }
  const prior = outcomes.get(resource.locator);
  if (prior !== undefined) return prior;
  // A newer signed reference can extend the effective retention for the same bytes.
  const newest = resource.eventIds.map(id => rows.get(id)!).reduce((latest, item) => item.ts > latest.ts ? item : latest, row);
  const outcome = eraseObject(input, history, newest, resource, auditEventIds);
  outcomes.set(resource.locator, outcome);
  return outcome;
}

/** Requires two separately signed-in reviewer accounts, neither of them the requester, and a signed erasure start. */
export function executeSubjectErasure(input: Input): SubjectErasureResult {
  assertErasureAuthorization(input);
  const entry = (hit: SessionSubjectHit, outcome: Disposition) => ({ eventId: hit.eventId, field: hit.field, ...outcome });
  let history: History;
  try { history = readBoundedSubjectEvidence(input.workspace, input.expectedMonitorFingerprint); }
  catch { return { entries: input.hits.map(hit => entry(hit, { status: "manual-action", reason: "history-unavailable" })), auditEventIds: [] }; }
  const rows = new Map(history.rows.map(row => [row.id, row]));
  const inventory = inventorySessionSpillReferences({ workspace: history.workspace, events: history.rows,
    options: { expectedMonitorFingerprint: history.monitorFingerprint } });
  const refs = new Map(inventory.entries.flatMap(ref => ref.eventIds.map(id => [id, ref] as const)));
  const reviewed = new Set(input.hits.filter(hit => (hit.field === "spill" || hit.field === "pre-image") && hit.wholeField
    && rows.get(hit.eventId)?.event_hash === hit.eventHash && rows.get(hit.eventId)?.session_id === hit.sessionId).map(hit => hit.eventId));
  const outcomes = new Map<string, Disposition>();
  const auditEventIds = new Set<string>();
  const entries = input.hits.map(hit => entry(hit, assessHit(input, hit, history, rows, refs, reviewed, outcomes, auditEventIds)));
  return { entries, auditEventIds: [...auditEventIds] };
}

/** Older signed workflow rows called recovered absence a removal. Interpret the linked receipts without rewriting the rows. */
export function projectSubjectErasureOutcome(workspace: string, requestId: string, outcome: Step<"erasure"> | undefined): Step<"erasure"> | undefined {
  if (outcome === undefined || !outcome.entries.some(entry => entry.status === "removed")) return outcome;
  let linked: ReturnType<typeof readLinkedSpillErasureOutcomes>;
  try { linked = outcome.auditEventIds.length === 0 ? new Map() : readLinkedSpillErasureOutcomes(workspace, requestId, outcome.auditEventIds); }
  catch { linked = new Map(); } // An unreadable receipt cannot support a removal claim.
  return { ...outcome, entries: outcome.entries.map(entry => {
    if (entry.status !== "removed") return entry;
    const disposition = linked.get(entry.eventId);
    if (disposition === "removed") return entry;
    const address = { eventId: entry.eventId, field: entry.field };
    return disposition === "interrupted-absence" ? { ...address, ...INTERRUPTED_ABSENCE }
      : { ...address, status: "manual-action", reason: "spill-not-verified" };
  }) };
}

/** Confirm an authorized outcome and current object absence; ordinary missing or altered evidence stays a finding. */
export function subjectErasureVerificationLines(workspace: string, sessionRows: readonly EvidenceEvent[], requestId: string): string[] {
  try {
    const records = readDsarWorkflowSteps(workspace, requestId);
    const review = reviewedHits(records), approval = lastStep(records, "approval");
    const outcome = projectSubjectErasureOutcome(workspace, requestId, lastStep(records, "erasure"));
    if (approval === undefined || review === null || outcome === undefined
        || !exactConsumedApproval(workspace, requestId, approval, review)) return [];
    const removed = new Set(outcome.entries.filter(entry => entry.status === "removed" && entry.reason === "local-spill-removed"
      && (entry.field === "spill" || entry.field === "pre-image")).map(entry => `${entry.eventId}:${entry.field}`));
    const accepted = new Map(review.hits.filter(hit => removed.has(`${hit.eventId}:${hit.field}`)).map(hit => [hit.eventId, hit]));
    const authenticate = createSpillReferenceAuthenticator(workspace);
    return sessionRows.flatMap(row => {
      const hit = accepted.get(row.id);
      if (hit === undefined || hit.sessionId !== row.session_id || hit.eventHash !== row.event_hash) return [];
      const evidence = authenticate(row);
      if (evidence.status !== "ok" || evidence.ref === null || inspectObject(workspace, evidence.ref)?.status !== "missing") return [];
      return [`Event ${escapeTerminalControls(row.id)}: payload erased under request ${escapeTerminalControls(requestId)}`];
    });
  } catch { return []; } // No expected-absence line is emitted without a verified signed outcome.
}

function erasureRequestCandidates(workspace: string, eventId: string): string[] {
  const limit = 16;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    // These addresses only nominate candidates. The request reader verifies the signed rows before using them.
    const rows = ledger.db.prepare(`SELECT DISTINCT substr(event.session_id, 6, 36) AS requestId
      FROM evidence_events AS event CROSS JOIN json_each(CASE WHEN length(CAST(event.meta_json AS BLOB)) <= ?
        AND json_valid(event.meta_json) THEN event.meta_json ELSE '{}' END, '$.dsarStep.hits') AS hit
      WHERE event.session_id GLOB 'dsar-*' AND event.event_type = 'audit'
        AND json_extract(CASE WHEN hit.type = 'object' THEN hit.value ELSE '{}' END, '$.eventId') = ? LIMIT ?`)
      .all(128 * 1024, eventId, limit + 1) as { requestId: string }[];
    return rows.length > limit ? [] : rows.map(row => row.requestId).filter(validDsarRequestId);
  } finally { ledger.close(); }
}

function verifiedAttachmentTarget(workspace: string, rows: readonly EvidenceEvent[], missing: MissingRequestSpill, options: SpillRetrievalOptions) {
  const sessionRows = rows.filter(row => row.session_id === missing.sessionId);
  const carrier = sessionRows.find(row => row.id === missing.carrierEventId);
  const commitment = sessionRows.find(row => row.id === missing.commitmentEventId);
  if (carrier?.event_type !== "user/attachment" || carrier.event_hash !== missing.carrierEventHash
      || commitment?.event_type !== SPILL_COMMITMENT_EVENT_TYPE || commitment.event_hash !== missing.commitmentEventHash
      || metadata(commitment)?.[SPILL_SUBJECT_META_KEY] !== carrier.event_type
      || sessionRows.indexOf(commitment) >= sessionRows.indexOf(carrier)) return null;
  const inventory = inventorySessionSpillReferences({ workspace, events: sessionRows, options });
  const resource = inventory.entries.find(entry => entry.eventIds.includes(carrier.id) && entry.eventIds.includes(commitment.id));
  if (!inventory.ok || !resource?.locator || sha256Hex(canonicalize(resource.ref)) !== missing.referenceSha256) return null;
  const byId = new Map(sessionRows.map(row => [row.id, row]));
  const references = resource.eventIds.map(id => ({ id, eventHash: byId.get(id)!.event_hash }));
  const sessionHashes = resource.sessionIds.map(id => sha256Hex(id)).sort();
  return { workspace, options, sessionId: missing.sessionId, ref: resource.ref, references, sessionHashes,
    eventIds: resource.eventIds, selectionSha256: sha256Hex(canonicalize({ ref: resource.ref, sessionHashes, references })) };
}

type PrivateProof = NonNullable<ReturnType<typeof findPrivateSpillErasureProof>>;

function signedRemovalOrder(workspace: string, start: VerifiedDsarStep, intentId: string, finish: NonNullable<PrivateProof["finished"]>): boolean {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    // Match the already authenticated hashes while checking the three exact records in append order.
    return ledger.db.prepare(`SELECT 1 FROM evidence_events AS start
      JOIN evidence_events AS intent ON intent.id = ? AND intent.event_hash = ?
      JOIN evidence_events AS finish ON finish.id = ? AND finish.event_hash = ?
      WHERE start.id = ? AND start.event_hash = ? AND start.rowid < intent.rowid AND intent.rowid < finish.rowid`)
      .get(intentId, finish.intentionEventHash, finish.id, finish.eventHash, start.eventId, start.eventHash) !== undefined;
  } finally { ledger.close(); }
}

function requestRemovalTime(target: NonNullable<ReturnType<typeof verifiedAttachmentTarget>>, requestId: string): number | null {
  const records = readDsarWorkflowSteps(target.workspace, requestId);
  const open = records[0]?.body;
  if (open?.action !== "open" || open.type !== "erasure") return null;
  let proof: PrivateProof | null | undefined;
  for (const [index, step] of records.entries()) {
    const start = step.body;
    if (start.action !== "erase-started") continue;
    const preceding = records.slice(0, index);
    const review = reviewedHits(preceding), approval = lastStep(preceding, "approval");
    if (!review || !approval || start.reviewSha256 !== review.reviewSha256 || start.approvalId !== approval.approvalId) continue;
    const pending = pendingErasureHits(preceding, review.hits);
    if (start.pendingSha256 !== sha256Hex(canonicalize(pending)) || !target.references.every(ref => pending.some(hit =>
      hit.sessionId === target.sessionId && hit.eventId === ref.id && hit.eventHash === ref.eventHash && hit.field === "spill" && hit.wholeField))) continue;
    // The receipts themselves bind the signed request, so a process exit before the workflow summary does not discard a completed removal.
    proof ??= findPrivateSpillErasureProof({ ...target, requestId });
    const finished = proof?.finished;
    if (!proof || !finished || finished.recovered || finished.status !== "removed" || !Number.isSafeInteger(finished.ts)
      || !Number.isSafeInteger(finished.intentionTs) || finished.intentionTs > finished.ts || !Number.isFinite(new Date(finished.ts).valueOf())) return null;
    if (!signedRemovalOrder(target.workspace, step, proof.intentionId, finished)) continue;
    if (exactConsumedApproval(target.workspace, requestId, approval, review, finished.intentionTs)) return finished.ts;
  }
  return null;
}

/** Verify the exact request, approved selection and completed removal of a currently absent attachment spill. */
export function findVerifiedSubjectErasure(workspace: string, sessionRows: readonly EvidenceEvent[], missing: MissingRequestSpill,
  expectedMonitorFingerprint?: string) {
  try {
    if (missing.objectAbsent !== true || boundProviderKey(workspace, "ledger-row") !== null) return null;
    const target = verifiedAttachmentTarget(workspace, sessionRows, missing, { expectedMonitorFingerprint });
    if (!target) return null;
    const matches = erasureRequestCandidates(workspace, missing.carrierEventId).flatMap(requestId => {
      const erasedTs = requestRemovalTime(target, requestId);
      return erasedTs === null ? [] : [{ requestId, erasedTs }];
    });
    const match = matches[0];
    if (matches.length !== 1 || !match || inspectObject(workspace, target.ref)?.status !== "missing") return null;
    return { ...match, carrierEventId: missing.carrierEventId, commitmentEventId: missing.commitmentEventId };
  } catch { return null; } // Unavailable or unverified proof leaves the original reconstruction failure in place.
}
