import { runHashVerificationKeys } from "./runHashSignature.js";
/**
 * Verification of the evidence ledger.
 *
 * Split out of ledger.ts as part of P2.1's decomposition. Two things follow
 * from putting it here rather than beside the writers:
 *
 * The evidence chain and the configuration signatures are verified separately.
 * They used to share one error list, so a gateway config that had been edited
 * reported as "ledger integrity failed" — indistinguishable from a rewritten
 * event. One is an operational problem, the other is a breach, and collapsing
 * them devalues the alarm that matters. `VerifyResult` now carries both halves
 * as well as the conjoined verdict, so no caller gets a weaker answer than it
 * had while every caller can tell the two apart.
 *
 * Verification does not initialize trust keys, migrate the schema, or rewrite
 * evidence data. SQLite may create WAL coordination sidecars while opening a
 * read-only connection; live WAL contents must remain visible to verification.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { getPublicKeyHistory, getPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { verifyGatewayConfigSignature } from "../gateway/config.js";
import { buildRetentionProofIndex } from "../ops/retention/retentionArchive.js";
import { listAgents, verifyAgentConfigSignature, verifyFleetConfigSignature } from "../fleet/registry.js";
import { listWorkOrders, verifyWorkOrder } from "../workorders/workorderEngine.js";
import { verifyActionPolicySignature } from "../governor/actionPolicyEngine.js";
import { verifyToolsConfigSignature } from "../toolhub/toolhubValidators.js";
import { verifyReceipt } from "../receipts/receipt.js";
import { verifyEvidencePayload } from "./retentionVerification.js";
import { recomputeEventHash } from "./encryption/ledgerCipher.js";
import { openLedger, targetsDir, type Ledger, type EvidenceLedgerReader } from "./ledger.js";
import { verifySessionChains } from "./sessionVerification.js";
import { verifyOutcomeEvents } from "./outcomeVerification.js";
import { verifyAlternateBackendEvidence } from "./alternateBackendVerification.js";
import { readSessionStoreMarker } from "../persistence/openSessionEventStore.js";
import { resolveSessionOrphanDispositions, VERIFIED_WITH_QUARANTINE, type QuarantineVerification, type SessionOrphanFinding } from "../session/sessionOrphanDisposition.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { selectSqliteSealPrefix } from "../session/sqliteSessionSealVerification.js";
import { combinedSealDowngradeStatus, recordSessionSealStatus, type SessionSealDowngradeStatus } from "../session/sessionSealVerification.js";
import { captureHeadMarks, headScope, inspectSqliteHeadAnchor, inspectStoreHead, workspaceHeadAnchor, type AnchoredStoreVerifier, type HeadAnchorReport, type SqliteHeadView, type StoreHeadView } from "../session/ledgerHeadAnchor.js";
import type { EvidenceEvent } from "../types.js";
import { admitKey, type IssuerAdmission } from "../trust/admission.js";
import type { TrustContext } from "../trust/trustContext.js";
import { legacyLedgerRowKeys, operationalLedgerProblems } from "../keys/operationalLedgerReader.js";
import { failsWithoutKey, workspaceMoved, type WorkspaceMovedError } from "../keys/keyRevocations.js";
import { boundProviderKey } from "../keys/keyset.js";
import { getPurposeKeyHistory } from "../keys/signingKeys.js";
import { receiptLedgerProblems } from "../keys/receiptSqlAuthority.js";
import { GATEWAY_SESSION_STALE_AFTER_MS, type LiveLegacySession } from "./sessionLiveness.js";
import { verifyEvents, verifySessions, type AuditCollector, type LiveScope, type SessionLifecycle } from "./ledgerEventChecks.js";
import {
  checkpointComparisonErrors, checkpointsWithoutLedger, checkpointWorkspaceIdMismatch, compareLedgerWithCheckpoints, readCheckpointFilesForComparison, type CheckpointComparison
} from "./sealRefusals.js";
import { evidenceEndSentence, publicAnchorStatus } from "../transparency/anchors/anchorStatus.js";

/**
 * Default heartbeat window for the OPEN vs INTERRUPTED verdict on an unsealed,
 * unclosed agent session without a completed signed handoff. 60s: long enough
 * that a slow turn is not misread as a crash, short enough to surface a stale tail. A
 * caller can override it per verification via LedgerVerifyOptions.
 */
export const SESSION_STALE_AFTER_MS = 60_000;

