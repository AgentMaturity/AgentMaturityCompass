import { z } from "zod";
import type { EvidenceEvent } from "../types.js";
import type { SessionService } from "./sessionService.js";
import { extractEnvelope } from "./sessionTypes.js";

const AUDIT_TYPE = "NATIVE_REPLAY_RESULT";
const VERSION = 1;
const PROBLEM = "Replay record is invalid.";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sessionId = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
const count = z.number().int().nonnegative();
const fields = {
  model: ["requestDigest"], tool: ["callId", "toolName", "arguments", "callCount"],
  harness: ["agentId", "amcVersion", "folderTrust", "instructionFiles", "hooks", "skills", "toolsConfig", "actionPolicy",
    "approvalPolicy", "budgets", "compiledPolicy", "managedFloor", "mcpServers", "subagents", "agentResources", "sandbox", "toolSchema"],
  loop: ["turnEnding", "stepCount", "toolResults"]
};
const unavailable = ["missing-harness", "unsupported-history", "missing-payload", "expired-spill", "unsupported-spill", "unreadable-harness",
  "request-preparation", "incomplete-replay"] as const;
const divergenceReasons = { harness: "harness-changed", model: "request-changed", tool: "tool-changed", loop: "loop-changed" } as const;

export interface SessionReplayReceipt {
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly sourceHead: string;
  /** Full recorded harness digest, including archived run inputs. */
  readonly sourceHarness: string | null;
  /** Current source-workspace harness digest, excluding run inputs. */
  readonly currentHarness: string | null;
  readonly result: "reproduced" | "diverged" | "cannot replay";
  readonly requests: number;
  readonly calls: number;
  readonly divergence: null | {
    readonly step: number;
    readonly kind: keyof typeof fields;
    readonly fields: readonly string[];
    readonly expected: string | null;
    readonly actual: string | null;
  };
  readonly reason: string | null;
}

const receiptSchema = z.strictObject({
  sessionId, sourceSessionId: sessionId, sourceHead: digest, sourceHarness: digest.nullable(), currentHarness: digest.nullable(),
  result: z.enum(["reproduced", "diverged", "cannot replay"]), requests: count, calls: count,
  divergence: z.strictObject({ step: count.positive(), kind: z.enum(["model", "tool", "harness", "loop"]),
    fields: z.array(z.string().max(32)).min(1).max(16), expected: digest.nullable(), actual: digest.nullable() }).nullable(),
  reason: z.enum([...unavailable, ...Object.values(divergenceReasons)]).nullable()
}).refine(receipt => {
  if (receipt.sessionId === receipt.sourceSessionId) return false;
  if (receipt.result === "reproduced") return receipt.requests > 0 && receipt.sourceHarness !== null
    && receipt.currentHarness !== null && receipt.reason === null && receipt.divergence === null;
  if (receipt.result === "cannot replay") return receipt.divergence === null && unavailable.some(reason => reason === receipt.reason);
  const difference = receipt.divergence;
  return difference !== null && receipt.reason === divergenceReasons[difference.kind]
    && difference.fields.every(field => fields[difference.kind].includes(field));
});

type ReplayRow = Pick<EvidenceEvent, "id" | "event_type" | "session_id" | "meta_json">;

function sameStep(left: ReplayRow, right: ReplayRow): boolean {
  const a = extractEnvelope(left.meta_json), b = extractEnvelope(right.meta_json);
  return a !== null && b !== null && !a.synthetic && !b.synthetic && a.sessionId === left.session_id
    && b.sessionId === a.sessionId && a.turn !== null && a.step !== null && b.turn === a.turn && b.step === a.step && b.seq > a.seq;
}

