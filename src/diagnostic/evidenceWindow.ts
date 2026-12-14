import { isBridgeReceipt } from "../budgets/measuredUsage.js";
import { countAttestedOnce, evidenceProducer, type ReaderTrust } from "../claims/evidenceProvenance.js";
import { evidenceForSessionVerification, isEncryptedField } from "../ledger/encryption/ledgerCipher.js";
import { protectedLedgerEnabled } from "../ledger/encryption/protectedProfile.js";
import { KeyProviderError } from "../keys/provider.js";
import type { Ledger } from "../ledger/ledger.js";
import { isLivenessRow } from "../ledger/sessionLiveness.js";
import { loadOpsPolicy } from "../ops/policy.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { EvidenceEvent } from "../types.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { EVIDENCE_EMITTERS, emitterAdmits } from "./evidenceEmitters.js";
import { parseEvidenceEventWith, type ParsedEvidenceEvent } from "./gates.js";
import { isDiagnosticGeneratedAudit } from "./runVerdictReceipt.js";
import { createWriterSignatureVerifier } from "./writerSignature.js";

const levelEmitters = EVIDENCE_EMITTERS.filter(entry => entry.levelUse.includes("L2") || entry.levelUse.includes("L3"));

/** Dogfood's signed file attachments predate blob storage. Keep this exception out of native session
 * replay. The signed locator, the non-aliased file and its content commitment must all agree. */
function attachmentText(workspace: string, agentId: string, stored: EvidenceEvent, maxBytes: number): string | null {
  const path = stored.canonical_payload_path ?? stored.payload_path;
  if (!path || path !== stored.payload_path || stored.payload_inline != null || stored.canonical_payload_inline != null ||
      protectedLedgerEnabled(workspace) ||
      /^agents\/([A-Za-z0-9_-]+)\/dogfood-artifacts\/[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/.exec(path)?.[1] !== agentId) return null;
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(workspace, path, maxBytes); } catch { return null; }
  if (!bytes) return null;
  if (sha256Hex(bytes) !== stored.payload_sha256)
    throw new Error(`Cannot assess event ${stored.id}. Its payload could not be verified (tampered-payload).`);
  return bytes.toString("utf8");
}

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
  signedEvidence: Ledger | null; startTs: number; endTs: number; preview?: boolean;
}) {
  const { workspace, agentId, reader, ledger, unsignedStore, signedEvidence, startTs, endTs } = input;
  const maxBytes = loadOpsPolicy(workspace).opsPolicy.retention.maxBlobBytes;
  const originals = new WeakMap<ParsedEvidenceEvent, EvidenceEvent>();
  const observations: ParsedEvidenceEvent[] = [];
  const signedIds = signedEvidence ? new Set<string>() : undefined;
  const preview = input.preview || unsignedStore;
  let lockedMetadata = false;
  const collect = (store: Ledger, signed: boolean) => {
    for (const stored of store.getEventsBetween(startTs, endTs)) {
      // Reports and attestations refer to rows by ID. Never let an unsigned
      // collision replace a signed observation, its owner or its citation.
      if (signed) signedIds?.add(stored.id);
      else if (signedIds?.has(stored.id)) continue;
      let opened: EvidenceEvent;
      try { opened = evidenceForSessionVerification(workspace, stored, unsignedStore); }
      catch (error) {
        if (!preview || !(error instanceof KeyProviderError) || error.code !== "KEY_PROVIDER_UNAVAILABLE") throw error;
        lockedMetadata = true;
        continue;
      }
      if (evidenceProducer(opened) === "synthetic" || isLivenessRow(opened)) continue;
      const parsed = parseEvidenceEventWith(opened, reader, endTs);
      // A gateway rehearsal still consumes budget. Its observed messages cannot satisfy
      // live-traffic prerequisites or raise evidence coverage in the default diagnostic.
      if (parsed.runtime === "gateway" && parsed.meta.practiceBatch !== undefined) continue;
      // Keep the signed originals in the ledger. Counting both legs would credit an unforwarded request.
      if (isBridgeReceipt(parsed, parsed.meta)) continue;
      // Scripted dialogue checks test a fixed exchange. Keep them separate from normal activity.
      if (parsed.meta.auditType === "VOICE_LIVEKIT_V1" || parsed.meta.auditType === "EVAL_CONVERSATION_V1" ||
          (parsed.meta.caseExecution as { casebookId?: unknown } | undefined)?.casebookId === "eval-conversation:v1") continue;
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
    if (payload.status === "missing" && payload.reason === "unsafe-payload" && stored && event.meta.agentId === agentId &&
        verify(stored) === "verified") {
      const text = attachmentText(workspace, agentId, stored, maxBytes);
      if (text !== null) { event.text = text; continue; }
    }
    if (preview && payload.status === "missing" && payload.reason === "payload-key-unavailable") {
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
  return { events, verifyStoredRow, lockedPayloads, lockedMetadata };
}