export interface VerifyResult extends Partial<QuarantineVerification>, Partial<SessionSealDowngradeStatus> {
  /** Everything below, conjoined. Unchanged: no caller gets a weaker verdict. */
  ok: boolean;
  /** Every error, in one list. Unchanged: no caller loses information. */
  errors: string[];
  /**
   * The evidence chain alone: hash linkage and signatures over events,
   * sessions, runs and outcome events.
   *
   * Kept apart from `governance` because the two answer different questions. A
   * misconfigured gateway and a rewritten event both used to surface as
   * "ledger integrity failed", which reads as tampering. One is an operational
   * problem; the other is a breach. Reporting them as the same thing devalues
   * the alarm that matters.
   */
  chain: { ok: boolean; errors: string[] };
  /**
   * Configuration and governance signatures: targets, fleet, action policy,
   * gateway config. A failure here means a config is unsigned or was edited,
   * not that recorded evidence was altered. In a moved folder (`movedFrom`)
   * no key works: the first error says that, and each setting that differs from
   * the fingerprint in its .sig file has its own error after it.
   */
  governance: { ok: boolean; errors: string[] };
  /** The workspace name the folder's own signed key list gives, when the path gives another one: it was moved or renamed. */
  movedFrom?: string;
  /** The move is the only finding: `recordsHoldInMovedFolder`, and no signed setting differs from the fingerprint in its .sig file. */
  onlyMoved?: true;
  /**
   * What the verdict above actually rests on.
   *
   * `anchored` is false when no expected fingerprint was supplied, which means
   * the run proved internal consistency and nothing about authorship. Reporting
   * a bare "PASSED" for that case overstates it, so the flag is part of the
   * result rather than a detail of the CLI.
   */
  trustRoot: {
    anchored: boolean;
    monitorFingerprint: string | null;
    expectedFingerprint: string | null;
    /** With a trust context: the monitor key's ledger-row admission (a distrusted or revoked key is a failure, not UNANCHORED). */
    monitorAdmission?: IssuerAdmission;
  };
  /**
   * Per-session lifecycle verdicts for agent sessions — those whose events carry
   * a SessionEnvelope, or that opened with a `session/open` event.
   *
   * Openness is derived from the ABSENCE of a chained, signed `session/close`
   * event, not from a nullable seal column, so it cannot be manufactured by
   * NULLing a field. RELEASED identifies a verified explicit handoff with no unsealed turn.
   * OPEN and INTERRUPTED are surfaced here rather than pushed to
   * `chain.errors`: a running or crashed agent must not make its own workspace
   * fail verification, yet an interrupted session must never be laundered into a
   * clean seal — the two are reported distinctly. Legacy (non-agent) sessions
   * must carry a valid row seal unless they are live (`liveLegacy`).
   */
  sessions: {
    /** Unclosed agent sessions without an accepted handoff, within the staleness window. Not an error. */
    open: readonly string[];
    /** Verified terminal signed handoff with a released owner and no unsealed turn; remains resumable regardless of age. */
    released: readonly string[];
    /** Agent sessions with no `session/close` without an accepted handoff whose last event is older than the staleness window. */
    interrupted: readonly string[];
    /** Agent sessions closed by a `session/close` event and carrying a valid row seal. */
    closed: readonly string[];
    /**
     * Unended, unsealed legacy (non-agent) sessions whose last signed event is within `legacyStaleAfterMs` of `now`: a
     * running writer's own session (the gateway's, an in-flight bridge request, a tool run). Not an error; nothing is
     * claimed about how it ends. Any other unended or unsealed legacy session is a `chain` error (missing seal), and so
     * is every unsealed legacy session when any row failed verification. `lastSignedTs` is the last signed event's
     * time, or null for a session with no signed event yet (open only briefly after its unsigned recorded start).
     */
    liveLegacy: readonly LiveLegacySession[];
    orphans?: readonly SessionOrphanFinding[];
    orphanWarnings?: readonly string[];
  };
  /**
   * P2-09: encrypted inline payloads this verifier could not check because the ledger key was out of reach (provider
   * unreachable or vault locked), and with blobKeyOptional encrypted blobs whose key a locked vault holds. Not errors,
   * and not verified: the chain over their ciphertext was still checked, so a caller must never report them as a pass.
   */
  payloadsNotEvaluated?: readonly string[];
  /** With options.auditTypes: each requested audit type found among the verified rows, with the meta subjectId (else agentId) of its rows. */
  audits?: ReadonlyMap<string, ReadonlySet<string>>;
  /** With options.auditTypes: the requested audit type of the ledger's first row, when that row is one. */
  firstAudit?: string;
  /** With options.headAnchor: whether the store still holds the head this machine recorded (ledgerHeadAnchor.ts). */
  headAnchor?: HeadAnchorReport;
  /**
   * Sentences about the signed ledger checkpoints that a verify command prints. Absent in a workspace with no checkpoint.
   * A session log kept outside the SQLite ledger is named here as not compared, so it never reads as checked.
   */
  checkpointNotes?: string[];
}