function matchesChildEvidence(rows: readonly ReplayRow[], receipt: SessionReplayReceipt): boolean {
  if (receipt.result !== "reproduced") return true;
  const byType = (type: ReplayRow["event_type"]) => rows.filter(row => row.event_type === type);
  const headers = byType("request/header"), responses = byType("request/response"), calls = byType("tool/call"), results = byType("tool/result");
  if (headers.length !== receipt.requests || responses.length !== receipt.requests || calls.length !== receipt.calls
    || results.length !== receipt.calls || byType("request/failure").length > 0) return false;
  try {
    return headers.every((header, index) => {
      const response = responses[index]!;
      const { requestDigest } = JSON.parse(header.meta_json);
      const outcome = JSON.parse(response.meta_json);
      return sameStep(header, response) && outcome.headerEventId === header.id && digest.safeParse(requestDigest).success
        && outcome.requestDigest === requestDigest && outcome.dispatchAttempted === false && outcome.outcome === "completed";
    }) && calls.every((call, index) => {
      const result = results[index]!;
      const { toolCallId } = JSON.parse(call.meta_json);
      const outcome = JSON.parse(result.meta_json);
      return sameStep(call, result) && typeof toolCallId === "string" && toolCallId.length > 0
        && outcome.toolCallId === toolCallId && ["OK", "ERROR", "DENIED"].includes(outcome.outcome);
    });
  } catch { return false; }
}

export function writeSessionReplayReceipt(session: Pick<SessionService, "sessionId" | "recordProjectedEvidence" | "readEvents">, receipt: SessionReplayReceipt): void {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success || parsed.data.sessionId !== session.sessionId
    || (parsed.data.result === "reproduced" && !matchesChildEvidence(session.readEvents(), parsed.data))) throw new Error(PROBLEM);
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: AUDIT_TYPE, version: VERSION, replay: parsed.data } });
}

export function readSessionReplayReceipt(rows: readonly ReplayRow[]): { receipt: SessionReplayReceipt | null; problem: string | null } {
  let receipt: SessionReplayReceipt | null = null;
  for (const [index, row] of rows.entries()) {
    if (row.event_type !== "audit" || !row.meta_json.includes(AUDIT_TYPE)) continue;
    let meta: { auditType?: unknown; version?: unknown; replay?: unknown } | null;
    try { meta = JSON.parse(row.meta_json); } catch { return { receipt: null, problem: PROBLEM }; }
    if (meta?.auditType !== AUDIT_TYPE) continue;
    const parsed = receiptSchema.safeParse(meta.replay);
    const envelope = extractEnvelope(row.meta_json);
    const close = rows[index + 1];
    if (receipt !== null || meta.version !== VERSION || !parsed.success || parsed.data.sessionId !== row.session_id
      || envelope === null || envelope.sessionId !== row.session_id || envelope.synthetic || envelope.turn !== null
      || envelope.step !== null || envelope.surface.op !== "none" || index !== rows.length - 2
      || close?.event_type !== "session/close" || close.session_id !== row.session_id
      || !matchesChildEvidence(rows, parsed.data)) return { receipt: null, problem: PROBLEM };
    receipt = parsed.data;
  }
  return { receipt, problem: null };
}

export function renderSessionReplayReceipt(receipt: SessionReplayReceipt): string[] {
  const result = receipt.divergence === null ? receipt.result : `diverged at step ${receipt.divergence.step}`;
  const lines = [`Recorded replay of session ${receipt.sourceSessionId} ${result}.`,
    `Compared ${receipt.requests} model request(s) and ${receipt.calls} tool call(s).`,
    `Source head digest ${receipt.sourceHead}.`, `Recorded full harness digest ${receipt.sourceHarness ?? "unavailable"}.`,
    `Current workspace harness digest ${receipt.currentHarness ?? "unavailable"}.`];
  if (receipt.reason !== null) lines.push(`Reason ${receipt.reason}.`);
  if (receipt.divergence !== null) {
    const { kind, fields, expected, actual } = receipt.divergence;
    lines.push(`Changed ${kind} fields ${fields.join(", ")}.`, `Expected digest ${expected ?? "unavailable"}.`,
      `Actual digest ${actual ?? "unavailable"}.`);
  }
  return lines;
}
