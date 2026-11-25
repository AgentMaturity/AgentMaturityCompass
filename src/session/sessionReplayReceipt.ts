import { z } from "zod";
import type { EvidenceEvent } from "../types.js";
import type { SessionService } from "./sessionService.js";
import { extractEnvelope } from "./sessionTypes.js";
import { RUN_SETTING_NAMES } from "../harness/harnessRecord.js";

const AUDIT_TYPE = "NATIVE_REPLAY_RESULT";
const VERSION = 2;
const RECORDED = "reproduced (with recorded decisions)";
const PROBLEM = "Replay record is invalid.";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sessionId = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
const count = z.number().int().nonnegative();
const fields = {
  model: ["requestDigest"], tool: ["callId", "toolName", "arguments", "callCount", "spillDecision", "spillPreview"],
  harness: ["agentId", "amcVersion", "folderTrust", "instructionFiles", "hooks", "skills", "toolsConfig", "actionPolicy",
    "approvalPolicy", "budgets", "compiledPolicy", "managedFloor", "mcpServers", "subagents", "agentResources", "sandbox", "toolSchema"],
  loop: ["turnEnding", "stepCount", "toolResults"],
  retry: ["attempt", "decision", "delaySource", "delayMs", "attemptsRemaining", "policyMode", "retryable"]
};
const unavailable = ["missing-harness", "unsupported-history", "missing-payload", "expired-spill", "unsupported-spill", "unreadable-harness",
  "request-preparation", "incomplete-replay", "unsafe-payload", "payload-too-large", "payload-key-unavailable", "payload-unreadable",
  "inconsistent-record", "unrecognised-decision", "over-row-limit", "over-step-limit", "over-tape-limit",
  "unsupported-failover", "unsupported-overflow-retry", "unsupported-partial-reply", "unsupported-retry-policy", "composition-differs"] as const;
const harnessParts = [...fields.harness, "model", "fallbackRoutes", "providerParams", "loopSettings", "systemPrompt", "offeredTools",
  "composition", "historyRule", "encoder", ...RUN_SETTING_NAMES];
const sourceAuthority = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("explicit-pin"), fingerprint: digest, trustListId: z.null() }),
  z.strictObject({ kind: z.literal("trust-list"), fingerprint: digest, trustListId: sessionId }),
  z.strictObject({ kind: z.literal("self-reported"), fingerprint: digest, trustListId: z.null() })
]);
const decisions = z.strictObject({ approvals: count, hooks: count, subagents: count, humanAnswers: count });
const divergenceReasons = { harness: "harness-changed", model: "request-changed", tool: "tool-changed", loop: "loop-changed",
  retry: "retry-changed" } as const;

export interface SessionReplayReceipt {
  readonly sessionId: string;
  readonly sourceSessionId: string;
  readonly sourceHead: string;
  /** Full recorded harness digest, including archived run inputs. */
  readonly sourceHarness: string | null;
  /** Current source-workspace harness digest, excluding run inputs. */
  readonly currentHarness: string | null;
  readonly result: "reproduced" | typeof RECORDED | "diverged" | "cannot replay";
  /** Available from version 2. Version 1 did not record these facts. */
  readonly sourceAuthority?: z.infer<typeof sourceAuthority>;
  readonly sourceStoreHead?: string;
  readonly decisions?: z.infer<typeof decisions>;
  readonly replayHarness?: string | null;
  readonly harnessDifferences?: readonly string[];
  readonly requests: number;
  readonly calls: number;
  /** Failed attempts replayed before a successful one (request-boundary retries); counted in `requests`. Absent means 0. */
  readonly retries?: number;
  readonly divergence: null | {
    readonly step: number;
    /** The attempt within the step, for a retry difference. */
    readonly attempt?: number;
    readonly kind: keyof typeof fields;
    readonly fields: readonly string[];
    readonly expected: string | null;
    readonly actual: string | null;
  };
  readonly reason: string | null;
}

const baseReceipt = z.strictObject({
  sessionId, sourceSessionId: sessionId, sourceHead: digest, sourceHarness: digest.nullable(), currentHarness: digest.nullable(),
  result: z.enum(["reproduced", "diverged", "cannot replay"]), requests: count, calls: count,
  divergence: z.strictObject({ step: count.positive(), attempt: count.positive().optional(), kind: z.enum(["model", "tool", "harness", "loop", "retry"]),
    fields: z.array(z.string().max(32)).min(1).max(16), expected: digest.nullable(), actual: digest.nullable() }).nullable(),
  reason: z.enum([...unavailable, ...Object.values(divergenceReasons)]).nullable()
});

