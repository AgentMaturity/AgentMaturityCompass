import { createOperationalEvidenceVerifier } from "../keys/operationalLedgerReader.js";
import { verifyEvents } from "../ledger/ledgerEventChecks.js";
import { verifyMonitorTrustRoot, type StoredSessionTrustRoot } from "../persistence/sessionStoreVerification.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";
import { loadTrustContext } from "../trust/trustContext.js";
import type { RecordWindow } from "./recordDetail.js";
import { signed, type RecordReader } from "./recordList.js";

export function recordTrust(workspace: string, errors: string[] = []): StoredSessionTrustRoot {
  try { return verifyMonitorTrustRoot(workspace, monitorPinFromEnv() ?? null, errors, loadTrustContext()); }
  catch {
    errors.push("AMC could not read its list of trusted keys.");
    return { anchored: false, monitorFingerprint: null, expectedFingerprint: null };
  }
}

interface RecordCheck {
  ok: boolean;
  checkedAt: number;
  seal: "fits" | "broken" | "none";
  text: "fits" | "changed" | "not-read";
  before: "fits" | "first" | "broken";
  after: "fits" | "last" | "broken";
  keyPinned: boolean;
}

export function checkRecord(reader: RecordReader, window: RecordWindow): RecordCheck {
  const { row } = window;
  const before = row.prev_event_hash !== (window.before?.event_hash ?? "GENESIS") ? "broken" : window.before ? "fits" : "first";
  const after = !window.after ? "last" : window.after.prev_event_hash === row.event_hash ? "fits" : "broken";
  const errors: string[] = [], skipped: string[] = [];
  const trust = recordTrust(reader.workspace, errors);
  // Singleton verification uses the same retention, hash, receipt and signature checks as the full verifier.
  // Check the links above separately. Never traverse the preceding chain for a local record.
  let read = false;
  try {
    verifyEvents([row], reader.workspace, errors, undefined, skipped, undefined, true,
      { previous: row.prev_event_hash, knownHash: () => false });
    read = true;
    errors.push(...createOperationalEvidenceVerifier(reader.workspace, { ledger: reader.ledger })([row]));
  } catch { errors.push("AMC could not check this record."); }
  const textProblem = (error: string) => /payload|blob/i.test(error.replace(row.id, ""));
  const text = errors.some(textProblem) ? "changed" : !read || skipped.length || row.payload_pruned === 1 ? "not-read" : "fits";
  const seal = !signed(row) ? "none" : errors.some(error => !textProblem(error)) ? "broken" : "fits";
  return { ok: seal === "fits" && text === "fits" && before !== "broken" && after !== "broken",
    checkedAt: Date.now(), seal, text, before, after, keyPinned: trust.anchored };
}
