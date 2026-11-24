/**
 * Backend-independent verification of stored session events.
 *
 * `verifyLedgerIntegrity` is and remains the authority for a SQLite workspace:
 * nothing here replaces it, weakens it, or is called by it. It cannot be reused
 * as the seam's oracle because every one of its checks is typed on the concrete
 * `Ledger` and reaches `ledger.db`/`ledger.getAllEvents()` — which is exactly
 * why a JSONL workspace gets no coverage from it today. This module is the
 * missing half: the same rules, expressed over a row array, so a store of ANY
 * backend can be held to them.
 *
 * The checks are deliberately written against the same shared helpers the
 * writer uses (`canonicalMetadataForHash`, `verifyHexDigestAny`,
 * `loadBlobPlaintext`) and emit the same error strings as
 * `ledgerVerification.ts` where they overlap, so a divergence between the two
 * shows up as a differing message rather than as a quietly missing rule. The
 * conformance suite runs both over the SQLite backend and requires them to
 * agree.
 *
 * Two rules here have no counterpart in ledgerVerification, because SQLite gave
 * them away for free and a file does not:
 *
 *  - duplicate event ids (`id TEXT PRIMARY KEY`);
 *  - a sealed session whose recorded final hash is not its last event's hash
 *    (the SQLite seal is written by the same statement that reads the tail).
 */
import type { EvidenceEvent, SessionRecord } from "../types.js";
import { canonicalMetadataForHash } from "../ledger/eventHash.js";
import { getPublicKeyPem, getSigningPublicKeyPem, verifyHexDigestAny } from "../crypto/keys.js";
import { admitSessionEnvelope, SESSION_GENESIS } from "../session/sessionTypes.js";
import { loadBlobPlaintext } from "../storage/blobs/blobStore.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { join } from "node:path";
import { validateSurfaceCompactions } from "../session/surfaceCompaction.js";
import { overflowRetryProblems } from "../session/overflowRetryRule.js";
import { routeFailoverProblems } from "../session/routeFailoverRule.js";
import { legacyLedgerRowKeys, operationalSessionProblems } from "../keys/operationalLedgerReader.js";
import { boundProviderKey, keysetAnchoring } from "../keys/keyset.js";
import { verifySessionRecords } from "./sessionRecordVerification.js";
import { admitKey } from "../trust/admission.js";
import type { TrustContext } from "../trust/trustContext.js";
import { monitorPinFromEnv } from "../trust/monitorPinEnv.js";

const GLOBAL_GENESIS = "GENESIS";

export interface StoredSessionVerifyOptions {
  readonly trust?: TrustContext;
  /**
   * SHA-256 of the monitor public key PEM this workspace is expected to use.
   *
   * Without it the verdict says only "these bytes are internally consistent":
   * an attacker with workspace write access can replace the public key the
   * signatures are checked against and re-sign everything. Same rule, same
   * environment variable, and the same fail-closed behaviour as
   * `verifyLedgerIntegrity` — a second verifier that quietly dropped the anchor
   * would be a way around ADR-0007.
   */
  readonly expectedMonitorFingerprint?: string | null;
  /** Session lifecycle rows, when the caller can supply them. */
  readonly sessionRecords?: readonly SessionRecord[];
  /** Bounded local evidence snapshots cannot admit foreign history or reread delegated streams. */
  readonly localAuthorityOnly?: true;
}

export interface StoredSessionTrustRoot {
  readonly anchored: boolean;
  readonly monitorFingerprint: string | null;
  readonly expectedFingerprint: string | null;
}

export interface StoredSessionVerifyResult {
  readonly ok: boolean;
  readonly errors: readonly string[];
  readonly trustRoot: StoredSessionTrustRoot;
  readonly localRowKeys?: readonly string[];
}

/**
 * The ADR-0007 anchor, exported so a second reader of this evidence cannot
 * accidentally omit it.
 *
 * Any path that hands back bytes on the strength of a signature has to answer
 * "whose signature?", and the answer is only meaningful against a pinned
 * monitor fingerprint — an attacker with workspace write can otherwise replace
 * the public key and re-sign. Spill retrieval (src/session/spill) is exactly
 * such a path, so it calls this rather than growing a second, subtly different
 * version of the same check.
 */