export function isReproducedReplay(result: SessionReplayReceipt["result"]): boolean {
  return result === "reproduced" || result === RECORDED;
}

export function qualifyReplayResult(result: string, authority: SessionReplayReceipt["sourceAuthority"]): string {
  return authority?.kind === "self-reported" ? `${result} (source authority self-reported)` : result;
}

function validResult(receipt: SessionReplayReceipt): boolean {
  if (receipt.sessionId === receipt.sourceSessionId) return false;
  if (isReproducedReplay(receipt.result)) return receipt.requests > 0 && receipt.sourceHarness !== null
    && receipt.currentHarness !== null && receipt.reason === null && receipt.divergence === null;
  if (receipt.result === "cannot replay") return receipt.divergence === null && unavailable.some(reason => reason === receipt.reason);
  const difference = receipt.divergence;
  return difference !== null && receipt.reason === divergenceReasons[difference.kind]
    && difference.fields.every(field => fields[difference.kind].includes(field));
}

const legacyReceipt = baseReceipt.refine(validResult);
const receiptSchema = baseReceipt.extend({
  result: z.enum(["reproduced", RECORDED, "diverged", "cannot replay"]),
  sourceAuthority, sourceStoreHead: digest, decisions, replayHarness: digest.nullable(), retries: count.optional(),
  harnessDifferences: z.array(z.string()).max(harnessParts.length).refine(parts => parts.every(part => harnessParts.includes(part)))
}).refine(receipt => {
  if (!validResult(receipt)) return false;
  const usedRecord = Object.values(receipt.decisions).some(value => value !== 0);
  return isReproducedReplay(receipt.result) ? receipt.replayHarness !== null && (receipt.result === RECORDED) === usedRecord : !usedRecord;
});

type ReplayRow = Pick<EvidenceEvent, "id" | "event_type" | "session_id" | "meta_json">;

function sameStep(left: ReplayRow, right: ReplayRow): boolean {
  const a = extractEnvelope(left.meta_json), b = extractEnvelope(right.meta_json);
  return a !== null && b !== null && !a.synthetic && !b.synthetic && a.sessionId === left.session_id
    && b.sessionId === a.sessionId && a.turn !== null && a.step !== null && b.turn === a.turn && b.step === a.step && b.seq > a.seq;
}

function matchesChildEvidence(rows: readonly ReplayRow[], receipt: SessionReplayReceipt): boolean {
  if (!isReproducedReplay(receipt.result)) return true;
  const byType = (type: ReplayRow["event_type"]) => rows.filter(row => row.event_type === type);
  const headers = byType("request/header"), calls = byType("tool/call"), results = byType("tool/result");
  const outcomes = rows.filter(row => row.event_type === "request/response" || row.event_type === "request/failure");
  const retries = receipt.retries ?? 0;
  if (headers.length !== receipt.requests || outcomes.length !== receipt.requests || calls.length !== receipt.calls
    || results.length !== receipt.calls || byType("request/failure").length !== retries || byType("loop/retry").length !== retries) return false;
  try {
    return headers.every((header, index) => {
      const response = outcomes[index]!;
      const { requestDigest } = JSON.parse(header.meta_json);
      const outcome = JSON.parse(response.meta_json);
      return sameStep(header, response) && outcome.headerEventId === header.id && digest.safeParse(requestDigest).success
        && outcome.requestDigest === requestDigest && outcome.dispatchAttempted === false
        && outcome.outcome === (response.event_type === "request/response" ? "completed" : "failed");
    }) && calls.every((call, index) => {
      const result = results[index]!;
      const { toolCallId } = JSON.parse(call.meta_json);
      const outcome = JSON.parse(result.meta_json);
      return sameStep(call, result) && typeof toolCallId === "string" && toolCallId.length > 0
        && outcome.toolCallId === toolCallId && ["OK", "ERROR", "DENIED"].includes(outcome.outcome);
    });
  } catch (error) { if (error instanceof SyntaxError || error instanceof TypeError) return false; throw error; }
}