/** P0-09 step 9: what a ledger verdict says when no pinned monitor key anchors it. */
// CLI-11: nothing failed on a healthy workspace; the verdict is withheld because the key is not anchored, and says so.
export const LEDGER_UNANCHORED_MESSAGE = "Ledger verification NOT ANCHORED (UNANCHORED): the records are internally consistent, but they were checked " +
  "against the monitor key stored in this workspace, which anyone able to rewrite the records could also replace. " +
  "Pin it with --expect-monitor, AMC_EXPECTED_MONITOR_FINGERPRINT or a trust list, using a fingerprint recorded outside this workspace.";

export interface LedgerVerifyOptions {
  externallyAuthenticatedPayloads?: ReadonlyMap<string, string>;
  /**
   * SHA-256 of the monitor public key PEM this workspace is expected to use.
   *
   * Without it, verification is not adversarial. Every signature is checked
   * against `.amc/keys/monitor_ed25519.pub`, which lives inside the workspace,
   * so anyone who can rewrite the evidence can also replace the key it is
   * checked against and re-sign everything. Demonstrated, not theorised: doing
   * exactly that yields chain.ok = true with no errors.
   *
   * The fingerprint therefore has to come from outside the workspace — an
   * operator's records, a deployment manifest, a notary — or the verdict says
   * only "these bytes are internally consistent".
   */
  expectedMonitorFingerprint?: string;
  /**
   * How long an agent session may go without a new event before an unsealed,
   * unclosed session without an accepted handoff is judged INTERRUPTED rather
   * than OPEN. Defaults to SESSION_STALE_AFTER_MS. Exposed so a caller — or a test — can pin the window
   * instead of depending on wall-clock timing.
   */
  sessionStaleAfterMs?: number;
  /** The verification instant for legacy-session liveness only (a copy is verified as of its signed time); default Date.now(). */
  now?: number;
  /** The liveness window for unsealed legacy sessions; default GATEWAY_SESSION_STALE_AFTER_MS. */
  legacyStaleAfterMs?: number;
  /** P0-09: when given, trustRoot.anchored means the monitor key is admitted for ledger-row by this context. */
  trust?: TrustContext;
  /** Audit types to report (result.audits), read from the very rows this verification checked, never a second read. */
  auditTypes?: readonly string[];
  /** Capture machine-local marks before the first read of the SQLite snapshot. */
  beforeSnapshot?: (ledger: Ledger) => void;
  /** Runs on the verified read-only handle after its checks, before it closes, so a caller's own reads see the rows verified. */
  onVerifiedLedger?: (ledger: Ledger) => void;
  /**
   * B1: an encrypted blob payload whose vaulted key a locked vault holds is listed in payloadsNotEvaluated instead of
   * failing (verifyEvidencePayload). Only for a caller that reports payloadsNotEvaluated as not verified (the CLI verify
   * commands); every other caller still fails such a row. "closed" lists every payload file without opening it.
   */
  blobKeyOptional?: boolean | "closed";
  /** Workspace-facing verdict that reports a signed acknowledgment of missing lifecycle evidence. */
  sessionQuarantine?: boolean;
  /** Selected verification must reject a quarantined subject regardless of the workspace verdict. */
  targetSessionId?: string;
  /** Native resume preflight only. Unrelated lifecycle omissions cannot become writer or seal authority. */
  isolateSessionOrphans?: boolean;
  /** Verify commands only: compare with this machine's head mark; a store that no longer holds it fails. Readers and writers never set it. */
  headAnchor?: boolean;
  /**
   * False switches off the comparison of the ledger with its own signed checkpoints (sealRefusals.ts), which otherwise
   * fails a ledger that contradicts them. Only for a caller that verifies an exported copy made without checkpoint
   * files, that runs the comparison itself, or that is a writer's preflight (recording must go on after an incident).
   * A continuation scope compares only when this is true: a reader of that scope gives a verdict, a writer does not.
   */
  checkpointComparison?: boolean;
}


