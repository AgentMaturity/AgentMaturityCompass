import { randomUUID } from "node:crypto";
import { metaOf } from "../session/sessionRewind.js";
import { SessionService } from "../session/sessionService.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { oneLineText } from "../utils/terminalEscape.js";

const pinAudit = { auditType: "NATIVE_MCP_PIN", schemaVersion: "2026-11-25" } as const;
const pinStatuses = { "tools-read": "tools read before the review", created: "pin created", pinned: "earlier pin record", "catalog-mismatch": "catalog mismatch", "launch-refused": "launch refused",
  "binary-pinned": "binary pinned", "entry-file-pinned": "entry file pinned; imports not pinned", "catalog-pinned": "catalog pinned; server code not pinned",
  "acknowledged-unpinned": "not pinned (acknowledged)", "reviewed-before-pinning": "reviewed before pinning",
  "signed-in": "a person signed in to it", "signed-out": "a person signed out of it",
  "switched-on": "switched on in this folder", needed: "switched on, and a chat needs it", "switched-off": "switched off in this folder", "off-everywhere": "switched off in all folders", "counts-again": "no longer off in all folders", "left-out": "a chat went on without it", "person-asked": "started because a person asked for what it offers", "page-attached": "a person added one of its pages to a message", "taken-away": "removed with its tools in this folder" } as const;
const changeKeys = ["added", "changed", "removed"] as const;

type NativeMcpPinAudit = Readonly<{
  serverId: string; status: keyof typeof pinStatuses; configDigest?: string; reason?: string; pinLabel?: string;
} & Partial<Record<(typeof changeKeys)[number], readonly string[]>>>;

/** Use the owning session writer, or a short audit session on the workspace's own backend when there is none yet. */
export function recordNativeMcpPinAudit(workspace: string, row: NativeMcpPinAudit,
  record?: (receipt: Record<string, unknown>) => unknown): string | null {
  if (process.env.AMC_NO_SIGN === "1") throw new Error("MCP pin decisions require signed evidence.");
  const receipt = { ...row, ...pinAudit };
  if (record !== undefined) { record(receipt); return null; }
  return recordMcpRow(workspace, receipt, row.configDigest);
}

/** One signed row in a short session of its own, for what belongs to no open chat. */
export function recordMcpRow(workspace: string, receipt: Record<string, unknown>, policyDigest?: string): string {
  const session = new SessionService(workspace);
  try {
    const digest = sha256Hex(canonicalize(receipt));
    session.open({ sessionId: `mcp-pin-${randomUUID()}`, agentId: "mcp-pin", runtime: "unknown", harnessVersion: "amc-native-mcp-pin-v1",
      compositionDigest: digest, policyDigest: policyDigest ?? digest });
    session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: receipt });
    session.close({ reason: "MCP pin decision recorded" });
    return session.sessionId;
  } catch (error) { session.disposeWithoutClosing(); throw error; }
}

const stringKeys = ["serverId", "promptName", "status", "reason", "scan", "argumentsDigest", "configDigest", "textDigest", "rawDigest", "inputDigest", "outputDigest",
    "approvalId", "approvalRequestId", "approvalAnswerEventId", "callId", "headerEventId", "outcomeEventId", "modelSessionId", "pinLabel"] as const;
const numberKeys = ["rawBytes", "inputBytes", "outputBytes", "messageCount", "maxTokens"] as const;
type McpEvidence = Readonly<{ eventId: string; kind: "prompt" | "sampling" | "pin" } & Partial<Record<(typeof stringKeys)[number], string | null>>
  & Partial<Record<(typeof changeKeys)[number], readonly string[]>>
  & Partial<Record<(typeof numberKeys)[number], number>>>;

// The projection feeds both console text and JSON. Signed rows keep the original names.
const terminalPinText = (value: string): string => oneLineText(value, value.length).replace(/[\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16)}`);

function readPinEvidence(eventId: string, meta: Record<string, unknown>): readonly McpEvidence[] {
  if (typeof meta.status !== "string" || !Object.hasOwn(pinStatuses, meta.status) || typeof meta.serverId !== "string") return [];
  const changes = Object.fromEntries(changeKeys.flatMap(key => {
    const names = meta[key];
    return Array.isArray(names) && names.length <= 258 && names.every((name): name is string => typeof name === "string")
      ? [[key, names.map(terminalPinText)]] : [];
  }));
  return [{ eventId, kind: "pin", status: meta.status, serverId: terminalPinText(meta.serverId), ...changes,
    ...(typeof meta.configDigest === "string" && /^[a-f0-9]{64}$/.test(meta.configDigest) ? { configDigest: meta.configDigest } : {}),
    ...(typeof meta.reason === "string" ? { reason: terminalPinText(meta.reason) } : {}),
    ...(typeof meta.pinLabel === "string" ? { pinLabel: terminalPinText(meta.pinLabel) } : {}) }];
}

/** Read only the documented MCP evidence fields, including rows from an older session or a failed attempt. */
export function projectNativeMcpEvidence(events: readonly EvidenceEvent[]): McpEvidence[] {
  return events.flatMap(event => {
    if (event.event_type !== "audit") return [];
    const meta = metaOf(event);
    if (meta.auditType === pinAudit.auditType) return readPinEvidence(event.id, meta);
    const kind = meta.auditType === "NATIVE_MCP_PROMPT" ? "prompt" : meta.auditType === "NATIVE_MCP_SAMPLING" ? "sampling" : null;
    if (kind === null) return [];
    return [{ eventId: event.id, kind, ...Object.fromEntries(stringKeys.flatMap(key =>
      typeof meta[key] === "string" || meta[key] === null ? [[key, meta[key]]] : [])),
    ...Object.fromEntries(numberKeys.flatMap(key => Number.isSafeInteger(meta[key]) ? [[key, meta[key]]] : [])) }];
  });
}

export function describeNativeMcpEvidence(rows: readonly McpEvidence[]): string[] {
  return rows.map(row => {
    if (row.kind === "pin") {
      const status = pinStatuses[row.status as keyof typeof pinStatuses];
      const changes = changeKeys.flatMap(key => row[key]?.length ? [`${key}: ${row[key].join(", ")}`] : []);
      const labels = row.pinLabel?.startsWith(status) ? [row.pinLabel] : [status, row.pinLabel];
      return [`MCP server ${row.serverId ?? "unknown"}`, ...labels, ...changes, row.reason].filter(Boolean).join(" · ");
    }
    const fields = [row.kind === "prompt" ? "MCP prompt" : "MCP sampling",
      row.kind === "prompt" ? `mcp:${row.serverId ?? "unknown"}/${row.promptName ?? "unknown"}` : row.serverId ?? "unknown",
      row.status, row.reason, typeof row.scan === "string" ? `scan ${row.scan}` : null,
      typeof row.approvalRequestId === "string" ? `approval ${row.approvalRequestId}` : null,
      typeof row.modelSessionId === "string" ? `model session ${row.modelSessionId}` : null];
    return fields.filter(field => typeof field === "string").map(field => oneLineText(field)).join(" · ");
  });
}
