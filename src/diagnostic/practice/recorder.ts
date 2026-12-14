import jcs from "canonicalize";
import { ed25519Signer, signDsse } from "../../attest/dsse.js";
import { getSigningKey, getSigningPublicKeyPem } from "../../crypto/keys.js";
import { getPurposeKeyHistory } from "../../keys/purposeKeys.js";
import { loadAMCConfig } from "../../workspace.js";
import { detectTrustBoundaryViolation, openLedger, type Ledger } from "../../ledger/ledger.js";
import { indexScoringMethod } from "../../ledger/scoringMethod.js";
import { issuanceChecks, verifyLedgerForIssuance } from "../../ledger/issuanceVerification.js";
import { resolveSessionStoreBackend } from "../../persistence/openSessionEventStore.js";
import { readEventPayload } from "../../session/eventPayload.js";
import type { TrustContext } from "../../trust/trustContext.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { method, profileDigest } from "./profile.js";
import { commitment, historyOf, matchResult, PRACTICE_PAYLOAD, practiceEntry, practiceResult, practiceSession, readProof,
  type PracticeBinding, type PracticeEntry, type PracticeObservation } from "./receipts.js";

export function practiceMonitor(workspace: string, trust: TrustContext) {
  if (process.env.AMC_EVALUATED_AGENT === "1" || process.env.AMC_NO_SIGN === "1" || resolveSessionStoreBackend(workspace) !== "sqlite")
    throw new Error("Practice needs a signed SQLite workspace.");
  const boundary = detectTrustBoundaryViolation(workspace, loadAMCConfig(workspace));
  if (boundary.violated) throw new Error(boundary.message ?? "Practice needs signed recorder isolation.");
  const verdict = verifyLedgerForIssuance(workspace, { trust, checks: issuanceChecks(workspace) });
  const monitor = verdict.trustRoot.monitorFingerprint;
  if (!verdict.ok || !monitor || !verdict.trustRoot.anchored)
    throw new Error("Verify the signed workspace against the operator's recorder before practising.");
  return monitor;
}

/** Each intent and result occupies its own sealed session. The primary key also excludes a concurrent replay. */
function record(ledger: Ledger, item: PracticeEntry) {
  const signer = ed25519Signer(getSigningKey(ledger.workspace, "artifact-seal"));
  if (signer.keyid !== sha256Hex(getSigningPublicKeyPem(ledger.workspace, "artifact-seal")))
    throw new Error("Practice signing key mismatch.");
  const sessionId = practiceSession(item);
  const payload = jcs(signDsse(PRACTICE_PAYLOAD, Buffer.from(jcs(practiceEntry.parse(item))!), signer))!;
  ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-practice-v1", binarySha256: item.profile });
  try {
    ledger.appendEvidence({ sessionId, runtime: "amc", eventType: "audit", payload, payloadExt: "json", inline: true,
      ts: item.at, meta: { auditType: "PRACTICE_V1", phase: item.phase } });
    if (item.phase === "begin") indexScoringMethod(ledger, method, item.profile, item.at);
  } finally { ledger.sealSession(sessionId); }
}

export function reservePractice(workspace: string, trust: TrustContext, request: PracticeBinding) {
  const monitor = practiceMonitor(workspace, trust);
  const ledger = openLedger(workspace);
  try {
    record(ledger, { ...request, monitor, profile: profileDigest, phase: "begin", at: Date.now() });
  } finally { ledger.close(); }
}

/** Read the full recorder namespace, including incomplete attempts. Reject edits concurrent with verification. */
function verifiedRecords(ledger: Ledger, trust: TrustContext) {
  const version = () => ledger.db.pragma("data_version", { simple: true });
  const before = version();
  const monitor = practiceMonitor(ledger.workspace, trust);
  const pins = new Map(getPurposeKeyHistory(ledger.workspace, "artifact-seal").map(key => [sha256Hex(key), key]));
  const now = Date.now();
  const rows = ledger.db.prepare(
    "SELECT * FROM evidence_events WHERE session_id GLOB 'practice-v1-*' ORDER BY rowid"
  ).all() as EvidenceEvent[];
  const sessionCount = ledger.db.prepare(
    "SELECT count(*) AS n FROM sessions WHERE session_id GLOB 'practice-v1-*' AND session_seal_sig IS NOT NULL"
  ).get() as { n: number };
  if (sessionCount.n !== rows.length || before !== version()) throw new Error("Incomplete or changed practice history.");
  const entries = rows.map(row => {
    const data = readEventPayload(ledger.workspace, row);
    if (row.event_type !== "audit" || data.status !== "ok" || data.bytes.length > 8192 || sha256Hex(data.bytes) !== row.payload_sha256)
      throw new Error("Cannot verify the practice receipt.");
    return readProof({ envelope: JSON.parse(data.bytes.toString("utf8")), sessionId: row.session_id, ts: row.ts }, pins, monitor, now);
  });
  return { entries, now, monitor };
}

/** Internal producer boundary. Only a replayed Studio run or the registered gateway exchange calls this. */
export function completePractice(workspace: string, trust: TrustContext, request: PracticeBinding, observation: PracticeObservation) {
  const ledger = openLedger(workspace);
  try {
    const { entries, now, monitor } = verifiedRecords(ledger, trust);
    const found = historyOf(entries, now).get(request.batch);
    if (!found) throw new Error("Practice request was never recorded.");
    const item = { ...request, monitor, profile: profileDigest, phase: "result" as const, begin: commitment(found.intent),
      observation, at: found.result?.at ?? now };
    matchResult(found.intent, item);
    if (found.result) {
      if (commitment(found.result) !== commitment(item)) throw new Error("Practice result cannot be replaced.");
      return practiceResult(entries, request, now);
    }
    if (entries.some(row => row.phase === "result" && row.observation.sourceId === observation.sourceId))
      throw new Error("Observation already belongs to another attempt.");
    record(ledger, item);
    const fresh = verifiedRecords(ledger, trust);
    return practiceResult(fresh.entries, request, fresh.now);
  } finally { ledger.close(); }
}

/** A receipt download can replay stored observations, never fill in a missing one. */
export function readPractice(workspace: string, trust: TrustContext, request: PracticeBinding, observation: PracticeObservation) {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const { entries, now } = verifiedRecords(ledger, trust);
    const item = historyOf(entries, now).get(request.batch);
    if (!item?.result || commitment(item.result.observation) !== commitment(observation))
      throw new Error("No matching observation for this session.");
    return practiceResult(entries, request, now);
  } finally { ledger.close(); }
}
