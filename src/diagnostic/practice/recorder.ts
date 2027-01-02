import { recordingMonitor as practiceMonitor } from "../../attest/recordingMonitor.js";
import jcs from "canonicalize";
import { ed25519Signer, signDsse } from "../../attest/dsse.js";
import { getSigningKey, getSigningPublicKeyPem } from "../../crypto/keys.js";
import { getPurposeKeyHistory } from "../../keys/purposeKeys.js";
import { openLedger, type Ledger } from "../../ledger/ledger.js";
import { indexScoringMethod } from "../../ledger/scoringMethod.js";
import { readEventPayload } from "../../session/eventPayload.js";
import type { TrustContext } from "../../trust/trustContext.js";
import type { EvidenceEvent } from "../../types.js";
import { sha256Hex } from "../../utils/hash.js";
import { practiceProof } from "./evidence.js";
import { method, profileDigest } from "./profile.js";
import { commitment, historyOf, matchResult, PRACTICE_PAYLOAD, practiceEntry, practiceResult, practiceSession, readProof,
  type PracticeBinding, type PracticeEntry, type PracticeObservation } from "./receipts.js";

export { practiceMonitor };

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
function verifiedRecords(ledger: Ledger, trust: TrustContext, batch?: string) {
  const receipts: Partial<Record<PracticeEntry["phase"], unknown>> = {};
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
    const envelope: unknown = JSON.parse(data.bytes.toString("utf8"));
    const entry = readProof({ envelope, sessionId: row.session_id, ts: row.ts }, pins, monitor, now);
    if (entry.batch === batch) receipts[entry.phase] = envelope;
    return entry;
  });
  return { entries, now, monitor, receipts };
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
export function readPractice(workspace: string, trust: TrustContext, request: PracticeBinding, observation: PracticeObservation, runKey?: string) {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const { entries, now, receipts } = verifiedRecords(ledger, trust, request.batch);
    const item = historyOf(entries, now).get(request.batch);
    if (!item?.result || commitment(item.result.observation) !== commitment(observation))
      throw new Error("No matching observation for this session.");
    const practice = practiceResult(entries, request, now);
    // Rotation may leave two valid workspace keys. A portable check trusts just the one on the run code.
    const pair = practiceProof.safeParse(receipts);
    const proof = pair.success && pair.data.begin.signatures[0]?.keyid === runKey &&
      pair.data.result.signatures[0]?.keyid === runKey ? pair.data : undefined;
    return { ...practice, ...(proof ? { proof } : {}) };
  } finally { ledger.close(); }
}
