import { countAttestedOnce, evidenceProducer, type ReaderTrust } from "../claims/evidenceProvenance.js";
import { evidenceForSessionVerification, isEncryptedField } from "../ledger/encryption/ledgerCipher.js";
import type { Ledger } from "../ledger/ledger.js";
import { isLivenessRow } from "../ledger/sessionLiveness.js";
import { loadOpsPolicy } from "../ops/policy.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { EvidenceEvent } from "../types.js";
import { EVIDENCE_EMITTERS, emitterAdmits } from "./evidenceEmitters.js";
import { parseEvidenceEventWith, type ParsedEvidenceEvent } from "./gates.js";
import { isDiagnosticGeneratedAudit } from "./runVerdictReceipt.js";
import { createWriterSignatureVerifier } from "./writerSignature.js";

const levelEmitters = EVIDENCE_EMITTERS.filter(entry => entry.levelUse.includes("L2") || entry.levelUse.includes("L3"));

function filterEventsForAgent(events: ParsedEvidenceEvent[], agentId: string): ParsedEvidenceEvent[] {
  if (agentId === "default") {
    const tagged = events.filter((event) => event.meta.agentId === "default" && !isDiagnosticGeneratedAudit(event.event_type, event.meta));
    if (tagged.length === 0) {
      return events.filter((event) => !isDiagnosticGeneratedAudit(event.event_type, event.meta));
    }
    return tagged;
  }
  return events.filter(
    (event) =>
      !isDiagnosticGeneratedAudit(event.event_type, event.meta) &&
      (event.meta.agentId === agentId || event.session_id === "system" || (event.event_type === "audit" && event.meta.agentId === undefined))
  );
}

/** Freeze observations before this assessment writes any bookkeeping. Bind original rows by object identity.
 * An unsigned copy with the same id, hash and signature as a signed row cannot inherit its verdict. */
export function diagnosticEvidenceWindow(input: {
  workspace: string; agentId: string; reader: () => ReaderTrust; ledger: Ledger; unsignedStore: boolean;
  signedEvidence: Ledger | null; startTs: number; endTs: number;
}) {
  const { workspace, agentId, reader, ledger, unsignedStore, signedEvidence, startTs, endTs } = input;
  const maxBytes = loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes;
  const originals = new WeakMap<ParsedEvidenceEvent, EvidenceEvent>();
  const observations: ParsedEvidenceEvent[] = [];
  const collect = (store: Ledger, signed: boolean) => {
    for (const stored of store.getEventsBetween(startTs, endTs)) {
      const opened = evidenceForSessionVerification(workspace, stored, unsignedStore);
      if (evidenceProducer(opened) === "synthetic" || isLivenessRow(opened)) continue;
      const parsed = parseEvidenceEventWith(opened, reader, endTs);
      if (signed) originals.set(parsed, stored);
      else parsed.writerSignature = "unsigned";
      observations.push(parsed);
    }
  };
  if (signedEvidence) collect(signedEvidence, true);
  collect(ledger, !unsignedStore);
  const events = filterEventsForAgent(countAttestedOnce(observations, event => event.trustTier, { startTs, endTs }), agentId);
  let verifier: ReturnType<typeof createWriterSignatureVerifier> | undefined;
  const verify = (row: EvidenceEvent) =>
    (verifier ??= createWriterSignatureVerifier(workspace, signedEvidence ?? ledger, unsignedStore))(row);
  let lockedPayloads = false;
  for (const event of events) {
    const stored = originals.get(event);
    if (stored && levelEmitters.some(entry => emitterAdmits(entry, event))) event.writerSignature = verify(stored);
    if (!event.payload_path && !event.payload_pruned && !isEncryptedField(event.payload_inline)) continue;
    const payload = readEventPayload(workspace, event, { maxBytes, localReadOnly: unsignedStore });
    if (unsignedStore && payload.status === "missing" && payload.reason === "payload-key-unavailable") {
      // A preview has no signing authority and may lack vault access. It cannot issue a verified grade.
      lockedPayloads = true;
    } else if (payload.status === "missing" || payload.status === "tampered") {
      throw new Error(`Cannot assess event ${event.id}. Its payload could not be verified (${payload.reason}).`);
    }
    event.text = payload.status === "ok" ? payload.bytes.toString("utf8") : "";
  }
  const verifyStoredRow = (event: ParsedEvidenceEvent) => {
    const stored = originals.get(event);
    return stored !== undefined && verify(stored) === "verified";
  };
  return { events, verifyStoredRow, lockedPayloads };
}