export function verifyEvidenceEventIntegrity(input: {
  ledger: EvidenceLedgerReader;
  eventId: string;
  requireReceipt?: boolean;
  requireSealedSession?: boolean;
  trust?: TrustContext;
  /** WP35c: an encrypted blob payload whose key is out of reach is listed as not evaluated (verifyEvidencePayload). */
  blobKeyOptional?: boolean;
}): VerifyResult {
  const errors: string[] = [];
  const event = input.ledger.db.prepare(
    "SELECT rowid AS row_id, * FROM evidence_events WHERE id = ? LIMIT 1"
  ).get(input.eventId) as (EvidenceEvent & { row_id: number }) | undefined;
  if (!event) {
    return chainOnlyResult([`Missing evidence event ${input.eventId}`]);
  }

  const monitorKeys = legacyLedgerRowKeys(input.ledger.workspace);
  errors.push(...operationalLedgerProblems(input.ledger.workspace, input.ledger, input.trust));
  errors.push(...receiptLedgerProblems(input.ledger, input.trust));
  const retentionProofs = event.archived === 1 || event.payload_pruned === 1
    ? buildRetentionProofIndex(input.ledger.workspace)
    : undefined;
  if (retentionProofs && !retentionProofs.ok) errors.push(...retentionProofs.errors);
  const notEvaluated: string[] = [];
  verifyEvidencePayload(event, input.ledger.workspace, errors, undefined, retentionProofs, notEvaluated, input.blobKeyOptional);
  const sealPrefix = input.requireSealedSession ? selectSqliteSealPrefix(input.ledger, event) : undefined;
  const prefix = input.ledger.db.prepare(
    "SELECT * FROM evidence_events WHERE rowid <= ? ORDER BY rowid ASC"
  ).all(sealPrefix?.lastRowId ?? event.row_id) as EvidenceEvent[];
  let previousHash = "GENESIS";
  for (const prefixEvent of prefix) {
    if (prefixEvent.prev_event_hash !== previousHash) {
      errors.push(`Event ${prefixEvent.id} previous hash mismatch`);
    }
    const recalculated = recomputeEventHash(input.ledger.workspace, prefixEvent, errors);
    if (recalculated !== prefixEvent.event_hash) errors.push(`Event ${prefixEvent.id} event_hash mismatch`);
    if (!verifyHexDigestAny(prefixEvent.event_hash, prefixEvent.writer_sig, monitorKeys)) {
      errors.push(`Event ${prefixEvent.id} writer signature invalid`);
    }
    previousHash = prefixEvent.event_hash;
  }

  let meta: Record<string, unknown> | null = null;
  try {
    meta = JSON.parse(event.meta_json) as Record<string, unknown>;
  } catch {
    errors.push(`Event ${event.id} metadata is invalid JSON`);
  }
  const receipt = typeof meta?.receipt === "string" && meta.receipt.length > 0 ? meta.receipt : null;
  if (!receipt) {
    if (input.requireReceipt) errors.push(`Event ${event.id} receipt missing`);
  } else {
    const verified = verifyReceipt(receipt, getPurposeKeyHistory(input.ledger.workspace, "receipt"));
    if (!verified.ok || !verified.payload) {
      errors.push(`Event ${event.id} receipt verification failed`);
    } else {
      if (verified.payload.event_hash !== event.event_hash) errors.push(`Event ${event.id} receipt event_hash mismatch`);
      if (verified.payload.session_id !== event.session_id) errors.push(`Event ${event.id} receipt session mismatch`);
      const expectedBodySha = typeof meta?.bodySha256 === "string" && meta.bodySha256.length === 64
        ? meta.bodySha256
        : event.payload_sha256;
      if (verified.payload.body_sha256 !== expectedBodySha) errors.push(`Event ${event.id} receipt body_sha256 mismatch`);
      if (typeof meta?.receipt_id !== "string" || meta.receipt_id !== verified.payload.receipt_id) {
        errors.push(`Event ${event.id} receipt_id mismatch`);
      }
    }
    if (typeof meta?.receipt_sha256 !== "string" || sha256Hex(Buffer.from(receipt, "utf8")) !== meta.receipt_sha256) {
      errors.push(`Event ${event.id} receipt_sha256 mismatch`);
    }
  }

  const sealStatus = sealPrefix?.verify(prefix, monitorKeys, errors);
  return { ...chainOnlyResult(errors), ...sealStatus, ...(notEvaluated.length ? { payloadsNotEvaluated: notEvaluated } : {}) };
}

/**
 * A verdict from a check that only inspects the evidence chain.
 *
 * Its governance half is vacuously clean because it examined no configuration —
 * which is different from having examined it and found it sound, and callers
 * that need the latter run verifyLedgerIntegrity.
 */
function chainOnlyResult(errors: string[]): VerifyResult {
  return {
    ok: errors.length === 0,
    errors,
    chain: { ok: errors.length === 0, errors },
    governance: { ok: true, errors: [] },
    // Unanchored: this check inspected rows, not the key they were signed with.
    trustRoot: { anchored: false, monitorFingerprint: null, expectedFingerprint: null },
    // This check inspects a single event, not the whole session population, so it
    // makes no lifecycle claim about any session.
    sessions: { open: [], released: [], interrupted: [], closed: [], liveLegacy: [] }
  };
}