export function verifyMonitorTrustRoot(
  workspace: string,
  expected: string | null,
  errors: string[], trust?: TrustContext
): StoredSessionTrustRoot {
  const expectedFingerprint = expected === null ? null : expected.toLowerCase();
  let monitorFingerprint: string | null = null;
  let rootPem: string | null = null;
  // Unknown binding state stays strict; only a positively unbound local key may retain integrity without a pin.
  let providerBound = true;
  try {
    const binding = boundProviderKey(workspace, "ledger-row");
    providerBound = binding !== null;
    rootPem = binding?.publicKeyPem ?? getPublicKeyPem(workspace, "monitor");
    monitorFingerprint = sha256Hex(Buffer.from(rootPem, "utf8"));
  } catch {
    // No monitor key at all. The per-event signature checks below report the
    // consequences; recording null keeps this verdict honest rather than
    // claiming a match against a key that is absent.
    monitorFingerprint = null;
  }
  const pinMatches = expectedFingerprint !== null && monitorFingerprint !== null && monitorFingerprint === expectedFingerprint;
  if (expectedFingerprint) {
    if (!monitorFingerprint) {
      errors.push("trust root: no monitor public key present to compare against the expected fingerprint");
    } else if (!pinMatches) {
      errors.push(
        `trust root: monitor key fingerprint ${monitorFingerprint.slice(0, 16)}… does not match the expected ` +
          `${expectedFingerprint.slice(0, 16)}… — the evidence may have been re-signed with a substituted key`
      );
    }
  }
  const admission = trust ? admitKey({ publicKeyPem: rootPem,
    purpose: "ledger-row", signature: "session ledger root", context: trust }) : null;
  const admissionRejected = admission !== null && admission.status !== "admitted"
    && (providerBound || admission.status !== "not-pinned");
  if (admissionRejected) errors.push(`trust root: ledger issuer ${admission.status}`);
  const independentlyAdmitted = admission?.status === "admitted" && admission.source !== "workspace-self";
  return { anchored: !admissionRejected && (pinMatches || independentlyAdmitted), monitorFingerprint, expectedFingerprint };
}

function verifyPayload(event: EvidenceEvent, workspace: string, errors: string[]): void {
  // Retention states are not produced by any session-store write path. Rather
  // than treating an archived or pruned row as ordinary (and so passing it on a
  // payload check it was never subject to), say plainly that this verifier does
  // not adjudicate it.
  if ((event.archived ?? 0) !== 0 || (event.payload_pruned ?? 0) !== 0) {
    errors.push(`Event ${event.id} carries retention state this verifier does not adjudicate`);
    return;
  }
  if (event.payload_inline !== null) {
    if (sha256Hex(Buffer.from(event.payload_inline, "utf8")) !== event.payload_sha256) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
    return;
  }
  const payloadPath = event.payload_path ?? event.canonical_payload_path ?? null;
  if (!payloadPath) {
    if (event.payload_sha256 !== sha256Hex(Buffer.alloc(0))) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
    return;
  }
  if (!pathExists(join(workspace, payloadPath))) {
    errors.push(`Missing blob file for event ${event.id}`);
    return;
  }
  try {
    const loaded = loadBlobPlaintext(workspace, payloadPath);
    if (sha256Hex(loaded.bytes) !== event.payload_sha256 || loaded.payloadSha256 !== event.payload_sha256) {
      errors.push(`Event ${event.id} payload hash mismatch`);
    }
  } catch {
    errors.push(`Event ${event.id} payload authentication failed`);
  }
}

/**
 * One row's own integrity: its hash pre-image and its writer signature. Shared by this verifier, the session anchor's
 * per-session checks (`src/transparency/sessionRootDescriptor.ts`) and the assurance/red-team provenance gate
 * (`src/assurance/reportProvenance.ts`), so the three cannot drift apart.
 */
export function verifyRowIntegrity(monitorKeys: readonly string[], event: EvidenceEvent, errors: string[]): void {
  const canonicalMetadata = canonicalMetadataForHash({
    id: event.id,
    ts: event.ts,
    sessionId: event.session_id,
    runtime: event.runtime,
    eventType: event.event_type,
    payloadPath: event.canonical_payload_path ?? event.payload_path,
    payloadInline: event.canonical_payload_inline ?? event.payload_inline,
    metaJson: event.meta_json
  });
  if (sha256Hex(`${event.prev_event_hash}${canonicalMetadata}${event.payload_sha256}`) !== event.event_hash) {
    errors.push(`Event ${event.id} event_hash mismatch`);
  }
  if (!verifyHexDigestAny(event.event_hash, event.writer_sig, [...monitorKeys])) {
    errors.push(`Event ${event.id} writer signature invalid`);
  }
}

function verifyGlobalChainAndSignatures(
  rows: readonly EvidenceEvent[],
  workspace: string,
  errors: string[],
  checkPayloads: boolean,
  monitorKeys: readonly string[]
): void {
  const seenIds = new Set<string>();
  let previous = GLOBAL_GENESIS;
  for (const event of rows) {
    if (seenIds.has(event.id)) {
      errors.push(`Event ${event.id} duplicate event id`);
    }
    seenIds.add(event.id);

    if (checkPayloads) verifyPayload(event, workspace, errors);

    if (event.prev_event_hash !== previous) {
      errors.push(`Event ${event.id} previous hash mismatch`);
    }

    verifyRowIntegrity(monitorKeys, event, errors);

    previous = event.event_hash;
  }
}

