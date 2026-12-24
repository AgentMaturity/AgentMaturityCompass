import { collectTraceError, traceErrorSchema } from "./traceErrorCategory.js";
import { sourceSessionSchema } from "./traceSessionLink.js";
import { declaredOperationKind } from "./traceOperation.js";
/** The signed observe lease may explicitly select one strict project profile. Reads are for the local workspace operator. */
import { collectRetrievalRanks, collectStructuredRetrievalRanks, isStructuredRetriever, retrievalRankSchema, type RetrievalRankMode } from "./retrievalRanks.js";
import { z } from "zod";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readContained, readContainedOrNull, writeContained } from "../utils/containedFs.js";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { inlinePlaintextOrNull, evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { verifyEvidenceEventIntegrity } from "../ledger/ledgerVerification.js";
import { verifyEventRetentionState } from "../ledger/retentionVerification.js";
import { buildRetentionProofIndex, type RetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { verifyLiveSessionSeal } from "../session/liveSessionSealVerification.js";
import type { LeasePayload } from "../leases/leaseSchema.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";

const PROJECT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MARKER = "/hooks/otlp/projects/";
const SCHEMA = "amc.trace-projection/v1" as const;
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const kinds = ["LLM", "CHAIN", "TOOL", "RETRIEVER", "RERANKER", "EMBEDDING", "AGENT", "GUARDRAIL", "EVALUATOR", "PROMPT", "DECISION", "UNKNOWN"] as const;
const states = ["ok", "error", "unset"] as const;
const transportKinds = ["unspecified", "internal", "server", "client", "producer", "consumer"] as const;
const safeCount = z.number().int().nonnegative().safe().nullable();
const kind = z.enum(kinds);
const status = z.enum(states);
const nonzero = (s: string) => !/^0+$/.test(s);
const id = (re: RegExp) => z.string().regex(re).refine(nonzero);
const scopeSchema = z.object({ agentId: z.string().min(1), projectId: z.string().regex(PROJECT) });
const bodySchema = scopeSchema.extend({
  schema: z.literal(SCHEMA), workspaceId: z.string().min(1), leaseId: z.string().min(1),
  policySha256: z.string().regex(/^[0-9a-f]{64}$/), traceId: id(TRACE_ID), spanId: id(SPAN_ID),
  parentSpanId: id(SPAN_ID).nullable(), kind, status, transportKind: z.enum(transportKinds).nullable(),
  inputTokens: safeCount, outputTokens: safeCount, reportedTotalTokens: safeCount,
  observedMs: z.number().int().nonnegative().safe().nullable(),
  endMs: z.number().int().nonnegative().safe().nullable(),
  trafficClass: z.enum(["synthetic_example", "unclassified"]),
}).strict();

export const TRACE_PROJECTION_POLICY_SHA256 = sha256Hex(canonicalize({
  schema: SCHEMA, fields: Object.keys(bodySchema.shape).sort(), kinds, states, transportKinds, content: "omit",
  ids: "nonzero-canonical-hex", time: "uint64-nanoseconds-to-integer-milliseconds",
  admission: "direct-signed-lease-route-marker", trustTier: "SELF_REPORTED",
}));

const storedBody = bodySchema.extend({
  retrieval: retrievalRankSchema.optional(), errorCause: traceErrorSchema.optional(), sourceSession: sourceSessionSchema.optional()
});
export type ProjectionBody = z.infer<typeof storedBody>;
export type ProjectionScope = z.infer<typeof scopeSchema>;
export type ProjectedSpan = ProjectionBody & {
  eventId: string; eventHash: string; payloadSha256: string; sessionId: string; receivedMs: number;
  trustTier: "SELF_REPORTED";
};
export type ProjectionSource = ProjectionScope & { leaseId: string; eventId: string };
export type ProjectionListItem = ProjectedSpan & {
  displayParentSpanId: string | null; displayParentEventId: string | null; parentState: "root" | "present" | "unavailable" | "ambiguous" | "cycle";
};

type Enrollment = { projectId: string; region?: string; retrievalRanks?: RetrievalRankMode; errorCategories?: boolean; operationKinds: boolean; sessionKeyId?: string };
const rankProfile = "projection-v1-with-retrieval-ranks";
const structuredRankProfile = "projection-v2-structured-retrieval-ranks";
const sessionSuffix = "-sessions-v1-";
const OPERATION_SUFFIX = "-operations";

/** Keep the interpretation on the signed lease. Earlier leases must replay to the same event ID. */
export function projectionLeaseRoute(projectId: string, options: Omit<Enrollment, "projectId" | "operationKinds"> = {}): string {
  return enrollmentMarker({ ...options, projectId, operationKinds: true });
}
function enrollmentMarker({ projectId, region, retrievalRanks, errorCategories, operationKinds, sessionKeyId }: Enrollment): string {
  if (!PROJECT.test(projectId)) throw new Error("Invalid projection project ID.");
  if (region !== undefined && !validProjectionRegion(region)) throw new Error("Invalid OTLP routing region.");
  if (sessionKeyId !== undefined && (!operationKinds || !/^[a-f0-9]{64}$/.test(sessionKeyId))) throw new Error("Invalid conversation key ID.");
  const base = retrievalRanks === "structured" ? structuredRankProfile : retrievalRanks ? rankProfile : "projection-v1";
  return MARKER + projectId + "/" + base + (errorCategories ? "-error-categories" : "") +
    (operationKinds ? OPERATION_SUFFIX : "") + (sessionKeyId ? sessionSuffix + sessionKeyId : "") +
    (region === undefined ? "" : "/regions/" + region);
}
export function validProjectionRegion(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value);
}
export function projectionEnrollment(lease: LeasePayload): Enrollment | null {
  const markers = lease.routeAllowlist.filter(route => route.startsWith(MARKER));
  if (!markers.length) return null;
  const pieces = markers[0]!.slice(MARKER.length).split("/");
  const projectId = pieces[0]!;
  const [profile = "", sessionKeyId] = (pieces[1] ?? "").split(sessionSuffix);
  const operationKinds = profile.endsWith(OPERATION_SUFFIX);
  const marker = operationKinds ? profile.slice(0, -OPERATION_SUFFIX.length) : profile;
  const errorCategories = marker.endsWith("-error-categories");
  const base = errorCategories ? marker.slice(0, -"-error-categories".length) : marker;
  const retrievalRanks = base === structuredRankProfile ? "structured" : base === rankProfile;
  const region = pieces.length === 4 ? pieces[3] : undefined;
  const enrollment: Enrollment = { projectId, region, retrievalRanks, errorCategories, operationKinds, sessionKeyId };
  if (lease.v !== 1 || markers.length !== 1 || markers[0] !== enrollmentMarker(enrollment)) {
    throw new Error("Invalid projection lease binding.");
  }
  return enrollment;
}

function wireId(value: unknown, re: RegExp): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.toLowerCase();
  return re.test(normalized) && nonzero(normalized) ? normalized : null;
}

