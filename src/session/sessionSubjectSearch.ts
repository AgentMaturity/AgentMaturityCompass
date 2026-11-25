import { realpathSync } from "node:fs";
import { performance } from "node:perf_hooks";
import type { EvidenceEvent } from "../types.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { findPIISpans } from "../vault/dlp.js";
import { agentMarker, interactiveOperator } from "../vault/operatorContext.js";
import { subjectSearchDeadline, visitSubjectEvidence, SubjectHistoryRefused, type SubjectHistoryProgress } from "./subjectSearchHistory.js";
import { readSubjectRowContent, type SubjectSearchField } from "./subjectSearchContent.js";
import { CONTENT_OMISSION_CODES, MAX_OMISSION_ADDRESS_BYTES, type ContentOmission, type ContentOmissionCode,
  type SearchCoverageFailure } from "./subjectSearchOmissions.js";

export { readBoundedSubjectEvidence } from "./subjectSearchHistory.js";

const MAX_HITS = 200;
const MAX_BYTES = 64 * 1024 * 1024;
const SAFE_ADDRESS = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const STANDARD_UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DIGIT_DETECTORS = new Set(["phone", "ssn", "credit_card"]);
const HIT_STRENGTH = { exact: 3, normalized: 2, detector: 1 } as const;

type SubjectSearchOmission = SearchCoverageFailure | ContentOmissionCode;

export interface SessionSubjectHit {
  readonly sessionId: string;
  readonly eventId: string;
  readonly eventHash: string;
  readonly field: SubjectSearchField;
  readonly identifierIndex: number;
  readonly matchKind: "exact" | "normalized" | "detector";
  readonly wholeField: boolean;
}

interface SessionSubjectSearchResult extends Readonly<SubjectHistoryProgress> {
  readonly hits: readonly SessionSubjectHit[];
  readonly complete: boolean;
  readonly omissions: readonly SubjectSearchOmission[];
  readonly coverageFailures: readonly SearchCoverageFailure[];
  readonly contentOmissions: readonly ContentOmission[];
  readonly quarantinedSessions?: readonly string[];
  readonly historyRefusal?: string;
  readonly rowsScanned: number;
  readonly sessionsScanned: number;
  readonly trustRoot: { readonly monitorFingerprint: string; readonly anchored: boolean } | null;
}

type Match = Pick<SessionSubjectHit, "matchKind" | "wholeField"> & { value: string };
const normal = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
const digits = (text: string): string => text.replace(/[ +().-]/g, "");

function subjectIdentifiers(workspace: string, inputs: readonly string[]): readonly string[] {
  const refused = "A person must run this command at a terminal.";
  if (agentMarker() || process.stdin.isTTY !== true) throw new Error(refused);
  try { readContainedOrNull(realpathSync(workspace), ".amc/mode.json", 4096); }
  catch { throw new Error(refused); }
  if (!interactiveOperator({ workspace }).ok) throw new Error(refused);
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 8
      || inputs.some(input => typeof input !== "string" || Buffer.byteLength(input) > 256 || !normal(input).trim())) {
    throw new Error("Enter one to eight search identifiers of at most 256 bytes each.");
  }
  return inputs.map(input => input.trim());
}

function textMatch(text: string, normalized: string, id: string, detectorValues: readonly string[]): Match | null {
  const needle = normal(id).trim();
  const wholeField = normalized.trim() === needle;
  if (text.includes(id)) return { matchKind: "exact", wholeField, value: id };
  if (normalized.includes(needle)) {
    const escaped = id.replace(/[\^$.*+?(){}[\]|\\]/g, "\\$&");
    const value = new RegExp(escaped, "iu").exec(text)?.[0] ?? needle;
    return { matchKind: "normalized", wholeField, value };
  }
  const compact = digits(needle);
  if (!/^\d{9,19}$/.test(compact)) return null;
  const value = detectorValues.find(candidate => digits(normal(candidate)) === compact);
  return value === undefined ? null : { matchKind: "detector", wholeField: text.trim() === value, value };
}

