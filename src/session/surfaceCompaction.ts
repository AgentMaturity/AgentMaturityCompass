/** Origin addressing recovered from sweet-merkle; measurements come from authenticated payloads. */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EvidenceEvent } from "../types.js";
import { operationalEvidenceProblems, type OperationalEvidenceOptions } from "../keys/operationalLedgerReader.js";
import { getPublicKeyHistory, getPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { evidenceWithOpenedMetadata, recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { isPayloadFile } from "../storage/blobs/blobSchema.js";
import { sha256Hex } from "../utils/hash.js";
import { readEventPayload } from "./eventPayload.js";
import { foldSurfaceEntries, surfaceProjection, type SurfaceEntry } from "./surfaceProjection.js";
import { extractEnvelope, SESSION_GENESIS, type SurfaceRole } from "./sessionTypes.js";
import { assertAutomaticProvenance, compactionReceipt, fenceModelSummary, isFencedModelSummary, MODEL_SUMMARY_ROLE, parseCompactionReceipt,
  selectCompactionEntries, type AutomaticCompaction, type SurfaceCompactionOp, type SurfaceCompactionReceipt } from "./surfaceCompactionValidation.js";
export type { AutomaticCompaction };

export interface LiveSurfaceEntry {
  readonly originEventId: string; readonly sourceEventId: string; readonly sourceEventHash: string;
  readonly slot: string; readonly role: SurfaceRole; readonly kind: SurfaceEntry["part"]["kind"]; readonly sha256: string;
}
export function describeLiveEntries(events: readonly EvidenceEvent[]): readonly LiveSurfaceEntry[] {
  return foldSurfaceEntries(events).map(entry => ({ originEventId: entry.originEventId, sourceEventId: entry.sourceEventId,
    sourceEventHash: entry.sourceEventHash, slot: entry.slot, role: entry.role, kind: entry.part.kind, sha256: entry.part.sha256 }));
}
export function describeMeasuredLiveEntries(workspace: string, events: readonly EvidenceEvent[], options: OperationalEvidenceOptions = {}): readonly (LiveSurfaceEntry & { readonly bytes: number | null })[] {
  const opened = authenticateSession(workspace, events, options);
  validateSurfaceCompactions(workspace, events, options);
  const byId = new Map(opened.map(row => [row.id, row]));
  return describeLiveEntries(opened).map(entry => {
    const source = byId.get(entry.sourceEventId);
    if (!source || source.payload_sha256 !== entry.sha256) throw new Error("compaction surface has an unavailable source commitment");
    return { ...entry, bytes: authenticatedBytes(workspace, source, true)?.byteLength ?? null };
  });
}
function meta(row: EvidenceEvent): Record<string, unknown> { return JSON.parse(row.meta_json) as Record<string, unknown>; }
export function hasOriginCompaction(row: EvidenceEvent): boolean {
  try { const raw = meta(row); return (row.event_type === "loop/compact" && raw.compaction !== undefined)
    || (raw.amcSession as { surface?: { op?: string } })?.surface?.op === "compact"; }
  catch { return false; }
}
/**
 * Verifying a copy (an evidence bundle): stored payload bytes whose digest a verified, signed manifest lists. Such a
 * payload's ciphertext is authenticated, but its key is not in the copy, so its byte count cannot be re-measured.
 */
export interface CopyPayloads {
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>;
  /** As in verifyEvidencePayload. Under "closed", which names each payload that stays closed there, its byte count stays as signed. */
  blobKeyOptional?: boolean | "closed";
}

/** Whether an unreadable payload is a copy's authenticated ciphertext: its savings are then as signed, not re-measured. */
function authenticatedCiphertext(workspace: string, row: EvidenceEvent, copy: CopyPayloads): boolean {
  const path = (row.payload_path ?? row.canonical_payload_path)?.replace(/\\/g, "/");
  const expected = path ? copy.externallyAuthenticatedPayloads?.get(path) : undefined;
  if (expected === undefined) return false;
  try { return sha256Hex(readFileSync(join(workspace, path!))) === expected; } catch { return false; }
}

function authenticatedBytes(workspace: string, row: EvidenceEvent, allowPruned = false, copy: CopyPayloads = {}): Buffer | null {
  const closed = allowPruned && copy.blobKeyOptional === "closed";
  if (closed && isPayloadFile(row.payload_path ?? row.canonical_payload_path ?? "")) return null;
  const payload = readEventPayload(workspace, row);
  if (payload.status === "pruned" && allowPruned) return null;
  if (payload.status === "missing" && (closed || (allowPruned && authenticatedCiphertext(workspace, row, copy)))) return null;
  if (payload.status !== "ok") throw new Error(`compaction source ${row.id} has ${payload.status} payload; measured savings are unavailable`);
  if (sha256Hex(payload.bytes) !== row.payload_sha256) throw new Error(`compaction source ${row.id} payload digest mismatch`);
  return payload.bytes;
}
/** Authenticate this session slice without pretending its global chain starts at GENESIS. */
function authenticateSession(workspace: string, events: readonly EvidenceEvent[], options: OperationalEvidenceOptions): EvidenceEvent[] {
  const delegated = operationalEvidenceProblems(workspace, events, options);
  if (delegated.length) throw new Error(`compaction delegation invalid: ${delegated.slice(0, 3).join("; ")}`);
  const keys = getPublicKeyHistory(workspace, "monitor");
  const expected = process.env["AMC_EXPECTED_MONITOR_FINGERPRINT"];
  if (expected && sha256Hex(Buffer.from(getPublicKeyPem(workspace, "monitor"))) !== expected) throw new Error("compaction monitor trust root mismatch");
  let previous = SESSION_GENESIS, seq = 0; const ids = new Set<string>(), sessionId = events[0]?.session_id;
  return events.map(row => {
    if (recomputeEventHash(workspace, row, []) !== row.event_hash || !verifyHexDigestAny(row.event_hash, row.writer_sig, keys)) {
      throw new Error(`compaction source ${row.id} hash or signature is invalid`);
    }
    row = evidenceWithOpenedMetadata(workspace, row);
    const envelope = extractEnvelope(row.meta_json);
    if (!envelope || row.session_id !== sessionId || envelope.sessionId !== sessionId || envelope.seq !== seq++
      || envelope.prevSessionEventHash !== previous || ids.has(row.id)) throw new Error("compaction requires an intact single-session signed prefix");
    ids.add(row.id); previous = row.event_hash;
    return row;
  });
}

/** Reused by request reconstruction and both ledger backends. No workspace writes. */
export function validateSurfaceCompactions(workspace: string, events: readonly EvidenceEvent[], options: OperationalEvidenceOptions & CopyPayloads & { localReadOnly?: boolean } = {}): void {
  const opened = events.map(row => evidenceWithOpenedMetadata(workspace, row, options.localReadOnly));
  const sessions = new Set(opened.filter(hasOriginCompaction).map(row => row.session_id));
  if (!sessions.size) return;
  const delegated = operationalEvidenceProblems(workspace, events, options);
  if (delegated.length) throw new Error(`compaction delegation invalid: ${delegated.slice(0, 3).join("; ")}`);
  const states = new Map<string, readonly SurfaceEntry[]>(), prior = new Map<string, EvidenceEvent>(), rows = new Map<string, EvidenceEvent>();
  for (const row of opened) {
    if (!sessions.has(row.session_id)) continue;
    const envelope = extractEnvelope(row.meta_json), state = states.get(row.session_id) ?? [];
    if (hasOriginCompaction(row)) {
      if (!envelope || envelope.surface.op !== "compact") throw new Error(`compaction ${row.id} has an unsupported surface operation`);
      const receipt = compactionReceipt(row), previous = prior.get(row.session_id);
      if (!previous || receipt.basis.eventId !== previous.id || receipt.basis.eventHash !== previous.event_hash) throw new Error("compaction basis does not name the preceding session event");
      assertAutomaticProvenance(receipt, rows, row.session_id);
      const legacyCounts = meta(row);
      if (legacyCounts.replacedBytes !== receipt.replacedBytes || legacyCounts.replacementBytes !== receipt.replacementBytes) throw new Error("compaction compatibility counts disagree with measured receipt");
      const replacement = authenticatedBytes(workspace, row, true, options);
      if (replacement !== null && replacement.byteLength !== receipt.replacementBytes) throw new Error("compaction replacement byte count mismatch");
      if (receipt.v === 2 && receipt.summarizer !== undefined && replacement !== null && !isFencedModelSummary(replacement.toString("utf8"))) {
        throw new Error("automatic summary is not inside AMC's model-written fence");
      }
      for (const source of receipt.sources) {
        const original = rows.get(source.sourceEventId);
        if (!original || original.session_id !== row.session_id) throw new Error("compaction references a future or foreign source event");
        const bytes = authenticatedBytes(workspace, original, true, options);
        if (bytes !== null && bytes.byteLength !== source.bytes) throw new Error("compaction replaced byte count mismatch");
      }
      if (receipt.mode === "replace" && envelope.surface.replacement?.part.kind === "tool_result") {
        const origin = rows.get(receipt.sources[0]!.originEventId);
        if (!origin || meta(origin).toolCallId !== meta(row).toolCallId || meta(origin).outcome !== meta(row).outcome) throw new Error("compaction changed tool result identity or outcome");
      }
    }
    states.set(row.session_id, surfaceProjection.apply(state, row));
    if (envelope) prior.set(row.session_id, row);
    rows.set(row.id, row);
  }
}

export function prepareSurfaceCompaction(workspace: string, stored: readonly EvidenceEvent[], params: {
  readonly origins: readonly string[]; readonly mode: SurfaceCompactionReceipt["mode"];
  readonly replacement?: string; readonly summaryRole?: "user" | "assistant"; readonly reason: string;
  /** Present only for automatic compaction; selects receipt v2. Savings are still measured here, never supplied. */
  readonly automatic?: AutomaticCompaction | undefined;
}, options: OperationalEvidenceOptions = {}): { readonly surface: SurfaceCompactionOp; readonly payload: Buffer; readonly typeMeta: Record<string, unknown> } {
  if (typeof params.reason !== "string" || !params.reason.trim() || params.reason.length > 2048) throw new Error("compaction requires a bounded reason");
  if (params.summaryRole !== undefined && params.summaryRole !== "user" && params.summaryRole !== "assistant") throw new Error("compaction summary role must be user or assistant");
  const automatic = params.automatic, modelSummary = automatic?.summarizer !== undefined;
  if (modelSummary && (params.mode !== "summarize" || params.summaryRole === "user")) throw new Error("an automatic summary is model-written and is never inserted with the user role");
  const events = authenticateSession(workspace, stored, options);
  validateSurfaceCompactions(workspace, stored, options);
  const head = events.at(-1), envelope = head ? extractEnvelope(head.meta_json) : null;
  if (!head || !envelope) throw new Error("compaction requires an existing session head");
  const entries = foldSurfaceEntries(events), selected = selectCompactionEntries(entries, params.origins, params.mode);
  if (modelSummary && selected.some(entry => entry.role !== "assistant" && entry.role !== "tool")) {
    throw new Error("an automatic summary replaces only assistant and tool content; user and system messages stay verbatim");
  }
  const byId = new Map(events.map(row => [row.id, row]));
  const sources = selected.map(entry => {
    const source = byId.get(entry.sourceEventId);
    if (!source || source.payload_sha256 !== entry.part.sha256) throw new Error("compaction source is missing or disagrees with surface bytes");
    return { originEventId: entry.originEventId, sourceEventId: source.id, sourceEventHash: source.event_hash,
      payloadSha256: source.payload_sha256, bytes: authenticatedBytes(workspace, source)!.byteLength };
  });
  if (params.mode !== "drop" && (typeof params.replacement !== "string" || !params.replacement.trim())) throw new Error("compaction replacement must contain explicit summary text");
  if (params.mode !== "drop" && Buffer.byteLength(params.replacement!, "utf8") > 1_000_000) throw new Error("compaction summary exceeds its byte limit");
  const payload = Buffer.from(params.mode === "drop" ? ""
    : modelSummary ? fenceModelSummary(params.replacement!, randomBytes(6).toString("hex")) : params.replacement!, "utf8");
  const replacedBytes = sources.reduce((sum, source) => sum + source.bytes, 0);
  if (!Number.isSafeInteger(replacedBytes) || (params.mode !== "drop" && payload.byteLength >= replacedBytes) || payload.byteLength > 1_000_000) {
    throw new Error(`compaction replacement must be smaller than the ${replacedBytes} measured current payload bytes`);
  }
  const measured = { mode: params.mode, reason: params.reason,
    basis: { sessionId: head.session_id, eventId: head.id, eventHash: head.event_hash, seq: envelope.seq }, sources,
    replacedBytes, replacementBytes: payload.byteLength, savedBytes: replacedBytes - payload.byteLength, measurement: "payload-bytes-not-tokens" };
  const receipt: SurfaceCompactionReceipt = parseCompactionReceipt(automatic === undefined ? { v: 1, ...measured } : { v: 2, ...measured,
    trigger: automatic.trigger, ...(automatic.summarizer === undefined ? {} : { summarizer: { ...automatic.summarizer, role: MODEL_SUMMARY_ROLE } }) });
  assertAutomaticProvenance(receipt, byId, head.session_id);
  const first = selected[0]!;
  const surface: SurfaceCompactionOp = { op: "compact", origins: [...params.origins], replacement: params.mode === "drop" ? null : {
    role: params.mode === "replace" ? first.role : modelSummary ? MODEL_SUMMARY_ROLE : params.summaryRole ?? (first.role === "user" ? "user" : "assistant"),
    part: { kind: params.mode === "replace" ? first.part.kind : "text", sha256: sha256Hex(payload) } } };
  const identity = params.mode === "replace" && first.part.kind === "tool_result" ? meta(byId.get(first.originEventId)!) : {};
  if (params.mode === "replace" && first.part.kind === "tool_result" && (identity.toolCallId !== first.slot.slice("tool_result:".length)
    || !["OK", "ERROR", "DENIED", "CANCELLED", "TOOL_OUTCOME_UNKNOWN"].includes(String(identity.outcome)))) throw new Error("compaction requires the original tool result identity and outcome");
  return { surface, payload, typeMeta: { compaction: receipt,
    replacedBytes, replacementBytes: payload.byteLength,
    ...(first.part.kind === "tool_result" && params.mode === "replace" ? { toolCallId: identity.toolCallId, outcome: identity.outcome } : {}) } };
}