function millis(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,20}$/.test(value)) return null;
  const n = BigInt(value);
  return n <= 18_446_744_073_709_551_615n ? Number(n / 1_000_000n) : null;
}

export function minimizeTraceSpan(span: Record<string, unknown>, lease: LeasePayload, enrollment: Enrollment): ProjectionBody | null {
  const { projectId, retrievalRanks, errorCategories, operationKinds } = enrollment;
  const traceId = wireId(span.traceId, TRACE_ID);
  const spanId = wireId(span.spanId, SPAN_ID);
  const parentSpanId = wireId(span.parentSpanId, SPAN_ID);
  if (!traceId || !spanId || (span.parentSpanId != null && span.parentSpanId !== "" && !parentSpanId)) return null;
  const attributes = Array.isArray(span.attributes) ? span.attributes : [];
  const fields = attributes.filter(a => a?.key === "openinference.span.kind");
  const operations = operationKinds && !fields.length ? attributes.filter(a => a?.key === "gen_ai.operation.name") : [];
  const count = (...keys: string[]): number | null => {
    for (const key of keys) {
      const raw = attributes.find(a => a?.key === key)?.value?.intValue;
      if (typeof raw !== "number" && (typeof raw !== "string" || !/^\d{1,16}$/.test(raw))) continue;
      const value = Number(raw);
      if (Number.isSafeInteger(value) && value >= 0) return value;
    }
    return null;
  };
  const semantic = kind.safeParse(operationKinds && fields.length > 1 ? undefined : fields[0]?.value?.stringValue);
  const reported = operations.length === 1 ? declaredOperationKind(operations[0]?.value?.stringValue) : undefined;
  const structuredRetriever = retrievalRanks === "structured" && isStructuredRetriever(attributes);
  const retrieval = structuredRetriever ? collectStructuredRetrievalRanks(attributes)
    : retrievalRanks === true && semantic.success && semantic.data === "RETRIEVER" ? collectRetrievalRanks(attributes) : undefined;
  const code = (span.status as {code?: unknown} | null)?.code;
  const errorCause = errorCategories && code === 2 ? collectTraceError(attributes) : undefined;
  return { schema: SCHEMA, policySha256: TRACE_PROJECTION_POLICY_SHA256, workspaceId: lease.workspaceId,
    projectId, agentId: lease.agentId, leaseId: lease.leaseId, traceId, spanId, parentSpanId,
    ...(retrieval ? {retrieval} : {}), ...(errorCause ? {errorCause} : {}),
    kind: structuredRetriever ? "RETRIEVER" : semantic.success ? semantic.data : reported ?? "UNKNOWN", status: code === 1 ? "ok" : code === 2 ? "error" : "unset",
    inputTokens: count("gen_ai.usage.input_tokens", "llm.token_count.prompt"),
    outputTokens: count("gen_ai.usage.output_tokens", "llm.token_count.completion"),
    reportedTotalTokens: count("gen_ai.usage.total_tokens", "llm.token_count.total"),
    transportKind: typeof span.kind === "number" ? transportKinds[span.kind] ?? null : null,
    observedMs: millis(span.startTimeUnixNano), endMs: millis(span.endTimeUnixNano),
    trafficClass: lease.claimKind === "synthetic_example" ? "synthetic_example" : "unclassified" };
}

