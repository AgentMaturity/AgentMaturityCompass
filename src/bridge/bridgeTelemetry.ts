import { z } from "zod";
import { openLedger } from "../ledger/ledger.js";
import { runImmediateTransaction } from "../ledger/ledgerSessionTransactions.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { credentialField } from "../dataflow/detectors.js";
import { BRIDGE_REDACTED_MARKER, bridgeEvidenceRedactor, bridgeSha256 } from "./bridgeRedaction.js";

const sessionName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/, "Supply a short session identifier.");
export const bridgeTelemetryEventSchema = z.object({
  sessionId: sessionName,
  complete: z.boolean().optional(),
  eventType: z.enum(["agent_process_started", "agent_stdout", "agent_stderr", "agent_process_exited"]),
  payload: z.union([z.string(), z.record(z.string(), z.unknown())]),
  correlationId: z.string().min(1).max(256).optional(),
  runId: z.string().min(1).max(256).optional(),
  provider: z.string().min(1).max(256).optional()
});

export type BridgeTelemetryEvent = z.infer<typeof bridgeTelemetryEventSchema>;

type Report = { workspace: string; agentId: string; leaseId?: string };

export function appendBridgeTelemetryEvent(params: Report & { event: BridgeTelemetryEvent }) {
  return appendReport(params, params.event);
}

export function appendBridgeEvidence(params: Report & {
  sessionId: string;
  eventType: string;
  complete?: boolean;
  payload: unknown;
}) {
  // A report of an arbitrary event cannot stand in for a supervised process start.
  return appendReport(params, {
    sessionId: params.sessionId, eventType: "artifact", complete: params.complete,
    payload: { event_type: params.eventType, payload: params.payload }
  });
}

/** Hold the entire value of a credential member before a string walk loses its
 * context. This applies to reports independently of the workspace PII setting. */
function maskReportFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskReportFields);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) =>
    [key, credentialField(key) ? BRIDGE_REDACTED_MARKER : maskReportFields(child)]));
}

function appendReport(params: Report, event: BridgeTelemetryEvent | {
  sessionId: string; eventType: "artifact"; complete?: boolean; payload: Record<string, unknown>;
}): { eventId: string; sessionId: string } {
  const sessionId = sessionName.parse(event.sessionId);
  const redact = bridgeEvidenceRedactor(params.workspace);
  if (redact.text(sessionId) !== sessionId) throw Error("Use a session identifier without private information.");
  const owner = bridgeSha256(JSON.stringify([params.agentId, params.leaseId ?? null]));
  const binaryPath = `amc-bridge-report/${owner}`;
  const ledger = openLedger(params.workspace, writerStore());
  try {
    return runImmediateTransaction(ledger.db, () => {
      // A valid lease authenticates the sender. It cannot add to or close another
      // sender's report, an old unbound session or a recording owned by AMC.
      const existing = ledger.getSessionById(sessionId);
      if (!existing) {
        ledger.startSession({ sessionId, runtime: "any", binaryPath, binarySha256: bridgeSha256(binaryPath) });
      } else if (existing.binary_path !== binaryPath || existing.ended_ts !== null) {
        throw Error("This session is unavailable. Start a new report with a fresh session identifier.");
      }
      const output = event.eventType === "agent_stdout" || event.eventType === "agent_stderr";
      const payload = typeof event.payload === "string"
        ? output ? redact.text(event.payload) : JSON.stringify({ message: redact.text(event.payload) })
        : JSON.stringify(redact.json(maskReportFields(event.payload)));
      const eventId = ledger.appendEvidence({
        sessionId, runtime: "any", eventType: event.eventType, payload, payloadExt: output ? "txt" : "json", inline: false,
        meta: {
          source: "bridge-report", trustTier: "SELF_REPORTED", agentId: params.agentId,
          ...(event.eventType === "artifact" ? {} : {
            correlationId: event.correlationId ? redact.text(event.correlationId) : null,
            runId: event.runId ? redact.text(event.runId) : null,
            provider: event.provider ? redact.text(event.provider) : null
          })
        }
      });
      if (event.eventType === "agent_process_exited" || event.complete) ledger.sealSession(sessionId);
      return { eventId, sessionId };
    });
  } finally {
    ledger.close();
  }
}
