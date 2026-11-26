/**
 * P0-09 step 10: the trust flags on existing verify commands, and their verdicts and exit codes.
 *
 * Exit codes: 0 trusted; 1 failed; 2 integrity verified but untrusted under an explicit override;
 * 3 incomplete, including a required seal check or head anchor that could not be performed. Allow flags come from the command line.
 */
import type { Command } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { sha256Hex } from "./utils/hash.js";
import { oneLineText } from "./utils/terminalEscape.js";
import { join, resolve } from "node:path";
import chalk from "chalk";
import {
  loadTrustContext, untrustedReasons, verdictExitCode,
  type IssuerAdmission, type KeyPurpose, type TrustContext, type VerifierReportV1
} from "./trust/index.js";
import { isKeyRefused } from "./trust/signatureCheck.js";
import { envelopeForFailedVerification } from "./claims/eligibility/adapters/results.js";
import type { ClaimEnvelope } from "./claims/eligibility/types.js";
import { printClaimResult, withClaimFields } from "./cli/claimOutput.js";
import { QUARANTINE_ROLLBACK_UNCHECKED, VERIFIED_WITH_QUARANTINE, type QuarantineVerification } from "./session/sessionOrphanDisposition.js";
import type { SessionSealDowngradeStatus } from "./session/sessionSealVerification.js";
import type { AgentRunVerification } from "./agent/runReport.js";
import { anchorNeedsPerson, HEAD_ANCHOR_IDENTITY_CHANGED_NOTE, HEAD_ANCHOR_REANCHOR_NOTE, HEAD_ANCHOR_UNCHECKED_NOTE, type HeadAnchorReport } from "./session/ledgerHeadAnchor.js";
export const SEAL_CHECK_UNAVAILABLE = "seal-check-unavailable";
export const HEAD_ANCHOR_UNAVAILABLE = "head-anchor-unavailable";
export const HEAD_ANCHOR_IDENTITY_CHANGED = "head-anchor-identity-changed";
export const HEAD_ANCHOR_REANCHOR_NEEDED = "head-anchor-reanchor-needed";

export interface TrustFlags {
  pubkey?: string;
  expectMonitor?: string;
  trustList?: string[];
  trustRoot?: string[];
  allowUnpinned?: boolean;
  allowUnanchored?: boolean;
  json?: boolean;
  acceptQuarantined?: boolean;
  acceptUnanchoredQuarantine?: boolean;
  requireSealCheck?: boolean;
  requireHeadAnchor?: boolean;
  acceptErasure?: boolean;
}

const collect = (value: string, previous: string[] = []): string[] => [...previous, value];

/**
 * Portable verify commands get every flag; ledger-only workspace checks have no issuer to pin, so no --allow-unpinned;
 * issuer-only actions that verify no ledger (backup restore) get no --allow-unanchored.
 */
export function withTrustFlags(command: Command,
  extra: { pubkey?: string; expectMonitor?: boolean; json?: boolean; ledgerOnly?: boolean; issuerOnly?: boolean; quarantine?: boolean;
    erasure?: boolean; sealCheck?: boolean; headAnchor?: boolean } = {}): Command {
  if (extra.pubkey) command.option("--pubkey <path>", extra.pubkey);
  if (extra.expectMonitor) {
    command.option("--expect-monitor <sha256>", "pin the monitor key (ledger-row) by a fingerprint recorded outside what is verified");
  }
  command
    .option("--trust-list <file>", "signed trust list that pins issuer keys (repeatable; default <AMC home>/trust/amc-trust-list.json)", collect)
    .option("--trust-root <sha256>", "trust-list root key id (repeatable; default <AMC home>/trust/trust-roots.json)", collect);
  if (!extra.ledgerOnly) command.option("--allow-unpinned", "integrity-only result for issuer keys nobody pinned (exit 2, never trusted)");
  if (!extra.issuerOnly) command.option("--allow-unanchored", "integrity-only result for an unanchored ledger (exit 2, never trusted)");
  if (extra.json) command.option("--json", "print the result with its verifier report as JSON");
  if (extra.quarantine) command
    .option("--accept-quarantined", "allow exit 0 for a verified workspace with quarantined sessions")
    .option("--accept-unanchored-quarantine", "also allow a quarantine whose rollback cannot be checked on this machine");
  if (extra.erasure) command.option("--accept-erasure", "allow exit 0 for an otherwise verified run with signed erasure");
  if (extra.sealCheck) command.option("--require-seal-check", "require a local seal checkpoint and authenticated positions for legacy seals");
  if (extra.headAnchor) command.option("--require-head-anchor", "exit 3 when this machine has no record of where the evidence ended");
  return command;
}