export function projectPrefix(workspaceId: string, scope: ProjectionScope): string {
  return "otlp_proj_" + sha256Hex(canonicalize([workspaceId, scope.projectId, scope.agentId])) + "_";
}

function spanPrefix(body: Pick<ProjectionBody, "workspaceId" | "agentId" | "projectId" | "leaseId" | "traceId" | "spanId">): string {
  return projectPrefix(body.workspaceId, body) + sha256Hex(canonicalize([body.leaseId, body.traceId, body.spanId])) + "_";
}

export function projectionEventId(body: ProjectionBody): string {
  return spanPrefix(body) + sha256Hex(canonicalize(body));
}

type Row = EvidenceEvent & { row_id: number };
const checkedHeads = new WeakMap<Ledger, { hash: string; ok: boolean } | null>();

/** The signed archive, read once in one read snapshot, as the checked head above. */
const retained = new WeakMap<Ledger, RetentionProofIndex>();
function retentionProofs(ledger: Ledger): RetentionProofIndex {
  const index = retained.get(ledger) ?? buildRetentionProofIndex(ledger.workspace);
  if (checkedHeads.has(ledger)) retained.set(ledger, index);
  return index;
}

export function withProjectionRead<T>(ledger: Ledger, operation: () => T): T {
  return ledger.db.transaction(() => {
    checkedHeads.set(ledger, null);
    try { return operation(); } finally { checkedHeads.delete(ledger); retained.delete(ledger); }
  })();
}

/** Keep one read-only SQLite snapshot and its verification cache across asynchronous read batches. */
export async function withAsyncProjectionRead<T>(workspace: string, operation: (ledger: Ledger) => Promise<T>): Promise<T> {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    ledger.db.exec("BEGIN");
    checkedHeads.set(ledger, null);
    return await operation(ledger);
  } finally {
    checkedHeads.delete(ledger); retained.delete(ledger);
    ledger.close();
  }
}