function currentLocalAuthority(workspace: string, expected: string | null, errors: string[], trust?: TrustContext) {
  let keys: string[] = [], monitorFingerprint: string | null = null;
  const expectedFingerprint = expected?.toLowerCase() ?? null;
  try {
    if (boundProviderKey(workspace, "ledger-row") !== null) throw new Error("Provider-backed session rows cannot be opened by the bounded local verifier");
    if (!expectedFingerprint && keysetAnchoring(workspace).state !== "committed") throw new Error("Pin the current workspace ledger key before reading its evidence");
    const key = getSigningPublicKeyPem(workspace, "ledger-row");
    monitorFingerprint = sha256Hex(key);
    if (expectedFingerprint !== null && monitorFingerprint !== expectedFingerprint) throw new Error("The ledger key does not match the independent pin");
    if (trust && admitKey({ publicKeyPem: key, purpose: "ledger-row", signature: "bounded snapshot", context: trust }).status !== "admitted") {
      throw new Error("The workspace ledger key was not admitted");
    }
    keys = [key];
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Local session authority could not be checked");
  }
  return { keys, root: { anchored: keys.length > 0, monitorFingerprint, expectedFingerprint } };
}

/**
 * The per-session chain, over rows rather than a Ledger.
 *
 * Same rules as `verifySessionChains`: within a session `seq` is 0-based and
 * strictly monotone and `prevSessionEventHash` links to the prior session
 * event's `event_hash`. This is the one check a re-signed forgery cannot pass,
 * so a backend that lost it would look fine to every other check here.
 */
function verifySessionEnvelopeChains(rows: readonly EvidenceEvent[], errors: string[]): void {
  const expectedSeq = new Map<string, number>();
  const expectedPrevHash = new Map<string, string>();
  for (const event of rows) {
    const admission = admitSessionEnvelope(event.meta_json, event.event_type);
    if (!admission.ok) {
      errors.push(`Event ${event.id} ${admission.message}`);
      continue;
    }
    const envelope = admission.envelope;
    if (envelope === null) {
      continue;
    }
    const seq = expectedSeq.get(event.session_id) ?? 0;
    const prevHash = expectedPrevHash.get(event.session_id) ?? SESSION_GENESIS;
    if (envelope.sessionId !== event.session_id) {
      errors.push(`Event ${event.id} session envelope sessionId mismatch`);
    }
    if (envelope.seq !== seq) {
      errors.push(`Event ${event.id} session sequence mismatch (expected ${seq}, found ${envelope.seq})`);
    }
    if (envelope.prevSessionEventHash !== prevHash) {
      errors.push(`Event ${event.id} session chain mismatch`);
    }
    // Advance from the expected head, not the event's own claim, so one break
    // does not cascade into an error per remaining row.
    expectedSeq.set(event.session_id, seq + 1);
    expectedPrevHash.set(event.session_id, event.event_hash);
  }
}

/**
 * Verify a stored session log.
 *
 * `rows` must be the store's full global order (`readAllEvents()`), not one
 * session's slice: the `prev_event_hash` chain spans sessions, so a slice
 * cannot be checked against it.
 */
export function verifyStoredSessionEvents(
  workspace: string,
  rows: readonly EvidenceEvent[],
  options: StoredSessionVerifyOptions = {}
): StoredSessionVerifyResult {
  return verifyStoredSession(workspace, rows, options, true);
}

/**
 * Authenticate stored metadata without opening payloads or retained output.
 * This verdict is deliberately NOT a payload, compaction, receipt or archive
 * verdict. The public history loader validates shapes and presence first.
 */
export function verifyStoredSessionEventMetadata(
  workspace: string,
  rows: readonly EvidenceEvent[],
  options: StoredSessionVerifyOptions = {}
): StoredSessionVerifyResult {
  return verifyStoredSession(workspace, rows, options, false);
}

/** Both verdicts: trust root, operational rows, chain and signatures, envelopes, records; `full` adds payloads and compactions. */
function verifyStoredSession(workspace: string, rows: readonly EvidenceEvent[], options: StoredSessionVerifyOptions, full: boolean): StoredSessionVerifyResult {
  const errors: string[] = [];
  const expected = options.expectedMonitorFingerprint === undefined ? monitorPinFromEnv() ?? null : options.expectedMonitorFingerprint;
  const local = options.localAuthorityOnly ? currentLocalAuthority(workspace, expected, errors, options.trust) : null;
  const trustRoot = local?.root ?? verifyMonitorTrustRoot(workspace, expected, errors, options.trust);
  if (local && local.keys.length === 0) return { ok: false, errors, trustRoot };
  if (!local) errors.push(...operationalSessionProblems(workspace, rows, options.trust));
  const keys = local?.keys ?? legacyLedgerRowKeys(workspace);
  verifyGlobalChainAndSignatures(rows, workspace, errors, full, keys);
  verifySessionEnvelopeChains(rows, errors);
  if (full) {
    try { validateSurfaceCompactions(workspace, rows, { trust: options.trust }); }
    catch (error) { errors.push(`Session compaction invalid: ${error instanceof Error ? error.message : "unsupported history"}`); }
    for (const problem of overflowRetryProblems(rows)) errors.push(`Session overflow retry invalid: ${problem}`);
    for (const problem of routeFailoverProblems(rows)) errors.push(`Session route switch invalid: ${problem}`);
  }
  if (options.sessionRecords !== undefined) verifySessionRecords(rows, options.sessionRecords, keys, errors);
  return { ok: errors.length === 0, errors, trustRoot, ...(local ? { localRowKeys: local.keys } : {}) };
}