/** The verifier operator's trust: --pubkey for `purposes`, --expect-monitor, trust lists and the AMC home defaults. */
export function trustFromFlags(flags: TrustFlags, purposes: readonly KeyPurpose[]): TrustContext {
  // An empty value (often an unset shell variable) is a mistake, not "no pin": refuse it.
  if (flags.pubkey === "") throw new Error("--pubkey needs a path");
  return loadTrustContext({
    ...(flags.pubkey !== undefined ? { pubkey: { path: resolve(flags.pubkey), purposes } } : {}),
    ...(flags.expectMonitor !== undefined ? { expectMonitor: flags.expectMonitor } : {}),
    trustLists: (flags.trustList ?? []).map((path) => resolve(path)),
    trustRoots: flags.trustRoot ?? [],
    allowUnpinned: flags.allowUnpinned === true,
    allowUnanchored: flags.allowUnanchored === true
  });
}

/** Moved to src/trust so the API can share it (P0-51). */
export { unsignedArtifactReport } from "./trust/index.js";

function untrusted(reasons: readonly string[], overrides: readonly string[]): void {
  console.error(`UNTRUSTED: integrity verified, but ${overrides.map((flag) => `--${flag}`).join(" and ")} was used: ${reasons.join("; ")}`);
}

/**
 * Prints a verifier report's verdict and exits with its code. `claim` is the verified artifact's own claim (a valid
 * signature proves integrity, never a stronger kind): printed after the verdict, or added to the JSON result. An
 * artifact that did not verify vouches for nothing, so its claim then reads untrusted evidence and no pass.
 */
export function finishVerify(label: string, report: VerifierReportV1,
  opts: { json?: boolean; result?: object; details?: string[]; claim?: ClaimEnvelope; passedHeadline?: string; incomplete?: string }): void {
  // HP-44: a check the operator asked for that could not be made (TSA revocation data stale or too old) is exit 3, never a pass.
  const code = verdictExitCode(report) === 0 && opts.incomplete ? 3 : verdictExitCode(report);
  const reasons = untrustedReasons(report);
  const claim = opts.claim && code !== 0 ? envelopeForFailedVerification(opts.claim, code === 1) : opts.claim;
  if (opts.json) {
    const result = opts.result ?? report;
    console.log(JSON.stringify(claim ? withClaimFields(result, claim) : result, null, 2));
  } else {
    // CLI-11: an intact artifact whose signer is only unpinned did not fail; it is not trusted yet, and the pin is named.
    const refused = report.issuerAdmission.signatures.filter((signature) => signature.status !== "admitted");
    const onlyUnpinned = code === 1 && report.integrity.status === "pass" && refused.length > 0 && refused.every((signature) => signature.status === "not-pinned");
    // UX-05: a command may say in words what it checked instead of a bare PASSED beside an unevaluated claim.
    console.log(code === 0 ? chalk.green(opts.passedHeadline ?? `${label} verification PASSED`)
      : code === 3 ? chalk.yellow(`${label} integrity and signers verified, INCOMPLETE: ${opts.incomplete}`)
      : code === 2 ? chalk.yellow(`${label} integrity verified, UNTRUSTED`)
        : onlyUnpinned ? chalk.yellow(`${label} integrity verified, NOT TRUSTED: the signer's public key is not pinned`) : chalk.red(`${label} verification FAILED`));
    if (claim) printClaimResult(claim, {});
    for (const line of code === 0 || code === 3 ? opts.details ?? [] : reasons.map((reason) => `- ${reason}`)) console.log(line);
    if (onlyUnpinned && refused.some((signature) => signature.purpose === "artifact-seal")) for (const line of folderKeyHint(process.cwd())) console.log(chalk.gray(line));
  }
  if (code === 2) untrusted(reasons, report.overrides);
  if (code !== 0) process.exit(code);
}