export function verifyRuns(ledger: Ledger, workspace: string, errors: string[]): void {
  const auditorKeys = runHashVerificationKeys(workspace);
  const runs = ledger.getAllRuns();
  for (const run of runs) {
    if (!verifyHexDigestAny(run.report_json_sha256, run.run_seal_sig, auditorKeys)) {
      errors.push(`Run ${run.run_id} seal signature invalid`);
    }
  }

  const assuranceRuns = ledger.getAllAssuranceRuns();
  for (const run of assuranceRuns) {
    if (!verifyHexDigestAny(run.report_json_sha256, run.run_seal_sig, auditorKeys)) {
      errors.push(`Assurance run ${run.assurance_run_id} seal signature invalid`);
    }
  }
}

function verifyTargets(workspace: string, errors: string[]): void {
  const auditorKeys = getPublicKeyHistory(workspace, "auditor");
  const dir = targetsDir(workspace);
  if (!pathExists(dir)) {
    return;
  }

  const files = readdirSync(dir).filter((f) => f.endsWith(".target.json"));

  for (const file of files) {
    const full = join(dir, file);
    const raw = readFileSync(full, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const signature = String(parsed.signature ?? "");
    const clone = { ...parsed };
    delete clone.signature;
    const digest = sha256Hex(canonicalize(clone));

    if (!verifyHexDigestAny(digest, signature, auditorKeys)) {
      errors.push(`Target profile signature invalid: ${file}`);
    }
  }
}

function verifySettings(workspace: string, errors: string[], moved: boolean): void {
  const failed = (checked: { valid: boolean; signatureExists: boolean; reason: string | null }): boolean =>
    !checked.valid && (!moved || failsWithoutKey(checked));
  const fleetSig = verifyFleetConfigSignature(workspace);
  if (fleetSig.signatureExists && failed(fleetSig)) {
    errors.push(`Fleet config signature invalid: ${fleetSig.reason ?? "unknown reason"}`);
  }

  const actionPolicySig = verifyActionPolicySignature(workspace);
  if (actionPolicySig.signatureExists && failed(actionPolicySig)) {
    errors.push(`Action policy signature invalid: ${actionPolicySig.reason ?? "unknown reason"}`);
  }

  const toolsSig = verifyToolsConfigSignature(workspace);
  if (toolsSig.signatureExists && failed(toolsSig)) {
    errors.push(`Tools config signature invalid: ${toolsSig.reason ?? "unknown reason"}`);
  }

  const agents = listAgents(workspace);
  for (const agent of agents) {
    if (!agent.hasConfig) {
      continue;
    }
    const sig = verifyAgentConfigSignature(workspace, agent.id);
    if (failed(sig)) {
      errors.push(`Agent config signature invalid for ${agent.id}: ${sig.reason ?? "unknown reason"}`);
    }

    for (const row of listWorkOrders({ workspace, agentId: agent.id })) {
      const verify = verifyWorkOrder({ workspace, agentId: agent.id, workOrderId: row.workOrderId });
      if (failed(verify)) {
        errors.push(`Work order signature invalid for ${agent.id}/${row.workOrderId}: ${verify.reason ?? "unknown reason"}`);
      }
    }
  }

  const gatewaySig = verifyGatewayConfigSignature(workspace);
  if (gatewaySig.signatureExists && failed(gatewaySig)) {
    errors.push(`Gateway config signature invalid: ${gatewaySig.reason ?? "unknown reason"}`);
  }
}

/** The folder was moved and no record failed its check: the chain's only error, if any, is that its signed checkpoints name the old place. */
export function recordsHoldInMovedFolder(result: { movedFrom?: string; chain: { errors: readonly string[] } }): boolean {
  const { movedFrom } = result;
  return movedFrom !== undefined && result.chain.errors.every(error => error === checkpointWorkspaceIdMismatch(movedFrom));
}

/**
 * Synchronous, and deliberately so.
 *
 * This was declared `async` while its body awaited nothing — every read is a
 * better-sqlite3 call or a `readFileSync`. The Promise bought no concurrency and
 * cost callers their own colour: anything wanting to verify a ledger had to
 * become async too, which is how `exportSessionAnchorProof` acquired an async
 * signature and ~20 call sites acquired an `await`, for a function that never
 * yielded.
 *
 * Existing `await verifyLedgerIntegrity(...)` call sites keep working unchanged:
 * awaiting a non-thenable is legal and still queues a microtask, so ordering is
 * preserved. They are now redundant rather than wrong, and can go one at a time.
 */
export function verifyLedgerIntegrity(
  workspacePath: string,
  options: LedgerVerifyOptions = {}
): VerifyResult {
  return verifyLedger(workspacePath, options);
}

/** Verify the bytes and keys in staging against the history of their final path, before publication. */
export function verifyLedgerForRestore(stage: string, destination: string,
  options: Pick<LedgerVerifyOptions, "now" | "trust" | "blobKeyOptional" | "sessionQuarantine" | "legacyStaleAfterMs">): VerifyResult {
  return verifyLedger(stage, { ...options, headAnchor: true }, undefined, destination);
}

/**
 * Verifies the store at another path this machine anchored the same evidence at (ledgerHeadAnchor.ts anchoredElsewhere),
 * pinned to the identity recorded for that path and under the caller's trust. Each path is verified once per verifier,
 * so one command pays for one full verification of each original it compares with, never one per check.
 */
export function anchoredStoreVerifier(trust?: TrustContext, asOf?: number): AnchoredStoreVerifier {
  const seen = new Map<string, boolean>();
  return (path, identity) => {
    const key = `${identity}\0${path}`;
    let verified = seen.get(key);
    if (verified === undefined) {
      // The head record's own check of a store at another path, used by writers' preflights too: no checkpoint comparison.
      // The record names a folder's real place. A workspace made through a link has the link's name, so there the name
      // alone differs (`onlyMoved`): its rows, seals and key verified, and it is still this store.
      // A restore judges its open sessions at the backup's time, and at the present: it may have gone on since.
      try {
        verified = [...new Set([asOf, undefined])].some(now => {
          const read = verifyLedger(path, { expectedMonitorFingerprint: identity, checkpointComparison: false,
            ...(now === undefined ? {} : { now }), ...(trust ? { trust } : {}) });
          return read.ok || read.onlyMoved === true;
        });
      } catch { verified = false; }
      seen.set(key, verified);
    }
    return verified;
  };
}

/** A verified recorded prefix for native takeover, never a complete-ledger verdict.
 * Live legacy sessions (sessionLiveness.ts) are named in incompleteLegacySessions;
 * every recorded row and every present seal is checked. The native caller must
 * separately enforce the selected opening/owner and atomically claim its verified exact head.
 */
export function verifyNativeSessionContinuation(workspacePath: string, targetSessionId: string, options: LedgerVerifyOptions = {}): {
  scope: "verified-prefix"; targetSessionId: string; chain: VerifyResult["chain"];
  trustRoot: VerifyResult["trustRoot"]; sessions: VerifyResult["sessions"]; incompleteLegacySessions: readonly string[]; headAnchor?: HeadAnchorReport;
} {
  const result = verifyLedger(workspacePath, options, { targetSessionId });
  return { scope: "verified-prefix", targetSessionId, chain: result.chain, trustRoot: result.trustRoot, sessions: result.sessions,
    incompleteLegacySessions: result.sessions.liveLegacy.map((session) => session.sessionId), ...(result.headAnchor ? { headAnchor: result.headAnchor } : {}) };
}

/** Validate the existing prefix before opening a new native SQLite session. */
export function verifyNativeSessionStart(workspacePath: string, options: LedgerVerifyOptions = {}): Pick<VerifyResult, "chain" | "sessions"> {
  const { chain, sessions } = verifyLedger(workspacePath, { ...options, isolateSessionOrphans: true }, {});
  return { chain, sessions };
}

function verifyLedger(workspacePath: string, options: LedgerVerifyOptions, continuation?: LiveScope, destination = workspacePath): VerifyResult {
  let ledger: Ledger | null = null;
  const chainErrors: string[] = [];
  const payloadsNotEvaluated: string[] = [];
  const governanceErrors: string[] = [];
  let moved: WorkspaceMovedError | null = null;
  const staleAfterMs = options.sessionStaleAfterMs ?? SESSION_STALE_AFTER_MS;
  const liveness = { now: options.now ?? Date.now(), legacyStaleAfterMs: options.legacyStaleAfterMs ?? GATEWAY_SESSION_STALE_AFTER_MS };
  let sessionLifecycle: SessionLifecycle = { open: [], released: [], interrupted: [], closed: [], liveLegacy: [] };
  const audits: AuditCollector | undefined = options.auditTypes ? { wanted: new Set(options.auditTypes), found: new Map() } : undefined;
  let auditsRead = false;
  let alternateSealStatus: SessionSealDowngradeStatus | undefined;
  let marker: ReturnType<typeof readSessionStoreMarker> = null;
  // A continuation or start preflight verifies a prefix for a writer and compares checkpoints only when a reader asks.
  const compareCheckpoints = options.checkpointComparison ?? continuation === undefined;
  const checkpointNotes: string[] = [];
  let checkpoints: CheckpointComparison | undefined;
  // An explicit monitor pin wins over the environment. Normalize both to lowercase hex.
  const expectedFingerprint =
    (options.expectedMonitorFingerprint ?? process.env["AMC_EXPECTED_MONITOR_FINGERPRINT"])?.trim().toLowerCase() || null;
  let monitorFingerprint: string | null = null;
  let monitorPem: string | null = null;
  try {
    monitorPem = boundProviderKey(workspacePath, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(workspacePath, "monitor");
    monitorFingerprint = sha256Hex(Buffer.from(monitorPem, "utf8"));
  } catch {
    // No monitor key at all. verifyEvents reports the consequences per event;
    // recording null here keeps the trust-root verdict honest rather than
    // claiming a match against a key that is absent.
    monitorFingerprint = null;
  }
  if (expectedFingerprint) {
    if (!monitorFingerprint) {
      chainErrors.push("trust root: no monitor public key present to compare against the expected fingerprint");
    } else if (monitorFingerprint !== expectedFingerprint) {
      chainErrors.push(
        `trust root: monitor key fingerprint ${monitorFingerprint.slice(0, 16)}… does not match the expected ` +
          `${expectedFingerprint.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`
      );
    }
  }
  // Head marks, keyed by the identity the store authenticates under, are read before any store and drive the comparison.
  // During a restore both copies use the same signed instant for open sessions. All head marks are current.
  const marks = options.headAnchor === true ? captureHeadMarks(destination, monitorFingerprint,
    anchoredStoreVerifier(options.trust, destination === workspacePath ? undefined : options.now), workspacePath) : undefined;
  const anchorSeen: { sqlite?: SqliteHeadView; jsonl?: StoreHeadView } = {};
  // Verify alternate stores separately; the SQLite operations table cannot vouch for their session rows.
  try {
    marker = readSessionStoreMarker(workspacePath);
    const jsonlBackend = marker === "jsonl" || marker === "postgres"; // session rows live outside evidence_events
    if (pathExists(join(workspacePath, ".amc", "evidence.sqlite"))) {
      ledger = openLedger(workspacePath, { readonly: true });
    } else if (!jsonlBackend) {
      chainErrors.push("Evidence ledger is missing; verification does not initialize a workspace");
    }
    if (continuation && (!ledger || jsonlBackend)) {
      chainErrors.push("Native continuation requires the SQLite native session store");
    }
    let alternate: ReturnType<typeof resolveSessionOrphanDispositions> = { findings: [], warnings: [], rollbackChecked: false };
    chainErrors.push(...verifyAlternateBackendEvidence(workspacePath, expectedFingerprint, options.trust, liveness,
      options.sessionQuarantine ? result => { alternate = result; } : undefined, status => { alternateSealStatus = status; },
      marks ? history => { anchorSeen.jsonl = inspectStoreHead(marks, "jsonl", history); } : undefined,
      options.blobKeyOptional === "closed" ? payloadsNotEvaluated : undefined));
    if (ledger) {
      const scope = jsonlBackend ? undefined : continuation && options.isolateSessionOrphans ? "continuation" : options.sessionQuarantine ? "workspace" : undefined;
      const selected = ledger;
      // Read before the snapshot's first read, so a checkpoint written meanwhile is not read as removed rows.
      const checkpointFiles = compareCheckpoints ? readCheckpointFilesForComparison(workspacePath, options.trust) : undefined;
      options.beforeSnapshot?.(selected);
      const verifySnapshot = () => {
        chainErrors.push(...operationalLedgerProblems(workspacePath, selected, options.trust));
        chainErrors.push(...receiptLedgerProblems(selected, options.trust));
        verifyEvents(selected.getAllEvents(), workspacePath, chainErrors, options.externallyAuthenticatedPayloads, payloadsNotEvaluated, audits, options.blobKeyOptional);
        auditsRead = audits !== undefined;
        verifySessionChains(selected, chainErrors, { trust: options.trust, externallyAuthenticatedPayloads: options.externallyAuthenticatedPayloads, blobKeyOptional: options.blobKeyOptional });
        sessionLifecycle = verifySessions({ workspace: workspacePath, events: selected.getAllEvents(), sessions: selected.getAllSessions() }, chainErrors, staleAfterMs, liveness, continuation, scope);
        verifyRuns(selected, workspacePath, chainErrors);
        verifyOutcomeEvents(selected, workspacePath, chainErrors);
        if (checkpointFiles) checkpoints = compareLedgerWithCheckpoints(workspacePath, selected.db, options.trust, checkpointFiles);
        if (checkpoints) chainErrors.push(...checkpointComparisonErrors(checkpoints));
        if (marks) anchorSeen.sqlite = inspectSqliteHeadAnchor(workspacePath, monitorFingerprint, marks, selected.db, headScope(destination));
        options.onVerifiedLedger?.(selected);
      };
      if (selected.db.inTransaction) verifySnapshot(); else selected.db.transaction(verifySnapshot)();
    }
    if (compareCheckpoints && jsonlBackend && !ledger) chainErrors.push(...checkpointsWithoutLedger(workspacePath));
    if (compareCheckpoints && jsonlBackend && ledger && checkpointsWithoutLedger(workspacePath).length > 0) {
      checkpointNotes.push(`Signed ledger checkpoints commit to the SQLite evidence ledger only; the ${marker === "postgres" ? "PostgreSQL session store" : "JSONL session log"} was not compared with them.`);
    }
    if (alternate.findings.length) sessionLifecycle.orphans = alternate.findings;
    if (jsonlBackend) sessionLifecycle.rollbackChecked = alternate.rollbackChecked;
    if (alternate.warnings.length) sessionLifecycle.orphanWarnings = alternate.warnings;
    if (ledger || jsonlBackend) {
      moved = workspaceMoved(workspacePath);
      if (moved) governanceErrors.push(moved.message);
      try {
        if (!moved) verifyTargets(workspacePath, governanceErrors); // a target profile carries a signature and no fingerprint
        verifySettings(workspacePath, governanceErrors, moved !== null);
      } catch (error) {
        governanceErrors.push(`Governance verification could not complete: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  } catch {
    chainErrors.push("Evidence verification could not complete: unreadable or unauthenticated evidence");
  } finally {
    ledger?.close();
  }

  const headAnchor = marks ? workspaceHeadAnchor(marker, marks, anchorSeen) : undefined;
  // A verify command on a machine with no head record says how far the end is proven, for a ledger that agrees with its
  // checkpoints; where the head record was checked its wording stays alone. The anchor is read after the handle closed.
  const newest = checkpoints?.unverifiable === undefined && checkpoints?.problems.length === 0 ? checkpoints.newest : undefined;
  if (headAnchor?.report.checked === false && options.trust && newest?.head) {
    checkpointNotes.push(evidenceEndSentence(publicAnchorStatus(workspacePath, options.trust), { sequence: newest.sequence, position: newest.head.position, total: newest.head.total }));
  }
  chainErrors.push(...headAnchor?.problems ?? []);
  const { rollbackChecked, sealStatus: sqliteSealStatus, ...sessions } = sessionLifecycle;
  const sealStatus = combinedSealDowngradeStatus(sqliteSealStatus, alternateSealStatus)
    ?? { sealDowngradeChecked: false, legacySeals: 0 };
  recordSessionSealStatus(workspacePath, options.targetSessionId ?? continuation?.targetSessionId, sealStatus);
  const quarantined = sessions.orphans?.filter(finding => finding.disposition === "quarantined") ?? [];
  const subject = quarantined.find(finding => finding.sessionId === options.targetSessionId);
  if (subject) chainErrors.push(`Session ${oneLineText(subject.sessionId)} is quarantined because ${subject.reason}.`);
  const errors = [...chainErrors, ...governanceErrors];
  const chain = { ok: chainErrors.length === 0, errors: chainErrors };
  const movedFrom = moved?.movedFrom;
  const onlyMoved = governanceErrors.length === 1 && recordsHoldInMovedFolder({ movedFrom, chain });
  const monitorAdmission = options.trust
    ? admitKey({ publicKeyPem: monitorPem, purpose: "ledger-row", signature: "ledger monitor key", context: options.trust })
    : undefined;
  return {
    ok: errors.length === 0 && quarantined.length === 0,
    ...sealStatus,
    ...(quarantined.length ? { quarantinedSessions: quarantined.map(finding => finding.sessionId), rollbackChecked: rollbackChecked === true } : {}),
    ...(errors.length === 0 && payloadsNotEvaluated.length === 0 && quarantined.length ? { status: VERIFIED_WITH_QUARANTINE } : {}),
    errors,
    chain,
    governance: { ok: governanceErrors.length === 0, errors: governanceErrors },
    ...(movedFrom === undefined ? {} : { movedFrom, ...(onlyMoved ? { onlyMoved } : {}) }),
    trustRoot: {
      anchored: monitorAdmission
        ? monitorAdmission.status === "admitted" && monitorAdmission.source !== "workspace-self"
        : Boolean(expectedFingerprint) && monitorFingerprint === expectedFingerprint,
      monitorFingerprint,
      expectedFingerprint,
      ...(monitorAdmission ? { monitorAdmission } : {})
    },
    sessions,
    ...(payloadsNotEvaluated.length ? { payloadsNotEvaluated } : {}),
    ...(headAnchor ? { headAnchor: headAnchor.report } : {}),
    ...(checkpointNotes.length ? { checkpointNotes } : {}),
    ...(auditsRead && audits ? { audits: audits.found, ...(audits.first ? { firstAudit: audits.first } : {}) } : {})
  };
}
