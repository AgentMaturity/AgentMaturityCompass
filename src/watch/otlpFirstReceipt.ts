import { existsSync } from "node:fs";
import { join } from "node:path";
import { getPublicKeyPem } from "../crypto/keys.js";
import { boundProviderKey } from "../keys/keyset.js";
import { openLedger } from "../ledger/ledger.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { projectPrefix, readProjectedSpanRow, validProjectionRegion } from "./traceProjection.js";
import { verifyMonitorTrustRoot, verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import type { EvidenceEvent } from "../types.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";

export interface TraceReceiptQuery {
  workspace: string; project: string; agent: string; trace: string; span?: string;
  since: number; synthetic?: boolean; fingerprint?: string; region?: string | null;
}
export function validateTraceSelector(trace: string, span?: string): void {
  if (!/^[a-f0-9]{32}$/.test(trace) || /^0+$/.test(trace)) throw new Error("A trace ID must contain 32 lowercase hexadecimal digits and be nonzero.");
  if (span !== undefined && (!/^[a-f0-9]{16}$/.test(span) || /^0+$/.test(span))) throw new Error("A span ID must contain 16 lowercase hexadecimal digits and be nonzero.");
}
const scanLimit = 5000;

/** Local operator readback. Bind the lookup to admitted receiver metadata and verify bytes, row signature and session seal. */
export function firstTraceReceipt(q: TraceReceiptQuery) {
  validateTraceSelector(q.trace, q.span);
  if (q.region != null && !validProjectionRegion(q.region)) throw new Error("Invalid OTLP routing region.");
  if (!Number.isSafeInteger(q.since) || q.since < 0) throw new Error("A valid receipt start time is required.");
  if (q.fingerprint && !/^[a-f0-9]{64}$/i.test(q.fingerprint)) throw new Error("A monitor fingerprint must be a SHA-256 hex digest.");
  if (!existsSync(join(q.workspace, ".amc", "evidence.sqlite"))) return null;
  const ledger = openLedger(q.workspace, { readonly: true });
  const workspaceId = workspaceIdFromDirectory(q.workspace);
  try {
    const read = ledger.db.transaction(() => {
      const scope = { agentId: q.agent, projectId: q.project };
      const prefix = projectPrefix(workspaceId, scope);
      const candidates = ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE id GLOB ? AND ts >= ? AND ts <= ? ORDER BY ts, rowid LIMIT ?")
        .iterate(prefix + "*", q.since, Date.now(), scanLimit + 1);
      let scanned = 0;
      for (const raw of candidates) {
        if (++scanned > scanLimit) throw new Error("Receipt window exceeds 5,000 project records. Supply a more recent --since time.");
        const event = raw as EvidenceEvent & { row_id: number };
        const span = readProjectedSpanRow(ledger, scope, event, body => body.traceId === q.trace &&
          (q.span === undefined || body.spanId === q.span) &&
          (q.synthetic === undefined || q.synthetic === (body.trafficClass === "synthetic_example")));
        if (!span) continue;
        const metadata = JSON.parse(evidenceWithOpenedMetadata(q.workspace, event, true).meta_json);
        const region: unknown = metadata.routingRegion;
        if ((region !== undefined && !validProjectionRegion(region)) || (q.region !== undefined && (region ?? null) !== q.region)) continue;
        const problems: string[] = [];
        const root = verifyMonitorTrustRoot(q.workspace, q.fingerprint ?? null, problems);
        if (q.fingerprint) {
          const key = boundProviderKey(q.workspace, "ledger-row")?.publicKeyPem ?? getPublicKeyPem(q.workspace, "monitor");
          verifyRowIntegrity([key], event, problems, q.workspace, true);
        }
        if (problems.length) throw new Error("The receipt did not verify under the supplied monitor fingerprint.");
        return { receiptId: span.eventId, sessionId: span.sessionId, leaseId: span.leaseId, workspaceId, project: q.project, agent: q.agent,
          ...(region === undefined ? {} : { routingRegion: region }),
          traceId: span.traceId, spanId: span.spanId, observedAt: span.observedMs === null ? null : new Date(span.observedMs).toISOString(),
          receivedAt: new Date(span.receivedMs).toISOString(), signal: "traces",
          trustTier: span.trustTier, traffic: span.trafficClass, integrity: "signed-row-and-sealed-session",
          monitorFingerprint: root.monitorFingerprint, anchored: root.anchored };
      }
      return null;
    });
    return read();
  } finally { ledger.close(); }
}
