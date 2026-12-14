import jcs from "canonicalize";
import { z } from "zod";
import { ed25519Signer, signDsse, verifyDsse } from "../attest/dsse.js";
import { recordingMonitor } from "../attest/recordingMonitor.js";
import { getSigningKey, getSigningPublicKeyPem } from "../crypto/keys.js";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { recordLedgerHead } from "../session/ledgerHeadAnchor.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { TrustContext } from "../trust/trustContext.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { readLiveKit, summaryId, voiceMethod, voiceRow, voiceSummary, voiceType } from "./livekitReport.js";

const session = (id: string) => "voice-livekit-v1-" + id;
const signed = voiceSummary.extend({ monitor: z.string(), key: z.string(), runId: z.string(), at: z.number().int().nonnegative() });
const hash = /^[0-9a-f]{64}$/;

function body(workspace: string, row: EvidenceEvent) {
  const payload = readEventPayload(workspace, row, { maxBytes: 256 * 1024 });
  if (row.event_type !== "audit" || payload.status !== "ok" || sha256Hex(payload.bytes) !== row.payload_sha256)
    throw new Error("Cannot read the signed voice record.");
  return payload.bytes.toString("utf8");
}

export function readVoiceResult(workspace: string, trust: TrustContext, runId: string) {
  if (!hash.test(runId)) throw new Error("Use the ID of a recorded voice import.");
  const monitor = recordingMonitor(workspace, trust);
  const publicKeyPem = getSigningPublicKeyPem(workspace, "artifact-seal");
  const keyId = sha256Hex(publicKeyPem);
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare("SELECT e.* FROM evidence_events e JOIN sessions s USING(session_id) WHERE e.session_id=? " +
      "AND s.session_seal_sig IS NOT NULL ORDER BY e.rowid LIMIT 258").all(session(runId)) as EvidenceEvent[];
    const row = rows.pop();
    if (!row) throw new Error("No sealed voice result found for that run ID.");
    const envelope = JSON.parse(body(workspace, row));
    const proof = verifyDsse(envelope, voiceType, new Map([[keyId,publicKeyPem]]));
    if (!proof.ok) throw new Error("Cannot verify the voice import signature.");
    const value = signed.parse(JSON.parse(proof.payload.toString("utf8")));
    const { key, at, monitor: recorder, runId: id, ...summary } = value;
    if (!proof.payload.equals(Buffer.from(jcs(value)!)) || key !== keyId || recorder !== monitor || id !== runId ||
        row.ts !== at || summaryId(summary) !== runId || summary.turns !== rows.length || summary.origins.length !== rows.length ||
        rows.some((item,i) => item.ts !== at || body(workspace, item) !== jcs({ runId, ...summary.origins[i] })))
      throw new Error("The recorded voice turns do not match the signed summary.");
    return { ...value, proof: { envelope, publicKeyPem }, eventId: row.id };
  } finally { ledger.close(); }
}

export function importLiveKit(workspace: string, trust: TrustContext, file: string,
  options: { agentId: string; preview: boolean; expectedDigest?: string }) {
  const summary = readLiveKit(file, options.agentId);
  const runId = summaryId(summary);
  if (options.expectedDigest !== undefined && options.expectedDigest !== runId)
    throw new Error("The voice report or agent changed. Review it again before importing.");
  if (options.preview) return { ...summary, reviewDigest: runId, applied: false };
  const monitor = recordingMonitor(workspace, trust);
  const signer = ed25519Signer(getSigningKey(workspace, "artifact-seal"));
  if (signer.keyid !== sha256Hex(getSigningPublicKeyPem(workspace, "artifact-seal"))) throw new Error("Recorder key changed.");
  const sessionId = session(runId);
  const meta = { auditType: voiceRow, agentId: summary.agentId, channel: summary.channel, trustTier: summary.tier,
    claimKind: "self_reported", source: "livekit", retention: summary.retention };
  const ledger = openLedger(workspace);
  let applied: boolean;
  try {
    applied = runImmediateTransaction(ledger.db, () => {
      if (ledger.db.prepare("SELECT 1 FROM sessions WHERE session_id=?").get(sessionId)) return false;
      ledger.startSession({ sessionId, runtime: "amc", binaryPath: "amc-import-livekit", binarySha256: sha256Hex(voiceMethod) });
      const at = Date.now();
      const envelope = signDsse(voiceType, Buffer.from(jcs({ ...summary, runId, at, monitor, key: signer.keyid })!), signer);
      const append = (phase: string, data: object) => ledger.appendEvidence({ sessionId, runtime: "amc",
        eventType: "audit", ts: at, payload: jcs(data)!, inline: true, payloadExt: "json", meta: { ...meta, phase } });
      for (const origin of summary.origins) append("turn", { runId, ...origin });
      append("summary", envelope);
      // A session is also the deduplication key. Admit it only if all rows and the seal commit together.
      ledger.sealSession(sessionId);
      return true;
    });
    if (applied) recordLedgerHead(workspace, "sqlite");
  } finally { ledger.close(); }
  return { ...readVoiceResult(workspace, trust, runId), reviewDigest: runId, applied };
}