// Authenticate ledger signing/operational authority and the global prefix once per unchanged read snapshot.
// Retained source bytes, the selected row and its own session seal are checked separately below.
function admittedScan(ledger: Ledger): boolean {
  const head = ledger.db.prepare("SELECT id, event_hash FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as {id: string; event_hash: string} | undefined;
  if (!head) return false;
  const cached = checkedHeads.get(ledger);
  if (cached && cached.hash === head.event_hash) return cached.ok;
  const ok = verifyEvidenceEventIntegrity({ ledger, eventId: head.id }).ok;
  if (checkedHeads.has(ledger)) checkedHeads.set(ledger, { hash: head.event_hash, ok });
  return ok;
}

function verifiedProjectionFields(ledger: Ledger, scope: ProjectionScope, row: Row, stored: string | null): ProjectionBody | null {
  if (!stored || row.writer_sig === "unsigned") return null;
  const plain = inlinePlaintextOrNull(ledger.workspace, row.id, stored, true);
  if (!plain || sha256Hex(plain) !== row.payload_sha256) return null;
  let decoded: unknown;
  try { decoded = JSON.parse(plain); } catch { return null; }
  const parsed = storedBody.safeParse(decoded);
  if (!parsed.success) return null;
  const body = parsed.data;
  const meta = JSON.parse(evidenceWithOpenedMetadata(ledger.workspace, row, true).meta_json);
  if (body.workspaceId !== workspaceIdFromDirectory(ledger.workspace) || body.policySha256 !== TRACE_PROJECTION_POLICY_SHA256
      || body.agentId !== scope.agentId || body.projectId !== scope.projectId || projectionEventId(body) !== row.id
      || (meta.retrievalRankPolicy !== body.retrieval?.policySha256)
      || meta.sourceSessionPolicy !== body.sourceSession?.policySha256
      || meta.errorCategoryPolicy !== body.errorCause?.policySha256 || (body.errorCause !== undefined && body.status !== "error")
      || meta.projectionPolicySha256 !== body.policySha256 || meta.leaseId !== body.leaseId || meta.agentId !== body.agentId
      || meta.workspaceId !== body.workspaceId || meta.projectId !== body.projectId || meta.auditType !== "OTLP_RECEIVED"
      || (meta.receiver !== "otlp-http-json" && meta.receiver !== "otlp-http-protobuf") || meta.rawPayloadStored !== false || meta.signal !== "traces" || meta.trustTier !== "SELF_REPORTED") return null;
  return body;
}

export function readProjectedSpanRow(ledger: Ledger, scope: ProjectionScope, row: Row, select?: (body: Readonly<ProjectionBody>) => boolean): ProjectedSpan | null {
  if (row.payload_pruned) return null;
  const body = verifiedProjectionFields(ledger, scope, row, row.payload_inline);
  if (!body) return null;
  if (select && !select(body)) return null;
  if (!admittedScan(ledger)) return null;
  const keys = legacyLedgerRowKeys(ledger.workspace);
  const errors: string[] = [];
  if (row.archived) {
    const proofs = retentionProofs(ledger);
    if (!proofs.ok) return null;
    verifyEventRetentionState(row, ledger.workspace, errors, proofs);
  }
  verifyRowIntegrity(keys, row, errors, ledger.workspace, true);
  const session = ledger.getSessionById(row.session_id);
  const tail = ledger.db.prepare("SELECT event_hash FROM evidence_events WHERE session_id = ? ORDER BY rowid DESC LIMIT 1")
    .get(row.session_id) as {event_hash: string} | undefined;
  if (errors.length || !session || session.binary_path !== "amc-otlp-receiver"
      || !verifyLiveSessionSeal(session, tail?.event_hash, keys, {workspace: ledger.workspace, backend: "sqlite"})) return null;
  return { ...body, receivedMs: row.ts, eventId: row.id, eventHash: row.event_hash, sessionId: row.session_id,
    payloadSha256: row.payload_sha256, trustTier: "SELF_REPORTED" };
}

function projectionSourceScope(workspace: string, source: ProjectionSource): ProjectionScope | null {
  const scope = scopeSchema.parse(source);
  if (!source.leaseId || !source.eventId.startsWith(projectPrefix(workspaceIdFromDirectory(workspace), scope))) return null;
  return scope;
}

export function resolveProjectedSpan(workspace: string, source: ProjectionSource, maxLedgerRows?: number): ProjectedSpan | null {
  const scope = projectionSourceScope(workspace, source);
  if (!scope) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return ledger.db.transaction(() => {
      if (maxLedgerRows !== undefined && ledger.db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET ?").get(maxLedgerRows)) {
        throw new Error("Workspace exceeds the bounded Studio pilot.");
      }
      const row = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id = ?").get(source.eventId) as Row | undefined;
      const span = row ? readProjectedSpanRow(ledger, scope, row) : null;
      if (!span || span.leaseId !== source.leaseId) return null;
      const verified = verifyEvidenceEventIntegrity({ledger, eventId: row!.id, requireSealedSession: true});
      return verified.ok && !verified.payloadsNotEvaluated?.length ? span : null;
    })();
  } finally { ledger.close(); }
}