function unsafeAddress(address: string, identifiers: readonly string[]): boolean {
  if (!SAFE_ADDRESS.test(address) || identifiers.some(id => normal(address).includes(normal(id).trim()))) return true;
  return !STANDARD_UUID.test(address) && findPIISpans(address).length > 0;
}

function hasUnsafeAddress(row: EvidenceEvent, identifiers: readonly string[]): boolean {
  return unsafeAddress(row.id, identifiers) || unsafeAddress(row.session_id, identifiers);
}

function scanRow(workspace: string, row: EvidenceEvent, identifiers: readonly string[], limits: {
  admit(text: string): boolean;
  omit(code: SubjectSearchOmission): void;
  done(): boolean;
}): Array<SessionSubjectHit & { value: string }> {
  const found = new Map<string, SessionSubjectHit & { value: string }>();
  readSubjectRowContent(workspace, row, { done: limits.done, omit: limits.omit, candidate: (field, text) => {
    if (!limits.admit(text)) return;
    const normalized = normal(text);
    const numeric = identifiers.some(id => /^\d{9,19}$/.test(digits(normal(id))));
    const detectorValues = numeric ? findPIISpans(text).filter(span => DIGIT_DETECTORS.has(span.type))
      .map(span => text.slice(span.start, span.end)) : [];
    for (const [identifierIndex, identifier] of identifiers.entries()) {
      const match = textMatch(text, normalized, identifier, detectorValues);
      if (match === null) continue;
      const slot = `${field}:${identifierIndex}`, previous = found.get(slot);
      if (previous && HIT_STRENGTH[previous.matchKind] >= HIT_STRENGTH[match.matchKind]) continue;
      found.set(slot, { sessionId: row.session_id, eventId: row.id, eventHash: row.event_hash, field,
        identifierIndex, matchKind: match.matchKind, wholeField: field !== "metadata" && match.wholeField, value: match.value });
    }
  } });
  if (found.size > 0 && hasUnsafeAddress(row, identifiers)) { limits.omit("unsafe-address"); return []; }
  return [...found.values()];
}

function isContentOmission(code: SubjectSearchOmission): code is ContentOmissionCode {
  return CONTENT_OMISSION_CODES.some(candidate => candidate === code);
}

function trackOmissions(identifiers: readonly string[], failures: Set<SearchCoverageFailure>) {
  const classes = new Map<ContentOmissionCode, ContentOmission>();
  let addressBytes = 0;
  return { classes, add(row: EvidenceEvent, code: ContentOmissionCode, count: number) {
    const entry = classes.get(code) ?? { code, count: 0, rows: [] };
    classes.set(code, entry);
    entry.count += count;
    if (code === "unsafe-address" || hasUnsafeAddress(row, identifiers)) return;
    const address = { sessionId: row.session_id, eventId: row.id };
    const bytes = Buffer.byteLength(JSON.stringify(address)) + 1;
    if (addressBytes + bytes > MAX_OMISSION_ADDRESS_BYTES) { failures.add("omission-address-limit"); return; }
    entry.rows.push(address);
    addressBytes += bytes;
  } };
}

