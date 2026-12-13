import { randomUUID } from "node:crypto";
import { openLedger, type Ledger } from "../ledger/ledger.js";
import { writerStore } from "../ledger/ledgerConnection.js";
import { sha256Hex } from "../utils/hash.js";

interface OpsAudit {
  auditType: string;
  /** Recorded in the row's hash-covered meta, where ledger verification reads it (configuration witnesses). */
  agentId?: string;
  /** What the witness names when it is not the agent (an A4 project id), in the same hash-covered meta. */
  subjectId?: string;
  payload?: Record<string, unknown>;
  severity?: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
}

export function appendOpsAuditEvent(params: OpsAudit & { workspace: string }): { eventId: string; eventHash: string } {
  // AMC_NO_SIGN=1 rows go to the unsigned store: an unsigned row in .amc/evidence.sqlite fails every later signed reader.
  const ledger = openLedger(params.workspace, writerStore());
  let result;
  try { result = appendOpsAuditOnLedger(ledger, params); }
  catch (primary) {
    try { ledger.close(); }
    catch (cleanup) { throw new AggregateError([primary, cleanup], "ops audit and ledger close failed", { cause: primary }); }
    throw primary;
  }
  ledger.close();
  return result;
}

/** Reuse the caller's writer when it may already hold SQLite's write lock. */
export function appendOpsAuditOnLedger(ledger: Ledger, params: OpsAudit): { eventId: string; eventHash: string } {
  // A random suffix: two audits of one type in the same millisecond must not collide on the session primary key.
  const sessionId = `ops-${params.auditType.toLowerCase()}-${Date.now()}-${randomUUID()}`;
  const json = JSON.stringify({
    auditType: params.auditType,
    ...(params.payload ?? {})
  });
  ledger.startSession({
    sessionId,
    runtime: "unknown",
    binaryPath: "amc",
    binarySha256: sha256Hex(Buffer.from("amc", "utf8"))
  });
  const entry = {
    sessionId,
    runtime: "unknown" as const,
    eventType: "audit" as const,
    payload: json,
    payloadExt: "json" as const,
    inline: true,
    meta: {
      auditType: params.auditType,
      severity: params.severity ?? "LOW",
      trustTier: "OBSERVED",
      source: "ops",
      ...(params.agentId === undefined ? {} : { agentId: params.agentId }),
      ...(params.subjectId === undefined ? {} : { subjectId: params.subjectId })
    }
  };
  // AMC_NO_SIGN=1 mints no receipt: the audit is still recorded, as a plain unsigned row that ledger verification rejects.
  const event = process.env.AMC_NO_SIGN === "1" ? ledger.appendEvidenceDetailed(entry) : ledger.appendEvidenceWithReceipt({
    ...entry,
    receipt: {
      kind: "guard_check",
      agentId: "system",
      providerId: "ops",
      model: null,
      bodySha256: sha256Hex(Buffer.from(json, "utf8"))
    }
  });
  ledger.sealSession(sessionId);
  return {
    eventId: event.id,
    eventHash: event.eventHash
  };
}

