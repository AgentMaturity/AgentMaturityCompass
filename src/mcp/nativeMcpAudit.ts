import { metaOf } from "../session/sessionRewind.js";
import type { EvidenceEvent } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";

const stringKeys = ["serverId", "promptName", "status", "reason", "scan", "argumentsDigest", "configDigest", "textDigest", "rawDigest", "inputDigest", "outputDigest",
    "approvalId", "approvalRequestId", "approvalAnswerEventId", "callId", "headerEventId", "outcomeEventId", "modelSessionId"] as const;
const numberKeys = ["rawBytes", "inputBytes", "outputBytes", "messageCount", "maxTokens"] as const;
type McpEvidence = Readonly<{ eventId: string; kind: "prompt" | "sampling" } & Partial<Record<(typeof stringKeys)[number], string | null>>
  & Partial<Record<(typeof numberKeys)[number], number>>>;

/** Read only the documented digest-only fields, including rows from an older session or a failed attempt. */
export function projectNativeMcpEvidence(events: readonly EvidenceEvent[]): McpEvidence[] {
  return events.flatMap(event => {
    if (event.event_type !== "audit") return [];
    const meta = metaOf(event);
    const kind = meta.auditType === "NATIVE_MCP_PROMPT" ? "prompt" : meta.auditType === "NATIVE_MCP_SAMPLING" ? "sampling" : null;
    if (kind === null) return [];
    return [{ eventId: event.id, kind, ...Object.fromEntries(stringKeys.flatMap(key =>
      typeof meta[key] === "string" || meta[key] === null ? [[key, meta[key]]] : [])),
    ...Object.fromEntries(numberKeys.flatMap(key => Number.isSafeInteger(meta[key]) ? [[key, meta[key]]] : [])) }];
  });
}

export function describeNativeMcpEvidence(rows: readonly McpEvidence[]): string[] {
  return rows.map(row => {
    const fields = [row.kind === "prompt" ? "MCP prompt" : "MCP sampling",
      row.kind === "prompt" ? `mcp:${row.serverId ?? "unknown"}/${row.promptName ?? "unknown"}` : row.serverId ?? "unknown",
      row.status, row.reason, typeof row.scan === "string" ? `scan ${row.scan}` : null,
      typeof row.approvalRequestId === "string" ? `approval ${row.approvalRequestId}` : null,
      typeof row.modelSessionId === "string" ? `model session ${row.modelSessionId}` : null];
    return fields.filter(field => typeof field === "string").map(field => oneLineText(field)).join(" · ");
  });
}
