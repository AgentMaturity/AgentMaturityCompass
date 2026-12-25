/**
 * Whether a workspace ledger verdict is clean enough to issue, export or attest on (a proof, a packet, a binder, a
 * report labelled verified). `ledgerVerdictCode` is the one decision: the CLI's `ledgerExitCode` prints around it, and an
 * issuer, which has no acceptance flag, issues only on its exit 0 with no allow flag. So an unpinned monitor key, a
 * quarantine, unevaluated payloads, a changed identity, evidence anchored at another path (re-anchor needed) and a required check that could not be made each withhold the
 * positive result. The parity test (tests/ledgerIssuanceVerdict.test.ts) lists every issuer and its decision.
 */
import type { VerifyResult } from "./ledgerVerification.js";
import type { HeadAnchorReport } from "../session/ledgerHeadAnchor.js";

/** ledgerHeadAnchor's anchorNeedsPerson, kept here: a runtime import of that module here closes an import cycle at load. */
const anchorNeedsPerson = (status: string | undefined): boolean => status === "identity-changed" || status === "reanchor-needed";
import type { SessionSealDowngradeStatus } from "../session/sessionSealVerification.js";
import { VERIFIED_WITH_QUARANTINE, type QuarantineVerification } from "../session/sessionOrphanDisposition.js";
import type { IssuerAdmission } from "../trust/admission.js";
import { isKeyRefused } from "../trust/signatureCheck.js";

export const SEAL_CHECK_UNAVAILABLE = "seal-check-unavailable";
export const HEAD_ANCHOR_UNAVAILABLE = "head-anchor-unavailable";
export const HEAD_ANCHOR_IDENTITY_CHANGED = "head-anchor-identity-changed";
export const HEAD_ANCHOR_REANCHOR_NEEDED = "head-anchor-reanchor-needed";

/** The strict checks a caller requires (`--require-seal-check`, `--require-head-anchor`, or the issuance setting). */
export interface RequiredChecks { requireSealCheck?: boolean; requireHeadAnchor?: boolean }
export interface QuarantineAcceptance { acceptQuarantined?: boolean; acceptUnanchoredQuarantine?: boolean }

type SealCheckInput = { ok: boolean; status?: string; payloadsNotEvaluated?: readonly string[]; trustRoot?: { anchored: boolean };
  headAnchor?: Pick<HeadAnchorReport, "checked" | "status"> } & Partial<SessionSealDowngradeStatus>;

/**
 * A required check (seal checkpoint, head anchor) that could not be performed on an otherwise verified result: exit 3.
 * A changed workspace identity at an anchored path is exit 3 whatever the flags and whatever the anchoring.
 */
export function sealCheckVerdict(result: SealCheckInput, flags: RequiredChecks):
  { ok: false; status: typeof SEAL_CHECK_UNAVAILABLE | typeof HEAD_ANCHOR_UNAVAILABLE | typeof HEAD_ANCHOR_IDENTITY_CHANGED | typeof HEAD_ANCHOR_REANCHOR_NEEDED }
  | { ok?: never; status?: never } {
  // A changed identity, or evidence this machine anchored at another path, needs a person whatever the flags.
  if (anchorNeedsPerson(result.headAnchor?.status) && (result.ok || result.status === VERIFIED_WITH_QUARANTINE) && !result.payloadsNotEvaluated?.length) {
    return { ok: false, status: result.headAnchor?.status === "reanchor-needed" ? HEAD_ANCHOR_REANCHOR_NEEDED : HEAD_ANCHOR_IDENTITY_CHANGED };
  }
  const verified = result.trustRoot?.anchored !== false && (result.ok || result.status === VERIFIED_WITH_QUARANTINE) && !result.payloadsNotEvaluated?.length;
  if (flags.requireSealCheck && verified && (result.sealDowngradeChecked !== true || Boolean(result.legacySealsWithoutPosition))) {
    return { ok: false, status: SEAL_CHECK_UNAVAILABLE };
  }
  if (flags.requireHeadAnchor && verified && result.headAnchor?.checked !== true) return { ok: false, status: HEAD_ANCHOR_UNAVAILABLE };
  return {};
}

export function quarantineExitCode(rollbackChecked: boolean | undefined, flags: QuarantineAcceptance): 0 | 3 {
  return flags.acceptQuarantined === true && (rollbackChecked === true || flags.acceptUnanchoredQuarantine === true) ? 0 : 3;
}

export type LedgerVerdictInput = { ok: boolean; trustRoot: { anchored: boolean; monitorAdmission?: IssuerAdmission };
  status?: string; payloadsNotEvaluated?: readonly string[]; headAnchor?: Pick<HeadAnchorReport, "checked" | "status"> }
  & Partial<Omit<QuarantineVerification, "status"> & SessionSealDowngradeStatus>;

/**
 * Step 9: a ledger verdict is 0 only when it verified and its monitor key is admitted; unanchored is 1, or 2 when
 * allowed. A distrusted or revoked monitor key is 1 whatever the flags: distrust beats every pin and allow flag.
 * Payloads not evaluated (B1: a locked vault) are 1 whatever the flags: integrity was not verified.
 */
