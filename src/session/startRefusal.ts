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
import { verifyHexDigestAny } from "../crypto/keys.js";
import { legacyLedgerRowKeys } from "../keys/operationalLedgerReader.js";
import { recomputeEventHash } from "../ledger/encryption/ledgerCipher.js";
import { KEYS_CLOSED_FINDING } from "../ledger/sessionVerification.js";
import { verifyEvidencePayload } from "../ledger/retentionVerification.js";
import { vaultStatus } from "../vault/vault.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";

const EVIDENCE_INTEGRITY = "AMC_EVIDENCE_INTEGRITY";
const START_REFUSED_AUDIT = "SESSION_START_REFUSED";
/** A retry loop on damaged history records one row per distinct set of findings per hour, not one per attempt. */
export const START_REFUSAL_RECORD_WINDOW_MS = 3_600_000;
/** A refusal row dated more than this ahead of the clock does not count as recorded. */
const RECORD_CLOCK_SKEW_MS = 60_000;

/** Somebody's program ended before it closed its part of the record. Nothing is damaged, and `amc verify --repair` closes it. */
export const NEVER_CLOSED_FINDING = "The record of this folder has a part that was never closed.";
export const NEVER_CLOSED_NEXT_STEP = "In a terminal, amc verify --repair shows it and changes nothing. Then amc verify --repair --apply closes it.";

interface RefusalFacts { readonly first: string; readonly findingsSha256: string }
const firstFailures = new WeakMap<LlmError, RefusalFacts>();

