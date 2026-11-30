/** Internal shared session-record core. Call sites select candidate keys; this is not a trust-admission verdict. */
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { verifyHexDigest } from "../crypto/keys.js";
import { GATEWAY_SESSION_STALE_AFTER_MS, LEGACY_START_GRACE_MS } from "../ledger/sessionLiveness.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { SessionSealVerification } from "../session/sessionSealVerification.js";
import { decodeSessionSeal, sessionSealDigest } from "../trust/sessionSealFormat.js";
import { isSha256HexDigest, normalizeSha256 } from "../utils/hash.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { EMPTY_SESSION_SEAL_DIGEST } from "./sessionEventRows.js";

export const LEGACY_EMPTY_SEAL_REASON = "legacy empty seal: emptiness is not bound to this session";

const ORPHAN_REASONS = {
  "empty-start": "its lifecycle start record has no signed events",
  "missing-lifecycle": "its lifecycle start record is missing although signed events remain",
  "missing-open": "its signed opening is missing even though a signed sequence-zero event exists",
  "missing-seal": "a signed session/close exists, but its lifecycle seal is missing"
} as const;

type SessionLifecycleOrphanReason = keyof typeof ORPHAN_REASONS;

interface SessionLifecycleOrphan {
  readonly sessionId: string;
  readonly reasonCode: SessionLifecycleOrphanReason;
  readonly reason: string;
  readonly events: readonly EvidenceEvent[];
  readonly record: SessionRecord | null;
}

function openingDisagrees(firstNative: EvidenceEvent, record: SessionRecord): boolean {
  if (firstNative.runtime !== record.runtime) return true;
  if (firstNative.event_type !== "session/open") return false;
  const opening = JSON.parse(firstNative.meta_json) as Record<string, unknown>;
  return (opening.runtime !== undefined && opening.runtime !== record.runtime) || opening.agentId !== record.binary_path
    || (opening.compositionDigest !== undefined
      && (typeof opening.compositionDigest !== "string" || normalizeSha256(opening.compositionDigest) !== record.binary_sha256));
}

function orphanReason(events: readonly EvidenceEvent[], record: SessionRecord | null, now: number,
  legacyStaleAfterMs: number): SessionLifecycleOrphanReason | null {
  if (!record) return "missing-lifecycle";
  if (!Number.isSafeInteger(record.started_ts) || record.started_ts < 0 || typeof record.runtime !== "string"
    || typeof record.binary_path !== "string" || typeof record.binary_sha256 !== "string") return null;
  const unsealed = record.ended_ts === null && record.session_final_event_hash === null && record.session_seal_sig === null;
  if (!unsealed && (!Number.isSafeInteger(record.ended_ts) || record.ended_ts! < record.started_ts
    || typeof record.session_final_event_hash !== "string" || !/^[a-f0-9]{64}$/.test(record.session_final_event_hash)
    || typeof record.session_seal_sig !== "string" || !record.session_seal_sig)) return null;
  if (events.length === 0) {
    return unsealed && now - record.started_ts > Math.min(LEGACY_START_GRACE_MS, legacyStaleAfterMs) ? "empty-start" : null;
  }
  const firstNative = events.find(row => extractEnvelope(row.meta_json) !== null);
  if (!firstNative || extractEnvelope(firstNative.meta_json)?.seq !== 0) return null;
  if (openingDisagrees(firstNative, record)) return null;
  if (firstNative.event_type !== "session/open") return "missing-open";
  return unsealed && events.some(row => row.event_type === "session/close") ? "missing-seal" : null;
}

/** Find lifecycle omissions in a full snapshot. Callers authenticate the event rows separately. */
export function findSessionLifecycleOrphans(events: readonly EvidenceEvent[], records: readonly SessionRecord[], now: number,
  legacyStaleAfterMs = GATEWAY_SESSION_STALE_AFTER_MS): SessionLifecycleOrphan[] {
  const grouped = new Map<string, { record: SessionRecord | null; events: EvidenceEvent[] }>();
  for (const record of records) grouped.set(record.session_id, { record, events: [] });
  for (const event of events) {
    const group = grouped.get(event.session_id);
    if (group) group.events.push(event);
    else grouped.set(event.session_id, { record: null, events: [event] });
  }
  const findings: SessionLifecycleOrphan[] = [];
  for (const [sessionId, group] of grouped) {
    const reasonCode = orphanReason(group.events, group.record, now, legacyStaleAfterMs);
    if (reasonCode !== null) findings.push({ sessionId, reasonCode, reason: ORPHAN_REASONS[reasonCode], ...group });
  }
  return findings;
}

/** Signed native identity is never eligible for a lifecycle exception. */
export function sessionLifecycleIdentityErrors(events: readonly EvidenceEvent[], records: readonly SessionRecord[]): string[] {
  const byId = new Map(records.map(record => [record.session_id, record]));
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const row of events) {
    if (seen.has(row.session_id) || extractEnvelope(row.meta_json) === null) continue;
    seen.add(row.session_id);
    const record = byId.get(row.session_id);
    if (record && openingDisagrees(row, record)) {
      errors.push(`Session ${oneLineText(row.session_id)} has a signed native identity that differs from its lifecycle record.`);
    }
  }
  return errors;
}

