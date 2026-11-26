/**
 * A session writer that finds damaged history refuses with one typed error and records it, whichever store it opens.
 *
 * The error is an `LlmError` coded AMC_EVIDENCE_INTEGRITY, the in-session budget integrity code, so guidance and run
 * projections read one class. No session exists yet to hold a request/failure row, so the refusal is an ops audit row.
 */
import { LlmError } from "../llm/llmFailure.js";
import { openLedger } from "../ledger/ledger.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { pathExists } from "../utils/fs.js";
import { join } from "node:path";

const EVIDENCE_INTEGRITY = "AMC_EVIDENCE_INTEGRITY";
const START_REFUSED_AUDIT = "SESSION_START_REFUSED";
/** A retry loop on damaged history records one row per distinct first finding per hour, not one per attempt. */
export const START_REFUSAL_RECORD_WINDOW_MS = 3_600_000;

const firstFailures = new WeakMap<LlmError, string>();

// An absolute or home-relative path token (`/a/b`, `~/x`, `C:\x`); event types such as `session/open` are not paths.
const PATH_TOKEN = /(?:^|[\s"'(=:])(?:\/[^\s"')]*\/|~\/|[A-Za-z]:\\)/;

/** A finding that names a file path or carries non-printable text is withheld; `amc verify` shows it on the machine. */
function printableFinding(finding: string | undefined): string {
  if (finding === undefined) return "no finding was reported";
  return PATH_TOKEN.test(finding) || /[^\x20-\x7e]/.test(finding) || finding.length > 300 ? "a finding that amc verify shows in full" : finding;
}

/** Names the first finding (the row id when a row failed), how many more there are, and where to see them. */
export function historyAuthenticationRefusal(prefix: string, errors: readonly string[], cause?: unknown): LlmError {
  const first = printableFinding(errors[0]);
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
  const error = new LlmError(`${prefix} First failure: ${first}${more}. Run amc verify (or amc agent-loop verify <session-id>) `
    + "to see every finding, and restore the original evidence before starting a session.", EVIDENCE_INTEGRITY,
  cause === undefined ? undefined : { cause });
  firstFailures.set(error, first);
  return error;
}

function recordedRecently(workspace: string, firstFailure: string, now: number): boolean {
  const options = { readonly: true, ...writerStore() };
  if (options.store === undefined && !pathExists(join(workspace, ".amc", "evidence.sqlite"))) return false;
  const ledger = openLedger(workspace, options);
  try {
    const rows = ledger.db.prepare("SELECT payload_inline FROM evidence_events WHERE event_type = 'audit' AND ts >= ? "
      + "AND json_extract(meta_json, '$.auditType') = ?").pluck().all(now - START_REFUSAL_RECORD_WINDOW_MS, START_REFUSED_AUDIT) as Array<string | null>;
    return rows.some(payload => {
      try { return (JSON.parse(payload ?? "{}") as { firstFailure?: unknown }).firstFailure === firstFailure; } catch { return false; }
    });
  } finally { ledger.close(); }
}

/**
 * Records a refusal built by historyAuthenticationRefusal; any other error passes through unchanged. Call it after the
 * refusing writer released its lock. A failed record is named on the refusal and never replaces it.
 */
export function recordStartRefusal(workspace: string, sessionId: string | null, error: unknown): unknown {
  const firstFailure = error instanceof LlmError ? firstFailures.get(error) : undefined;
  if (firstFailure === undefined) return error;
  try {
    if (!recordedRecently(workspace, firstFailure, Date.now())) {
      appendOpsAuditEvent({ workspace, auditType: START_REFUSED_AUDIT, severity: "HIGH", payload: { sessionId, code: EVIDENCE_INTEGRITY, firstFailure } });
    }
    return error;
  } catch (cause) {
    // The write failure's own text can name host paths, so it stays on `cause`, not in the message.
    const failed = new LlmError(`${(error as LlmError).message} The refusal could not be recorded in the workspace ledger.`,
      EVIDENCE_INTEGRITY, { cause: new AggregateError([error, cause], "start refusal record failed") });
    firstFailures.set(failed, firstFailure);
    return failed;
  }
}

/** The first finding a start refusal named, already reduced to printable text, or undefined for any other error. */
export function startRefusalFinding(error: unknown): string | undefined {
  return error instanceof LlmError ? firstFailures.get(error) : undefined;
}

/** The AMC home trust list stops every session start until it is renewed; damaged evidence is not the cause. */
export const TRUST_LIST_NEXT_STEP = "Every session start on this machine stops until the AMC home trust list (<AMC home>/trust/amc-trust-list.json) "
  + "is renewed: raise list.sequence, move list.expiresAt forward, empty signatures and sign it again with your root key "
  + "(docs/TRUST_LIST.md, \"Keep the AMC home trust list current\").";
const CUTOVER_NEXT_STEP = "This machine recorded when this workspace's seals changed format, and the evidence here no longer matches that "
  + "record: an older copy was restored, or an older AMC version wrote sessions here after this one had. If you restored a copy on purpose, "
  + "run amc session accept-head --reason \"<why>\" yourself in a terminal. If an older AMC version wrote here, restore the copy you took "
  + "before it ran and then run amc session accept-head, or move the store aside with amc verify --repair --apply (it keeps every byte) "
  + "and then run amc session accept-head.";

// The two fixed findings of sessionSealVerification.ts, as historyAuthenticationRefusal passes them on.
const CUTOVER_FINDINGS = [
  /^Session [A-Za-z0-9_.:-]{1,128} has a legacy seal after the session seal format cutover\.$/,
  /^Session seal format cutover could not be authenticated against this store's recorded history\.$/
];

/** A next step for a finding whose cause is not damaged evidence, where the code's fixed step would mislead. */
export function startRefusalNextAction(finding: string): string | undefined {
  // Whole-message matches on AMC's own fixed texts only: a finding carries store values (session ids, row content), and
  // stored text must never choose a step that changes trust state. A session id here has no spaces, so it cannot spell the rest.
  if (/^TRUST_LIST_(EXPIRED|SIGNATURE_INVALID|INVALID): [^\n]{1,300}$/.test(finding)) return TRUST_LIST_NEXT_STEP;
  if (CUTOVER_FINDINGS.some(pattern => pattern.test(finding))) return CUTOVER_NEXT_STEP;
  return undefined;
}

/** For tests: the text a refusal would show for this finding. */
export const printableStartFinding = (finding: string | undefined) => printableFinding(finding);