function matchesFor(workspace: string, identifiers: readonly string[], fingerprint?: string, deadlineMs?: number) {
  const deadline = subjectSearchDeadline(deadlineMs);
  const failures = new Set<SearchCoverageFailure>(), sessions = new Set<string>();
  const pending = trackOmissions(identifiers, failures);
  const matches: Array<SessionSubjectHit & { value: string }> = [];
  const progress: SubjectHistoryProgress = { rowsChecked: 0, sessionsChecked: 0, peakEventRows: null };
  let trustRoot: SessionSubjectSearchResult["trustRoot"] = null;
  let quarantinedSessions: readonly string[] | undefined, historyRefusal: string | undefined;
  let rowsScanned = 0, bytes = 0;
  const done = () => {
    if (performance.now() >= deadline) failures.add("time-limit");
    return failures.has("time-limit") || failures.has("text-budget");
  };
  try {
    const coverage = visitSubjectEvidence(workspace, deadline, fingerprint, progress, (canonicalWorkspace, row) => {
      if (done()) return;
      const rowOmissions = new Set<ContentOmissionCode>();
      const rowMatches = scanRow(canonicalWorkspace, row, identifiers, {
        done, omit: code => { if (isContentOmission(code)) rowOmissions.add(code); else failures.add(code); },
        admit: text => { bytes += Buffer.byteLength(text); if (bytes > MAX_BYTES) failures.add("text-budget"); return !done(); }
      });
      for (const code of rowOmissions) pending.add(row, code, 1);
      if (done()) return;
      rowsScanned++;
      sessions.add(row.session_id);
      const slots = MAX_HITS - matches.length;
      if (rowMatches.length > slots) pending.add(row, "hit-limit", rowMatches.length - slots);
      matches.push(...rowMatches.slice(0, slots));
    });
    const { monitorFingerprint, anchored } = coverage;
    trustRoot = { monitorFingerprint, anchored };
    quarantinedSessions = coverage.quarantinedSessions;
  } catch (error) {
    failures.add(error instanceof SubjectHistoryRefused ? error.code : "history-unverified");
    if (error instanceof SubjectHistoryRefused) historyRefusal = error.detail;
  }
  const contentOmissions = trustRoot === null ? [] : [...pending.classes.values()];
  if (quarantinedSessions?.length) contentOmissions.push({ code: "quarantined-sessions", count: quarantinedSessions.length, rows: [] });
  const coverageFailures = [...failures];
  const omissions: SubjectSearchOmission[] = [...coverageFailures, ...contentOmissions.map(entry => entry.code)];
  return { matches: trustRoot === null ? [] : matches, omissions, coverageFailures, contentOmissions, rowsScanned,
    ...(quarantinedSessions?.length ? { quarantinedSessions: quarantinedSessions.filter(id => !unsafeAddress(id, identifiers)) } : {}),
    ...(historyRefusal === undefined ? {} : { historyRefusal }),
    sessionsScanned: sessions.size, ...progress, trustRoot };
}

/** Person-run search. Only row addresses and fixed match descriptors leave this function. */
export function searchSessionSubjects(workspace: string, identifiers: readonly string[], fingerprint?: string, deadlineMs?: number): SessionSubjectSearchResult {
  const { matches, ...coverage } = matchesFor(workspace, subjectIdentifiers(workspace, identifiers), fingerprint, deadlineMs);
  return { hits: matches.map(({ value: _value, ...hit }) => hit), complete: coverage.omissions.length === 0, ...coverage };
}

function matchKey(hit: SessionSubjectHit): string {
  return JSON.stringify([hit.sessionId, hit.eventId, hit.eventHash, hit.field, hit.identifierIndex, hit.matchKind, hit.wholeField]);
}

/** For an encrypted access export only. Recheck approved row hash, location and match without copying adjacent content. */
export function readVerifiedSubjectMatches(workspace: string, approved: readonly SessionSubjectHit[], identifiers: readonly string[], fingerprint?: string, deadlineMs?: number) {
  const input = subjectIdentifiers(workspace, identifiers);
  if (!Array.isArray(approved) || approved.length > MAX_HITS) throw new Error("The reviewed hit list exceeds the export limit.");
  const { matches, omissions, coverageFailures, contentOmissions, quarantinedSessions, historyRefusal } = matchesFor(workspace, input, fingerprint, deadlineMs);
  const reviewed = new Set(approved.map(matchKey));
  const selected = matches.filter(match => reviewed.has(matchKey(match)));
  if (selected.length !== reviewed.size) { omissions.push("reviewed-hit-unavailable"); coverageFailures.push("reviewed-hit-unavailable"); }
  return { matches: selected, complete: omissions.length === 0, omissions, coverageFailures, contentOmissions,
    ...(quarantinedSessions === undefined ? {} : { quarantinedSessions }), ...(historyRefusal === undefined ? {} : { historyRefusal }) };
}