/**
 * CLI-11: how to pin a signer without treating the key stored next to the records as a trust root. A check against that
 * key shows only that the file matches the key kept in this folder; whoever can change the records can replace the key
 * too. So the hint gives its sha256 to compare with one recorded outside the folder, and never recommends it alone.
 */
function folderKeyHint(workspace: string): string[] {
  const path = join(workspace, ".amc", "keys", "artifact-seal.pub");
  const general = "Next: pass --pubkey with the signer's public key obtained outside this folder (for someone else's file, the key they gave you), or a signed trust list with --trust-list.";
  if (!existsSync(path)) return [general];
  return [general,
    `This folder keeps its own signing key at .amc/keys/artifact-seal.pub (sha256 ${sha256Hex(readFileSync(path))}). Checking against it shows only that the file`
      + " matches the key kept in this folder, and anyone who can change the records here can replace that key too. Pass it as --pubkey only after comparing"
      + " that sha256 with one you recorded outside this folder."];
}

/** After an action that proceeds on an allowed integrity-only verdict (backup restore): "UNTRUSTED:" on stderr, exit 2. */
export function exitIfUntrusted(report: VerifierReportV1): void {
  if (verdictExitCode(report) !== 2) return;
  untrusted(untrustedReasons(report), report.overrides);
  process.exit(2);
}

/**
 * Step 9: a ledger verdict is 0 only when it verified and its monitor key is admitted; unanchored is 1, or 2 when
 * allowed. A distrusted or revoked monitor key is 1 whatever the flags: distrust beats every pin and allow flag.
 * Payloads not evaluated (B1: a locked vault) are 1 whatever the flags: integrity was not verified.
 */
type QuarantineFlags = Pick<TrustFlags, "acceptQuarantined" | "acceptUnanchoredQuarantine">;

function quarantineExitCode(rollbackChecked: boolean | undefined, flags: QuarantineFlags): 0 | 3 {
  return flags.acceptQuarantined === true && (rollbackChecked === true || flags.acceptUnanchoredQuarantine === true) ? 0 : 3;
}

type RequiredChecks = Pick<TrustFlags, "requireSealCheck" | "requireHeadAnchor">;

/**
 * A required check (seal checkpoint, head anchor) that could not be performed on an otherwise verified result: exit 3.
 * A changed workspace identity at an anchored path is exit 3 whatever the flags and whatever the anchoring.
 */