export function ledgerVerdictCode(result: LedgerVerdictInput, allowUnanchored: boolean,
  flags: QuarantineAcceptance & RequiredChecks = {}): 0 | 1 | 2 | 3 {
  const quarantined = result.status === VERIFIED_WITH_QUARANTINE;
  const unavailable = result.status === SEAL_CHECK_UNAVAILABLE || result.status === HEAD_ANCHOR_UNAVAILABLE || result.status === HEAD_ANCHOR_IDENTITY_CHANGED
    || result.status === HEAD_ANCHOR_REANCHOR_NEEDED || sealCheckVerdict(result, flags).status !== undefined;
  if ((!result.ok && !quarantined && !unavailable) || (result.payloadsNotEvaluated?.length ?? 0) > 0) return 1;
  if (result.trustRoot.anchored) return unavailable ? 3
    : quarantined ? quarantineExitCode(result.rollbackChecked, flags) : 0;
  if (!allowUnanchored || (result.trustRoot.monitorAdmission && isKeyRefused(result.trustRoot.monitorAdmission))) return 1;
  return unavailable ? 3 : 2;
}

type LedgerNotClean = "failed" | "payloads-not-evaluated" | "verified-with-quarantine" | "head-anchor-identity-changed" | typeof HEAD_ANCHOR_REANCHOR_NEEDED
  | "monitor-key-refused" | "monitor-key-not-pinned" | typeof SEAL_CHECK_UNAVAILABLE | typeof HEAD_ANCHOR_UNAVAILABLE;

type Verdict = Pick<VerifyResult, "ok" | "status" | "payloadsNotEvaluated" | "headAnchor"> & { trustRoot: LedgerVerdictInput["trustRoot"] }
  & Partial<Omit<QuarantineVerification, "status"> & SessionSealDowngradeStatus>;

/** The step that pins the monitor key, named wherever an unpinned ledger withholds a positive result. */
export const MONITOR_PIN_STEP = "Pin it: at a terminal, run amc trust pin-monitor in this workspace; unattended (CI), set AMC_EXPECTED_MONITOR_FINGERPRINT "
  + "to the sha256 of .amc/keys/monitor_ed25519.pub that you recorded outside this workspace when you created it (docs/EVIDENCE_TRUST.md).";

/** MONITOR_PIN_STEP with the fingerprint to compare, for every place that tells a person the key is not pinned yet. */
export function monitorPinStep(fingerprint: string | null): string {
  return `${fingerprint ? `This workspace's monitor key fingerprint is ${fingerprint}; compare it with one you recorded outside the workspace. ` : ""}${MONITOR_PIN_STEP}`;
}

/** The first reason the verdict is not clean, or null when it is (exactly when ledgerVerdictCode is 0 with no allow flag). */
function ledgerNotClean(result: Verdict, checks: RequiredChecks = {}): LedgerNotClean | null {
  if (ledgerVerdictCode(result, false, checks) === 0) return null;
  if (result.status === VERIFIED_WITH_QUARANTINE) return "verified-with-quarantine";
  if (result.payloadsNotEvaluated?.length) return "payloads-not-evaluated";
  const required = sealCheckVerdict(result, checks).status;
  if (required === HEAD_ANCHOR_IDENTITY_CHANGED || required === HEAD_ANCHOR_REANCHOR_NEEDED) return required;
  if (!result.ok) return "failed";
  if (!result.trustRoot.anchored) return result.trustRoot.monitorAdmission && isKeyRefused(result.trustRoot.monitorAdmission) ? "monitor-key-refused" : "monitor-key-not-pinned";
  return required ?? "failed";
}

const WORDS: Record<Exclude<LedgerNotClean, "failed">, string> = {
  "payloads-not-evaluated": "some payloads were not evaluated (the vault holding their key is locked)",
  "verified-with-quarantine": "sessions with missing records are quarantined",
  "head-anchor-identity-changed": "this machine anchored a different workspace identity at this path",
  [HEAD_ANCHOR_REANCHOR_NEEDED]: "this machine anchored this evidence at another path, not here (a copy or a moved folder)",
  "monitor-key-refused": "the ledger's monitor key is distrusted or revoked by a loaded trust list",
  "monitor-key-not-pinned": `no operator pinned this workspace's monitor key, so the records were checked only against the key stored beside them. ${MONITOR_PIN_STEP.replace(/\.$/, "")}`,
  [SEAL_CHECK_UNAVAILABLE]: "the issuance setting requires a seal check, and this machine has no verified seal checkpoint covering the legacy seals",
  [HEAD_ANCHOR_UNAVAILABLE]: "the issuance setting requires a head anchor, and this machine has no record of where the evidence ended"
};

/**
 * The verdict to issue on: unchanged when clean, otherwise `ok: false` with the status named in its errors and in
 * `notClean`. `checks` are the strict checks the workspace or organisation requires of issuers (issuanceChecks).
 */
export function ledgerIssuanceVerdict<T extends Verdict & { errors: string[] }>(result: T, checks: RequiredChecks = {}): T & { notClean?: LedgerNotClean } {
  const status = ledgerNotClean(result, checks);
  if (status === null) return result;
  if (status === "failed") return { ...result, ok: false, notClean: status };
  return { ...result, ok: false, notClean: status, errors: [...result.errors, `Not clean enough to rely on (${status}): ${WORDS[status]}.`] };
}
