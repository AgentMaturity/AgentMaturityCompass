/**
 * Per-session chain verification for the P2.2 session spine.
 *
 * Split from ledgerVerification.ts to keep that file under the logic cap. The
 * global prev_event_hash chain orders every row, but says nothing about a
 * single session's internal order once that session is extracted on its own (as
 * a Passport export does). This closes that gap, and is the one check a
 * re-signed forgery cannot slip past — proven by tests/sessionVerifierNegative.
 */
import { admitSessionEnvelope, SESSION_GENESIS } from "../session/sessionTypes.js";
import type { Ledger } from "./ledger.js";
import { KeyProviderError } from "../keys/provider.js";
import type { EvidenceEvent } from "../types.js";
import { validateSurfaceCompactions, type CopyPayloads } from "../session/surfaceCompaction.js";
import { overflowRetryProblems } from "../session/overflowRetryRule.js";
import { routeFailoverProblems } from "../session/routeFailoverRule.js";
import { historyRuleProblems } from "../session/historyRule.js";
import type { OperationalEvidenceOptions } from "../keys/operationalLedgerReader.js";
import { MalformedStoredMetadata, evidenceForSessionVerification } from "./encryption/ledgerCipher.js";
import { oneLineText } from "../utils/terminalEscape.js";

const UNREAD = "has protected metadata that could not be authenticated";
const CLOSED = `${UNREAD}, because AMC could not reach its key`;
/** The rows of a folder whose keys are closed are not known to be damaged, and not known to be whole. */
export const KEYS_CLOSED_FINDING = "The keys of this folder are closed here, so AMC could not check its records.";
/** Names a session whose protected details did not open, and why. The run report (agent/runReport.ts) uses the same words. */
export const unreadDetails = (sessionId: string, cause: unknown): string => `Session ${oneLineText(sessionId)} ${
  cause instanceof KeyProviderError && cause.code === "KEY_PROVIDER_UNAVAILABLE" ? CLOSED : UNREAD}`;
/** Whether details stayed closed and none failed their check. Closed details say nothing about the evidence. */
export function onlyClosedDetails(errors: unknown): boolean {
  const some = (words: string): boolean => Array.isArray(errors) && errors.some(error => typeof error === "string" && error.endsWith(words));
  return some(CLOSED) && !some(UNREAD);
}

/**
 * Verifies the per-session chain carried inside session events.
 *
 * The global prev_event_hash chain orders every row, but says nothing about a
 * single session's internal order once that session is extracted on its own (as
 * a Passport export does). The SessionEnvelope closes that gap: within each
 * session, `seq` is 0-based and strictly monotone, and `prevSessionEventHash`
 * links to the prior session event's `event_hash` (SESSION_GENESIS at seq 0).
 * Both fields live in meta_json and are therefore inside `event_hash`, so this
 * makes session enclosure and FIFO cryptographic rather than conventional. A
 * break here is a tamper finding, reported on the chain half.
 *
 * Only legacy non-session rows without an envelope are skipped. Native rows
 * with missing, malformed or unsupported envelopes are verification errors. A session with a row whose protected
 * details do not open is one error that names it: its other checks would describe faults it does not have. Those
 * sessions are the answer.
 */
export function verifySessionChains(ledger: Ledger, errors: string[], options: OperationalEvidenceOptions & CopyPayloads = {},
  events: readonly EvidenceEvent[] = ledger.getAllEvents()): ReadonlySet<string> {
  const unread = new Set<string>(), readable: EvidenceEvent[] = [];
  for (const event of events) {
    if (unread.has(event.session_id)) continue; // one closed row names the session, and asking for the key again takes time
    try { readable.push(evidenceForSessionVerification(ledger.workspace, event)); }
    catch (cause) { unread.add(event.session_id); errors.push(unreadDetails(event.session_id, cause)); }
  }
  try { validateSurfaceCompactions(ledger.workspace, events, { ...options, ledger }); }
  catch (error) {
    // The envelope check reports malformed metadata with the event ID.
    if (!(error instanceof MalformedStoredMetadata)) errors.push(`Session compaction ${unread.size > 0 ? "not checked" : "invalid"}: ${error instanceof Error ? error.message : "unsupported history"}`);
  }
  const opened = readable.filter(event => !unread.has(event.session_id));
  for (const problem of overflowRetryProblems(opened)) errors.push(`Session overflow retry invalid: ${problem}`);
  for (const problem of routeFailoverProblems(opened)) errors.push(`Session route switch invalid: ${problem}`);
  for (const problem of historyRuleProblems(opened)) errors.push(`Session history rule invalid: ${problem}`); // HP-53/HP-54
  const expectedSeqBySession = new Map<string, number>();
  const expectedPrevHashBySession = new Map<string, string>();
  for (const event of opened) {
    const admission = admitSessionEnvelope(event.meta_json, event.event_type);
    if (!admission.ok) {
      errors.push(`Event ${event.id} ${admission.message}`);
      continue;
    }
    const envelope = admission.envelope;
    if (envelope === null) {
      continue;
    }
    const sessionId = event.session_id;
    const expectedSeq = expectedSeqBySession.get(sessionId) ?? 0;
    const expectedPrevHash = expectedPrevHashBySession.get(sessionId) ?? SESSION_GENESIS;

    if (envelope.sessionId !== sessionId) {
      errors.push(`Event ${event.id} session envelope sessionId mismatch`);
    }
    if (envelope.seq !== expectedSeq) {
      errors.push(
        `Event ${event.id} session sequence mismatch (expected ${expectedSeq}, found ${envelope.seq})`
      );
    }
    if (envelope.prevSessionEventHash !== expectedPrevHash) {
      errors.push(`Event ${event.id} session chain mismatch`);
    }

    // Advance from the expected head rather than the event's own claim: this
    // bounds cascade after a break and links the next event to this row's actual
    // hash regardless of the seq it claimed.
    expectedSeqBySession.set(sessionId, expectedSeq + 1);
    expectedPrevHashBySession.set(sessionId, event.event_hash);
  }
  return unread;
}