export function sealCheckVerdict(result: { ok: boolean; status?: string; payloadsNotEvaluated?: readonly string[]; trustRoot?: { anchored: boolean };
  headAnchor?: Pick<HeadAnchorReport, "checked" | "status"> } & Partial<SessionSealDowngradeStatus>, flags: RequiredChecks):
  { ok: false; status: typeof SEAL_CHECK_UNAVAILABLE | typeof HEAD_ANCHOR_UNAVAILABLE | typeof HEAD_ANCHOR_IDENTITY_CHANGED | typeof HEAD_ANCHOR_REANCHOR_NEEDED }
  | { ok?: never; status?: never } {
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

export function ledgerExitCode(result: { ok: boolean; trustRoot: { anchored: boolean; monitorAdmission?: IssuerAdmission };
  status?: string; payloadsNotEvaluated?: readonly string[]; headAnchor?: Pick<HeadAnchorReport, "checked" | "status"> }
  & Partial<Omit<QuarantineVerification, "status"> & SessionSealDowngradeStatus>,
  trust: TrustContext, flags: QuarantineFlags & RequiredChecks = {}): 0 | 1 | 2 | 3 {
  const quarantined = result.status === VERIFIED_WITH_QUARANTINE;
  const unavailable = result.status === SEAL_CHECK_UNAVAILABLE || result.status === HEAD_ANCHOR_UNAVAILABLE || result.status === HEAD_ANCHOR_IDENTITY_CHANGED
    || result.status === HEAD_ANCHOR_REANCHOR_NEEDED
    || sealCheckVerdict(result, flags).status !== undefined;
  if ((!result.ok && !quarantined && !unavailable) || (result.payloadsNotEvaluated?.length ?? 0) > 0) return 1;
  if (result.trustRoot.anchored) return unavailable ? 3
    : quarantined ? quarantineExitCode(result.rollbackChecked, flags) : 0;
  if (!trust.allowUnanchored || (result.trustRoot.monitorAdmission && isKeyRefused(result.trustRoot.monitorAdmission))) return 1;
  untrusted(["ledger UNANCHORED: the monitor key was read from the workspace being verified (internal consistency only)"], ["allow-unanchored"]);
  return unavailable ? 3 : 2;
}

type AgentRunExitInput = Pick<AgentRunVerification, "status" | "rollbackChecked" | "quarantinedSessions" | "ok" | "scope" | "integrityOk" | "trustRoot"
  | "erasedReferences" | "restoredAfterErasure" | "unanchoredErasureRecords" | "headAnchor">
  & { payloadsNotEvaluated?: readonly string[] } & Partial<SessionSealDowngradeStatus>;

/**
 * Acceptance applies only to an anchored, otherwise verified run with absent, erased input.
 * Quarantine, erasure, restored-after-erasure and an unavailable required check each exit 3 unless their own flag accepts it.
 */
export function agentRunExitCode(result: AgentRunExitInput, trust: TrustContext,
  flags: QuarantineFlags & Pick<TrustFlags, "acceptErasure"> & RequiredChecks = {}): 0 | 1 | 2 | 3 {
  const { status, ...proof } = result;
  if (proof.unanchoredErasureRecords?.length) return 1;
  const combined = status === VERIFIED_WITH_QUARANTINE && Boolean(proof.erasedReferences?.length || proof.restoredAfterErasure?.length);
  if (status === "verified-with-erasure" || status === "restored-after-erasure" || combined) {
    const monitor = proof.trustRoot.monitorAdmission;
    const scope = combined ? "ledger-with-quarantined-sessions" : "complete-ledger";
    if (proof.ok || !proof.integrityOk || proof.scope !== scope || (proof.quarantinedSessions !== undefined) !== combined
      || !proof.trustRoot.anchored || (monitor && isKeyRefused(monitor)) || proof.payloadsNotEvaluated?.length) return 1;
    if (sealCheckVerdict({ ...proof, ok: true }, flags).status !== undefined) return 3;
    return status === "verified-with-erasure" && flags.acceptErasure === true ? 0 : 3;
  }
  return ledgerExitCode({ ...proof, ...(status === VERIFIED_WITH_QUARANTINE ? { status } : {}),
    ok: proof.integrityOk && proof.quarantinedSessions === undefined }, trust, flags);
}

/**
 * verify all and evidence verify, after no FAIL: exit 2 when the ledger was only allowed unanchored, 1 when INCOMPLETE.
 * A skipped ledger hash chain (B1: payloads not evaluated) is 1 before --allow-unanchored can make it 2.
 */
export function verifyAllExit(out: { status?: string; rollbackChecked?: boolean; quarantinedSessions?: readonly string[];
  skippedCritical?: readonly string[]; checks: ReadonlyArray<{ id: string; status: string }> },
  trust: TrustContext, flags: QuarantineFlags = {}): void {
  const incomplete = () => {
    console.error(`INCOMPLETE: critical checks not performed: ${(out.skippedCritical ?? []).join(", ")}`);
    process.exit(1);
  };
  if (out.checks.some((check) => check.id === "ledger-hash-chain" && check.status === "SKIP")) incomplete();
  const anchored = out.checks.some((check) => check.id === "ledger-trust-root" && check.status === "PASS");
  const code = ledgerExitCode({ ok: true, trustRoot: { anchored } }, trust);
  if (code !== 0) process.exit(code);
  // A skipped critical check was never performed: withhold PASS rather than exit 0 on it (WP37).
  if (out.status === "INCOMPLETE") incomplete();
  if (out.status === SEAL_CHECK_UNAVAILABLE || out.status === HEAD_ANCHOR_UNAVAILABLE || out.status === HEAD_ANCHOR_IDENTITY_CHANGED
    || out.status === HEAD_ANCHOR_REANCHOR_NEEDED) process.exit(3);
  if (out.status === VERIFIED_WITH_QUARANTINE) {
    const quarantineCode = quarantineExitCode(out.rollbackChecked, flags);
    if (quarantineCode !== 0) process.exit(quarantineCode);
  }
  // HP-40: verified, but a required electronic signature is missing: the report's status is esign-required-missing (ok false),
  // or, beside quarantine, the row alone. The row exists only when signatures are in use.
  if (out.checks.some((check) => check.id === "esign-signatures" && check.status === "WARN")) process.exit(3);
}

/** A copy of a store anchored elsewhere on this machine (a snapshot, an unpacked backup): informational. */
function copyNote(anchor: Pick<HeadAnchorReport, "copyOf" | "copyEndsAt" | "recordedAt">): string {
  const where = anchor.copyOf === undefined ? "another path" : oneLineText(anchor.copyOf, 512);
  if (anchor.copyEndsAt === undefined || anchor.recordedAt === undefined) return `This evidence is a copy of the store anchored at ${where} on this machine.`;
  const gap = anchor.copyEndsAt - anchor.recordedAt;
  const relation = gap < 0 ? `ends ${-gap} event(s) before that store's record (an older snapshot, not a cut)` : gap === 0 ? "ends at that store's record"
    : `ends ${gap} event(s) after that store's record`;
  return `This evidence is a copy of the store anchored at ${where} on this machine; this copy ${relation}. Removal of its newest evidence is not checked here.`;
}

export function sealVerificationNotes(out: Partial<SessionSealDowngradeStatus> & { headAnchor?: Pick<HeadAnchorReport, "checked" | "status" | "otherPaths" | "copyOf" | "copyEndsAt" | "recordedAt" | "anchorLost"> }): string[] {
  const elsewhere = out.headAnchor?.otherPaths?.length
    ? [`This machine also anchored this evidence at another path (${out.headAnchor.otherPaths.map(path => oneLineText(path, 512)).join(", ")}); that record was checked too.`] : [];
  const lost = out.headAnchor?.anchorLost?.length
    ? [`The store at ${out.headAnchor.anchorLost.map(path => oneLineText(path, 512)).join(", ")} no longer holds the evidence this machine recorded there (it does not verify, or is shorter than its record), so this store is not read as a copy of it.`] : [];
  const head = [...elsewhere, ...lost, ...(out.headAnchor?.status === "identity-changed" ? [HEAD_ANCHOR_IDENTITY_CHANGED_NOTE]
    : out.headAnchor?.status === "reanchor-needed" ? [HEAD_ANCHOR_REANCHOR_NOTE]
    : out.headAnchor?.status === "copy" ? [copyNote(out.headAnchor)]
    : out.headAnchor?.checked === false ? [HEAD_ANCHOR_UNCHECKED_NOTE] : [])];
  if (out.sealDowngradeChecked === undefined || out.legacySeals === undefined) return head;
  const seals = out.legacySeals === 1 ? "seal" : "seals";
  const check = out.sealDowngradeChecked ? "the local checkpoint covers seals at or after its position"
    : "this machine has no verified seal checkpoint";
  return [`Found ${out.legacySeals} legacy ${seals}, and ${check}.`, ...head];
}

export function workspaceVerificationHeadline(out: { status: string; rollbackChecked?: boolean; headAnchor?: Pick<HeadAnchorReport, "checked" | "status"> }
  & Partial<SessionSealDowngradeStatus>): string {
  const headline = out.status === VERIFIED_WITH_QUARANTINE ? "Workspace verified with quarantined sessions." : `status: ${out.status}`;
  const notes = [out.rollbackChecked === false ? QUARANTINE_ROLLBACK_UNCHECKED : "", ...sealVerificationNotes(out)];
  return [headline, ...notes.filter(Boolean)].join("\n");
}
