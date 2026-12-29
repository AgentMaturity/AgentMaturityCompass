/**
 * Studio's verdict for a native task's evidence (P0-14). This is the only caller that enables the live scope: a
 * running Studio's own gateway session is never sealed while it serves, so the run verifier may name it as
 * unfinalized instead of failing. A verified prefix is its own state ("anchored-prefix"), never "externally-anchored",
 * and every throw or unexpected shape is "failed".
 */
import { verifyAgentRun } from "../agent/runReport.js";
import { DIFFERENT_RECORD, nativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { monitorPinStep } from "../ledger/ledgerIssuanceVerdict.js";
import { onlyClosedDetails } from "../ledger/sessionVerification.js";
import { HEAD_ANCHOR_IDENTITY_CHANGED_NOTE, HEAD_ANCHOR_REANCHOR_NOTE } from "../session/ledgerHeadAnchor.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { NativeTaskView } from "./nativeTaskTypes.js";

import type { Entry } from "./nativeTaskEntry.js";

type NoticeState = Pick<Entry, "verification" | "verificationStoreHead" | "changedSince" | "pinOnlyMessage" | "error" | "projectionError" | "projection">;

/** Verification can finish before cleanup and before the next authenticated read. Recheck both on every display. */
export function verificationNotice(state: NoticeState, displayedHead?: string): Pick<NativeTaskView, "verificationReason" | "error"> {
  if (state.verification !== "failed" || !state.pinOnlyMessage) {
    const { error, projection } = state;
    if (projection?.differentRecord && !state.projectionError && state.changedSince === undefined && displayedHead === projection.storeHeadEventHash) {
      const rules = nativeFailureGuidance("AMC_AGENT_RULES_REFUSED"), general = `${rules.summary} ${rules.nextAction}`;
      if (error?.startsWith(general)) return { error: DIFFERENT_RECORD + error.slice(general.length) };
    }
    return { error: state.projectionError ?? error };
  }
  if (state.changedSince === undefined && !state.projectionError && !state.error &&
      displayedHead !== undefined && state.verificationStoreHead === displayedHead) {
    return { error: state.pinOnlyMessage, verificationReason: "MONITOR_PIN_REQUIRED" };
  }
  return { error: [state.projectionError, state.error, "Refresh the record and verify it again before trusting the signing key."].filter(Boolean).join(" ") };
}


export interface NativeEvidenceVerdict {
  readonly verificationReason?: NativeTaskView["verificationReason"];
  readonly verification: "externally-anchored" | "anchored-prefix" | "failed";
  readonly scope: NativeTaskView["verificationScope"];
  readonly error: string | null;
}

const INCOMPLETE = "Cold native verification did not complete. No verified result is claimed.";
const REFUSED = "Cold native verification refused this evidence. Inspect the ledger before making claims.";
const UNEXPECTED = "Native verification returned an unexpected result. No verified result is claimed.";
/** P0-57: release hands the writer over for a later resume and never seals, and Studio verifies only a sealed target (P0-14). */
const NOT_FINALIZED = "This native session is not closed and sealed, so it is not finalized: a release hands the writer over for a later resume and does not seal it. Studio verifies only a closed, sealed session. Resume the task and use Close and verify; no verified result is claimed.";
const NOT_EVALUATED = (count: number) => `NOT EVALUATED: ${count} payload(s) of this session could not be read because the vault holding their key is locked, `
  + "so this run is not verified. Next step: give Studio the vault passphrase (AMC_VAULT_PASSPHRASE or AMC_VAULT_PASSPHRASE_FILE in its environment) "
  + "so it can open that key, then choose Verify evidence on the same task. No verified result is claimed.";
/** Keep the detailed CLI guidance. Clients use verificationReason to identify a missing pin. */
const NOT_PINNED = (fingerprint: string | null) => "NOT PINNED: the recorded evidence is internally consistent, but no operator has pinned this "
  + `workspace's monitor key, so authorship is not verified. ${monitorPinStep(fingerprint)} Studio reads AMC_EXPECTED_MONITOR_FINGERPRINT when it starts: set it, then amc down and amc up. Then choose Verify evidence on the same task. No verified result is claimed.`;
const failed = (error: string): NativeEvidenceVerdict => ({ verification: "failed", scope: null, error });

/** A mismatch, never a missing pin: the operator supplied an expected fingerprint and it does not admit this key. */
const MISMATCH = "UNTRUSTED: the recorded evidence is internally consistent, but this workspace's monitor key does not match the expected "
  + "fingerprint the operator supplied (AMC_EXPECTED_MONITOR_FINGERPRINT), so authorship is not verified. Check which key you expected before "
  + "trusting this evidence. No verified result is claimed.";

/** expectedPinSupplied: the operator's trust context carries an expected monitor fingerprint (a ledger-row pin). */
export function nativeEvidenceVerdict(report: unknown, expectedPinSupplied = false): NativeEvidenceVerdict {
  if (!report || typeof report !== "object") return failed(UNEXPECTED);
  const r = report as Record<string, unknown>;
  const list = r.unfinalizedSessions;
  if (typeof r.ok !== "boolean" || typeof r.prefixVerified !== "boolean" || typeof r.integrityOk !== "boolean"
    || (r.scope !== "complete-ledger" && r.scope !== "verified-prefix")
    || !Array.isArray(list) || !list.every((id): id is string => typeof id === "string")) return failed(UNEXPECTED);
  // Details that stayed closed say nothing about the evidence, so the check is unfinished and refuses nothing.
  if (onlyClosedDetails(r.sessionChainErrors)) return failed(INCOMPLETE);
  // P0-57: decided from the verifier's own read. An unfinalized target is never verified; when it is the only failure it
  // is named as such, and any other failure beside it stays an integrity refusal.
  if (r.targetFinalized === false) return failed(r.intactUnlessUnfinalized === true ? NOT_FINALIZED : REFUSED);
  if (r.scope === "complete-ledger" && r.ok && !r.prefixVerified && list.length === 0) {
    return { verification: "externally-anchored", scope: { scope: "complete-ledger", unfinalizedSessions: [] }, error: null };
  }
  if (r.scope === "verified-prefix" && r.prefixVerified && !r.ok && list.length > 0) {
    return { verification: "anchored-prefix", scope: { scope: "verified-prefix", unfinalizedSessions: [...list] }, error: null };
  }
  if (r.ok || r.prefixVerified) return failed(UNEXPECTED);
  if (!r.integrityOk) return failed(REFUSED);
  // M2-3: payloads the verifier could not open are their own status, never a pass, with the step that clears it.
  if (Array.isArray(r.payloadsNotEvaluated) && r.payloadsNotEvaluated.length > 0) return failed(NOT_EVALUATED(r.payloadsNotEvaluated.length));
  const anchor = (r.headAnchor as { status?: unknown } | undefined)?.status;
  if (anchor === "identity-changed" || anchor === "reanchor-needed") {
    return failed(`${anchor === "identity-changed" ? HEAD_ANCHOR_IDENTITY_CHANGED_NOTE : HEAD_ANCHOR_REANCHOR_NOTE} No verified result is claimed.`);
  }
  const trustRoot = r.trustRoot as { anchored?: unknown; monitorFingerprint?: unknown; expectedFingerprint?: unknown; monitorAdmission?: { status?: string; keyId?: string } } | undefined;
  const monitor = trustRoot?.monitorAdmission;
  // Not pinned only when the missing pin is the sole reason: an erasure finding beside it stays a failed check.
  const otherFinding = r.erasedReferences !== undefined || r.restoredAfterErasure !== undefined || r.unanchoredErasureRecords !== undefined;
  const notAdmitted = trustRoot?.anchored === false && (monitor === undefined || monitor.status === "not-pinned");
  // ponytail: a trust list that pins only other keys still reads as not pinned; the shared AMC home list cannot be told
  // apart from "never pinned" by the report alone.
  if (notAdmitted && (expectedPinSupplied
    || (typeof trustRoot?.expectedFingerprint === "string" && trustRoot.expectedFingerprint !== trustRoot.monitorFingerprint))) return failed(MISMATCH);
  if (notAdmitted && !otherFinding) {
    return { ...failed(NOT_PINNED(typeof trustRoot.monitorFingerprint === "string" ? trustRoot.monitorFingerprint : null)),
      verificationReason: "MONITOR_PIN_REQUIRED" };
  }
  return failed(`UNTRUSTED: the recorded evidence is internally consistent, but the operator's trust list and AMC_EXPECTED_MONITOR_FINGERPRINT do not admit its monitor key (${monitor?.status ?? "not-pinned"}${monitor?.keyId ? ` ${monitor.keyId}` : ""}), so authorship is not verified. No verified result is claimed.`);
}

export async function verifyNativeTaskEvidence(workspace: string, sessionId: string, trust: TrustContext,
  verify: typeof verifyAgentRun = verifyAgentRun): Promise<NativeEvidenceVerdict> {
  let report: unknown;
  try {
    report = await verify(workspace, sessionId, trust, { allowLiveLegacySessions: true });
  } catch {
    return failed(INCOMPLETE);
  }
  return nativeEvidenceVerdict(report, trust.explicitPins.some(pin => pin.purposes.includes("ledger-row")));
}