// An absolute or home-relative path token (`/a/b`, `~/x`, `C:\x`); event types such as `session/open` are not paths.
const PATH_TOKEN = /(?:^|[\s"'(=:])(?:\/[^\s"')]*\/|~\/|[A-Za-z]:\\)/;

/** A finding that names a file path or carries non-printable text is withheld; `amc verify` shows it on the machine. */
function printableFinding(finding: string | undefined): string {
  if (finding === undefined) return "no finding was reported";
  return PATH_TOKEN.test(finding) || /[^\x20-\x7e]/.test(finding) || finding.length > 300 ? "a finding that amc verify shows in full" : finding;
}

/** Names the first finding (the row id when a row failed), how many more there are, and where to see them. */
export function historyAuthenticationRefusal(prefix: string, errors: readonly string[], cause?: unknown): LlmError {
  // A row that failed its check comes before the news that others could not be checked.
  const first = errors.length > 0 && errors.every(finding => /^Session \S+ missing seal$/.test(finding)) ? NEVER_CLOSED_FINDING
    : printableFinding(errors.find(finding => finding !== KEYS_CLOSED_FINDING) ?? errors[0]);
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : "";
  const error = new LlmError(first === KEYS_CLOSED_FINDING || first === NEVER_CLOSED_FINDING ? `${first} ${startRefusalNextAction(first)}` : `${prefix} First failure: ${first}${more}. `
    + "Run amc verify (or amc agent-loop verify <session-id>) to see every finding, and restore the original evidence before starting a session.", EVIDENCE_INTEGRITY,
  cause === undefined ? undefined : { cause });
  firstFailures.set(error, { first, findingsSha256: sha256Hex(canonicalize(errors)) });
  return error;
}

/**
 * Whether this set of findings was recorded within the window. The store just failed authentication, so only a row
 * that authenticates counts: its own event hash, a valid writer signature, the previous row's hash as its link, and a
 * timestamp not in the future. Anything that cannot be read that far records the refusal again.
 */
function recordedRecently(workspace: string, findingsSha256: string, now: number): boolean {
  try {
    const options = { readonly: true, ...writerStore() };
    if (options.store === undefined && !pathExists(join(workspace, ".amc", "evidence.sqlite"))) return false;
    const ledger = openLedger(workspace, options);
    try {
      const rows = ledger.db.prepare("SELECT rowid AS position, * FROM evidence_events WHERE event_type = 'audit' AND ts >= ? AND ts <= ? "
        + "AND json_extract(meta_json, '$.auditType') = ?").all(now - START_REFUSAL_RECORD_WINDOW_MS, now + RECORD_CLOCK_SKEW_MS, START_REFUSED_AUDIT) as Array<EvidenceEvent & { position: number }>;
      if (rows.length === 0) return false;
      const keys = legacyLedgerRowKeys(workspace);
      const previousOf = ledger.db.prepare("SELECT event_hash FROM evidence_events WHERE rowid < ? ORDER BY rowid DESC LIMIT 1").pluck();
      return rows.some(row => {
        try {
          if ((JSON.parse(row.payload_inline ?? "{}") as { findingsSha256?: unknown }).findingsSha256 !== findingsSha256) return false;
          const previous = (previousOf.get(row.position) as string | undefined) ?? "GENESIS";
          return row.prev_event_hash === previous && recomputeEventHash(workspace, row, []) === row.event_hash
            && verifyHexDigestAny(row.event_hash, row.writer_sig, keys);
        } catch { return false; }
      });
    } finally { ledger.close(); }
  } catch { return false; }
}

/**
 * Records a refusal built by historyAuthenticationRefusal; any other error passes through unchanged. Call it after the
 * refusing writer released its lock. A failed record is named on the refusal and never replaces it.
 */
export function recordStartRefusal(workspace: string, sessionId: string | null, error: unknown): unknown {
  const facts = error instanceof LlmError ? firstFailures.get(error) : undefined;
  if (facts === undefined) return error;
  try {
    if (!recordedRecently(workspace, facts.findingsSha256, Date.now())) {
      appendOpsAuditEvent({ workspace, auditType: START_REFUSED_AUDIT, severity: "HIGH",
        payload: { sessionId, code: EVIDENCE_INTEGRITY, firstFailure: facts.first, findingsSha256: facts.findingsSha256 } });
    }
    return error;
  } catch (cause) {
    // The write failure's own text can name host paths, so it stays on `cause`, not in the message.
    const failed = new LlmError(`${(error as LlmError).message} The refusal could not be recorded in the workspace ledger.`,
      EVIDENCE_INTEGRITY, { cause: new AggregateError([error, cause], "start refusal record failed") });
    firstFailures.set(failed, facts);
    return failed;
  }
}

/** The first finding a start refusal named, already reduced to printable text, or undefined for any other error. */
export function startRefusalFinding(error: unknown): string | undefined {
  return error instanceof LlmError ? firstFailures.get(error)?.first : undefined;
}

const KEYS_CLOSED_NEXT_STEP = "Type the command yourself in a terminal: AMC then opens the keys of this folder, or asks for the passphrase. "
  + "For a script, name a file with the passphrase in AMC_VAULT_PASSPHRASE_FILE.";

export const closedKeysAdvice = (): string => `${KEYS_CLOSED_FINDING} ${KEYS_CLOSED_NEXT_STEP}`;

/** After a failed read, use the verifier's distinction between a closed key and a missing or changed file. */
export function closedRecordWords(workspace: string, rows: readonly EvidenceEvent[]): string | null {
  const { exists, unlocked } = vaultStatus(workspace);
  if (!rows.length || !exists || unlocked || process.env.AMC_VAULT_PASSPHRASE) return null;
  const faults: string[] = [], closed: string[] = [];
  for (const row of rows) verifyEvidencePayload(row, workspace, faults, undefined, undefined, closed, true);
  return closed.length === rows.length && !faults.length ? closedKeysAdvice() : null;
}

/** The AMC home trust list stops every session start until it is renewed; damaged evidence is not the cause. */
export const TRUST_LIST_NEXT_STEP = "AMC starts no chat on this computer until its list of trusted keys (<AMC home>/trust/amc-trust-list.json) is good again. "
  + "When the list ran out, type amc trust pin-monitor yourself in a terminal. It asks for your yes and renews the list for one year. "
  + "When the list is damaged, see docs/TRUST_LIST.md, \"Keep the AMC home trust list current\".";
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
  if (finding === KEYS_CLOSED_FINDING) return KEYS_CLOSED_NEXT_STEP;
  if (finding === NEVER_CLOSED_FINDING) return NEVER_CLOSED_NEXT_STEP;
  if (CUTOVER_FINDINGS.some(pattern => pattern.test(finding))) return CUTOVER_NEXT_STEP;
  return undefined;
}

/** For tests: the text a refusal would show for this finding. */
export const printableStartFinding = (finding: string | undefined) => printableFinding(finding);