export function describeSessionOrphan(finding: { readonly sessionId: string; readonly reason: string }): string {
  return `Session ${oneLineText(finding.sessionId)} cannot verify because ${finding.reason}.`;
}

/** Checks the signature against an independently determined lifecycle state. */
export function verifySessionSealSignature(sessionId: string, finalEventHash: string, signature: string,
  keys: readonly string[], empty = false): boolean {
  if (!sessionId || !isSha256HexDigest(finalEventHash) || (empty && finalEventHash !== EMPTY_SESSION_SEAL_DIGEST)) return false;
  const parsed = decodeSessionSeal(signature);
  if (parsed === null) return false;
  const digest = parsed.version === 1 ? finalEventHash : sessionSealDigest(sessionId, empty ? null : finalEventHash);
  return keys.some(key => verifyHexDigest(digest, parsed.signature, key));
}

export function isLegacyEmptySeal(record: SessionRecord): boolean {
  return record.ended_ts !== null && record.session_final_event_hash === EMPTY_SESSION_SEAL_DIGEST
    && typeof record.session_seal_sig === "string" && decodeSessionSeal(record.session_seal_sig)?.version === 1;
}

interface SessionRecordSealPolicy {
  readonly rejectLegacyEmpty?: boolean;
  readonly isolatedLegacyEmpty?: ReadonlySet<string>;
  readonly cutover?: SessionSealVerification;
}

export function verifySessionRecords(
  rows: readonly EvidenceEvent[],
  records: readonly SessionRecord[],
  monitorKeys: string[],
  errors: string[],
  // Only the verified resolver can supply missing-record exceptions. The seal loop always receives every record.
  isolatedMissingRecords?: ReadonlySet<string>,
  sealPolicy?: SessionRecordSealPolicy
): void {
  const byId = new Map(records.map((record) => [record.session_id, record]));
  const lastHashBySession = new Map<string, string>();
  const lastTsBySession = new Map<string, number>();
  for (const event of rows) {
    lastHashBySession.set(event.session_id, event.event_hash);
    lastTsBySession.set(event.session_id, event.ts);
    if (!byId.has(event.session_id) && !isolatedMissingRecords?.has(event.session_id)) {
      errors.push(`Event ${event.id} references missing session ${event.session_id}`);
    }
  }
  for (const record of records) {
    verifyRecordSeal(record, lastHashBySession.get(record.session_id), monitorKeys, errors, sealPolicy);
    errors.push(...sealedEndProblems(record, lastTsBySession.get(record.session_id)));
  }
}

/** Clock skew allowed between the machine that sealed a session and the one verifying it. */
const END_TIME_SKEW_MS = 5 * 60_000;

/**
 * HP-56 review F7: a seal signs the session's last event, not its end time, so `ended_ts` is bounded here instead: a
 * sealed session has an end time, no earlier than its last event and not in the future. Moving it within those bounds
 * is not detected (a seal format that signs it is a format change the standalone verifier must learn first).
 */
export function sealedEndProblems(record: SessionRecord, lastTs: number | undefined, now = Date.now()): string[] {
  if (record.session_seal_sig === null || record.session_final_event_hash === null) return [];
  const session = `Session ${oneLineText(record.session_id)}`;
  if (record.ended_ts === null) return [`${session} is sealed but has no end time`];
  // A row time later than the verifier's clock is a producer's claim (P1-25 persists postdated claims as they are), not when
  // the row was written, so it cannot bound the end time; any other last event can.
  if (lastTs !== undefined && lastTs <= now + END_TIME_SKEW_MS && record.ended_ts < lastTs) return [`${session} end time is earlier than its last event`];
  if (record.ended_ts > now + END_TIME_SKEW_MS) return [`${session} end time is in the future`];
  return [];
}

function verifyRecordSeal(record: SessionRecord, last: string | undefined, keys: readonly string[], errors: string[],
  policy?: SessionRecordSealPolicy): void {
  const { session_final_event_hash: hash, session_seal_sig: signature } = record;
  if (hash === null) return;
  const session = `Session ${oneLineText(record.session_id)}`;
  if (last === undefined && hash !== EMPTY_SESSION_SEAL_DIGEST) {
    errors.push(`${session} seal names an event hash but it has no stored events`);
  }
  if (last !== undefined && last !== hash) {
    errors.push(`${session} seal names ${hash.slice(0, 16)}… but its last event is ${last.slice(0, 16)}…`);
  }
  // A legacy signature can still authenticate its digest when the observed tail is missing.
  const v2 = signature !== null && decodeSessionSeal(signature)?.version === 2;
  if (signature === null || !verifySessionSealSignature(record.session_id, hash, signature, keys, v2 && last === undefined)) {
    errors.push(`${session} seal signature invalid`);
    return;
  }
  if (hash !== (last ?? EMPTY_SESSION_SEAL_DIGEST)) return;
  policy?.cutover?.admit(record, last !== undefined);
  if (last === undefined && policy?.rejectLegacyEmpty && isLegacyEmptySeal(record)) {
    if (!policy.isolatedLegacyEmpty?.has(record.session_id)) {
      errors.push(`${session} cannot verify because ${LEGACY_EMPTY_SEAL_REASON}. Run amc session verify --orphans.`);
    }
  }
}