export function writeSessionReplayReceipt(session: Pick<SessionService, "sessionId" | "recordProjectedEvidence" | "readEvents">, receipt: SessionReplayReceipt): void {
  const parsed = receiptSchema.safeParse(receipt);
  if (!parsed.success || parsed.data.sessionId !== session.sessionId
    || (isReproducedReplay(parsed.data.result) && !matchesChildEvidence(session.readEvents(), parsed.data))) throw new Error(PROBLEM);
  session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: AUDIT_TYPE, version: VERSION, replay: parsed.data } });
}

export function readSessionReplayReceipt(rows: readonly ReplayRow[]): { receipt: SessionReplayReceipt | null; problem: string | null } {
  let receipt: SessionReplayReceipt | null = null;
  for (const [index, row] of rows.entries()) {
    if (row.event_type !== "audit" || !row.meta_json.includes(AUDIT_TYPE)) continue;
    let meta: { auditType?: unknown; version?: unknown; replay?: unknown } | null;
    try { meta = JSON.parse(row.meta_json); }
    catch (error) { if (error instanceof SyntaxError) return { receipt: null, problem: PROBLEM }; throw error; }
    if (meta?.auditType !== AUDIT_TYPE) continue;
    if (meta.version !== 1 && meta.version !== VERSION) return { receipt: null, problem: PROBLEM };
    const parsed = (meta.version === 1 ? legacyReceipt : receiptSchema).safeParse(meta.replay);
    const envelope = extractEnvelope(row.meta_json);
    const close = rows[index + 1];
    if (receipt !== null || !parsed.success || parsed.data.sessionId !== row.session_id
      || envelope === null || envelope.sessionId !== row.session_id || envelope.synthetic || envelope.turn !== null
      || envelope.step !== null || envelope.surface.op !== "none" || index !== rows.length - 2
      || close?.event_type !== "session/close" || close.session_id !== row.session_id
      || !matchesChildEvidence(rows, parsed.data)) return { receipt: null, problem: PROBLEM };
    receipt = parsed.data;
  }
  return { receipt, problem: null };
}

export function renderSessionReplayReceipt(receipt: SessionReplayReceipt): string[] {
  const result = receipt.divergence === null ? receipt.result : `diverged at step ${receipt.divergence.step}`
    + (receipt.divergence.attempt === undefined ? "" : ` attempt ${receipt.divergence.attempt}`);
  const label = qualifyReplayResult(result, receipt.sourceAuthority);
  const lines = [`Recorded replay of session ${receipt.sourceSessionId} ${label}.`,
    `Compared ${receipt.requests} model request(s) and ${receipt.calls} tool call(s).`,
    ...(receipt.retries ? [`Replayed ${receipt.retries} failed attempt(s) and checked each retry decision.`] : []),
    `Source head digest ${receipt.sourceHead}.`, `Recorded full harness digest ${receipt.sourceHarness ?? "unavailable"}.`,
    `Current workspace harness digest ${receipt.currentHarness ?? "unavailable"}.`];
  const authority = receipt.sourceAuthority;
  if (authority !== undefined) {
    const origin = authority.kind === "trust-list" ? `trust list ${authority.trustListId}`
      : authority.kind === "explicit-pin" ? "explicit monitor pin" : "self-reported";
    lines.push(`Source authority: ${origin}.`, `Source monitor fingerprint ${authority.fingerprint}.`);
  }
  if (receipt.replayHarness !== undefined) lines.push(`Replay harness digest ${receipt.replayHarness ?? "unavailable"}.`);
  if (receipt.harnessDifferences?.length) lines.push(`Harness differs: ${receipt.harnessDifferences.join(", ")}.`);
  if (receipt.decisions !== undefined) {
    const { approvals, hooks, subagents, humanAnswers } = receipt.decisions;
    lines.push(`Decisions taken from the record: ${approvals} approvals, ${hooks} hooks, ${subagents} sub-agent results, ${humanAnswers} human answers.`);
  }
  if (receipt.reason !== null) lines.push(`Reason ${receipt.reason}.`);
  if (receipt.divergence !== null) {
    const { kind, fields, expected, actual } = receipt.divergence;
    lines.push(`Changed ${kind} fields ${fields.join(", ")}.`, `Expected digest ${expected ?? "unavailable"}.`,
      `Actual digest ${actual ?? "unavailable"}.`);
  }
  return lines;
}