/** Inspect the exact local receipt, including its signed archive, without exporting span fields. */
export function projectedSpanAvailability(workspace: string, source: ProjectionSource) {
  const scope = projectionSourceScope(workspace, source);
  if (!scope) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return withProjectionRead(ledger, () => {
      const row = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id = ?").get(source.eventId) as Row | undefined;
      if (!row) return null;
      const retained = row.archived === 1;
      const body = retained
        ? verifiedProjectionFields(ledger, scope, row, row.canonical_payload_inline ?? null)
        : readProjectedSpanRow(ledger, scope, row);
      if (!body || body.leaseId !== source.leaseId) return null;
      if (retained && (!admittedScan(ledger) || !row.archive_manifest_sha256 || !row.archive_segment_id
          || (row.payload_pruned === 1) !== (row.payload_inline === null))) return null;
      if (ledger.getSessionById(row.session_id)?.binary_path !== "amc-otlp-receiver") return null;
      const verified = verifyEvidenceEventIntegrity({ ledger, eventId: row.id, requireSealedSession: true });
      if (!verified.ok || verified.payloadsNotEvaluated?.length) return null;
      return {
        schema: "amc.trace-source-availability/v1",
        state: retained ? (row.payload_pruned ? "live-payload-pruned" : "archived") : "available",
        eventId: row.id, eventHash: row.event_hash, payloadSha256: row.payload_sha256,
        archiveManifestSha256: retained ? row.archive_manifest_sha256 : null,
      };
    });
  } finally { ledger.close(); }
}

export const projectionFilters = scopeSchema.extend({
  leaseId: z.string().min(1).optional(), traceId: id(TRACE_ID).optional(),
  conversationDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  fromMs: z.number().int().nonnegative().safe().optional(), untilMs: z.number().int().nonnegative().safe().optional(),
  status: status.optional(), kind: kind.optional(), limit: z.number().int().min(1).max(100).default(25),
  cursor: z.string().max(8192).optional(),
});
export type ProjectionQuery = z.input<typeof projectionFilters>;
const cursorSchema = z.object({ hash: z.string(), direction: z.enum(["forward", "backward"]), anchor: z.string(), watermark: z.number().int().nonnegative().safe(),
  after: z.number().int().nonnegative().safe(), expires: z.number().int().positive().safe() }).strict();
type Cursor = z.infer<typeof cursorSchema>;

function cursorBytes(value: Cursor): Buffer {
  return Buffer.from(canonicalize({ purpose: "amc.trace-projection.cursor/v1", ...value }));
}

const cursorKeyPath = ".amc/trace-projection-cursor.key";

/** Called only by a strict writer while it holds the workspace ledger's immediate transaction. */
export function provisionProjectionCursorKey(workspace: string): void {
  const key = readContainedOrNull(workspace, cursorKeyPath, 32);
  if (key === null) writeContained(workspace, cursorKeyPath, randomBytes(32), 0o600);
  else if (key.length !== 32) throw new Error("Invalid projection cursor key.");
}

function cursorMac(workspace: string, value: Cursor): Buffer {
  const key = readContained(workspace, cursorKeyPath, 32);
  if (key.length !== 32) throw new Error("Invalid projection cursor key.");
  return createHmac("sha256", key).update(cursorBytes(value)).digest();
}
function encodeCursor(workspace: string, value: Cursor): string {
  const signature = cursorMac(workspace, value).toString("hex");
  return Buffer.from(JSON.stringify({ value, signature })).toString("base64url");
}

function cursorFor(ledger: Ledger, encoded: string | undefined, hash: string, watermark: number, anchor: string): Cursor {
  const workspace = ledger.workspace;
  if (!encoded) return { hash, watermark, anchor, direction: "forward", after: 0, expires: Date.now() + 15 * 60_000 };
  try {
    const envelope = JSON.parse(Buffer.from(encoded, "base64url").toString());
    const value = cursorSchema.parse(envelope.value);
    if (typeof envelope.signature !== "string" || !/^[a-f0-9]{64}$/.test(envelope.signature)
        || !timingSafeEqual(Buffer.from(envelope.signature, "hex"), cursorMac(workspace, value))) throw new Error("Invalid cursor.");
    const retained = ledger.db.prepare("SELECT event_hash FROM evidence_events WHERE rowid = ?").get(value.watermark) as {event_hash: string} | undefined;
    if (retained?.event_hash === value.anchor && value.hash === hash && Date.now() < value.expires && value.after <= value.watermark && value.watermark <= watermark) return value;
  } catch { /* return the same error for every invalid cursor */ }
  throw new Error("Invalid or expired projection cursor.");
}

function parentDisplay(ledger: Ledger, span: ProjectedSpan, watermark: number): Pick<ProjectionListItem, "displayParentSpanId" | "displayParentEventId" | "parentState"> {
  const hidden = (parentState: ProjectionListItem["parentState"]) => ({ displayParentSpanId: null, displayParentEventId: null, parentState });
  if (!span.parentSpanId) return hidden("root");
  const seen = new Set([span.spanId]);
  let displayParentEventId: string | null = null;
  let next: string | null = span.parentSpanId;
  // Bound pathological chains. Lookups use scoped, hashed ID prefixes even with encrypted metadata.
  while (next) {
    if (seen.has(next)) return hidden("cycle");
    if (seen.size >= 64) return hidden("unavailable");
    seen.add(next);
    const matches = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id GLOB ? AND rowid <= ? LIMIT 2")
      .all(spanPrefix({ ...span, spanId: next }) + "*", watermark) as Row[];
    if (matches.length > 1) return hidden("ambiguous");
    const parent = matches[0] ? readProjectedSpanRow(ledger, span, matches[0]) : null;
    if (!parent) return seen.size === 2 ? hidden("unavailable") : { parentState: "present", displayParentSpanId: span.parentSpanId, displayParentEventId };
    if (parent.sourceSession?.digest !== span.sourceSession?.digest) return hidden("unavailable");
    displayParentEventId ??= parent.eventId;
    next = parent.parentSpanId;
  }
  return { displayParentSpanId: span.parentSpanId, displayParentEventId, parentState: "present" };
}

export interface ProjectionPage {
  spans: ProjectionListItem[];
  nextCursor: string | null;
  previousCursor: string | null;
}

/** Keyset pagination by ledger arrival sequence. Time filters select the reported start in [fromMs, untilMs). */
export function listProjectedSpans(workspace: string, input: ProjectionQuery): ProjectionPage {
  const { cursor, ...query } = projectionFilters.parse(input);
  if (query.fromMs !== undefined && query.untilMs !== undefined && query.untilMs <= query.fromMs) throw new Error("Invalid projection time range.");
  const workspaceId = workspaceIdFromDirectory(workspace);
  const matches = (s: Readonly<ProjectionBody>) => (!query.leaseId || s.leaseId === query.leaseId)
    && (!query.traceId || s.traceId === query.traceId) && (!query.status || s.status === query.status)
    && (!query.kind || s.kind === query.kind)
    && (!query.conversationDigest || s.sourceSession?.digest === query.conversationDigest)
    && (query.fromMs === undefined || (s.observedMs !== null && s.observedMs >= query.fromMs))
    && (query.untilMs === undefined || (s.observedMs !== null && s.observedMs < query.untilMs));
  const ledger = openLedger(workspace, { readonly: true });
  try {
    return withProjectionRead(ledger, () => {
      const end = ledger.db.prepare("SELECT rowid AS mark, event_hash FROM evidence_events ORDER BY rowid DESC LIMIT 1").get() as { mark: number; event_hash: string } | undefined;
      const page = cursorFor(ledger, cursor, sha256Hex(canonicalize([workspaceId, query, TRACE_PROJECTION_POLICY_SHA256])), end?.mark ?? 0, end?.event_hash ?? "");
      const forward = page.direction === "forward";
      const order = forward ? "rowid > ? AND rowid <= ? ORDER BY rowid" : "rowid < ? AND rowid <= ? ORDER BY rowid DESC";
      const statement = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id GLOB ? AND " + order + " LIMIT 257");
      const spans: ProjectionListItem[] = [];
      let firstPosition: number | undefined;
      let after = page.after;
      let scanned = 0;
      let more = false;
      for (const row of statement.iterate(projectPrefix(workspaceId, query) + "*", page.after, page.watermark) as Iterable<Row>) {
        if (scanned++ >= 256) { more = true; break; }
        const span = readProjectedSpanRow(ledger, query, row, matches);
        if (span) {
          if (spans.length === query.limit) { more = true; break; }
          spans.push({ ...span, ...parentDisplay(ledger, span, page.watermark) });
          firstPosition ??= row.row_id;
        }
        after = row.row_id;
      }
      const continuing = more ? encodeCursor(workspace, { ...page, after }) : null;
      const returning = cursor && firstPosition !== undefined ? encodeCursor(workspace, { ...page, after: firstPosition,
        direction: forward ? "backward" : "forward" }) : null;
      return { spans: forward ? spans : spans.reverse(), nextCursor: forward ? continuing : returning,
        previousCursor: forward ? returning : continuing };
    });
  } finally { ledger.close(); }
}
