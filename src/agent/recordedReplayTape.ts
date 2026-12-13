import { z } from "zod";
import { NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOK_LIMITS } from "../extensions/nativeCommandHookConfig.js";
import { AUTHZ_DECISION_AUDIT_TYPE, authzDecisionLogEntrySchema } from "../governor/decisionLog.js";
import { harnessRowsOf, type HarnessRow } from "../harness/harnessRows.js";
import { LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import type { RetryPolicyConfig } from "../llm/retryPolicy.js";
import { OVERFLOW_DECISION_AUDIT } from "../session/overflowRetryRule.js";
import { ROUTE_FAILOVER_AUDIT } from "../session/routeFailoverRule.js";
import type { StreamChunk } from "../llm/streamChunk.js";
import { toolCallId } from "../llm/streamChunk.js";
import { canonicalToolSchemaBytes, type ToolSchema } from "../llm/request/requestSpec.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { RequestResponseMeta } from "../session/requestOutcomeMeta.js";
import type { SessionEventHistory } from "../session/sessionEventHistory.js";
import { extractEnvelope, type SessionEnvelope } from "../session/sessionTypes.js";
import { readTurnEndMeta } from "../session/turnLifecycleMeta.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { compactionSummaryRows } from "./compaction/summaryPrompt.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "./nativeToolCapabilities.js";
import type { RecordedReplayResponse } from "./recordedReplayModel.js";
import { recordedFailedAttempts, recordedRetryConfig, RetryRefused, type RecordedFailedAttempt } from "./recordedReplayRetry.js";
import { checkFullCapture, checkSpilledResult, isFullCaptureCommitment, isToolResultSpillCommitment, type FullCaptureStatus, type SpillDifference } from "./recordedReplaySpill.js";
import type { ToolCallOutcome } from "./toolSeam.js";

const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_TAPE_BYTES = 32 * 1024 * 1024;
const MAX_STEPS = 2_000;
const MAX_ROWS = 50_000;

export class ReplayUnavailable extends Error {
  constructor(readonly reason: string) { super(reason); }
}

type Read = ((row: EvidenceEvent) => Buffer) & { readonly workspace: string; account(bytes: number): void };

function payloadReader(workspace: string): Read {
  let total = 0;
  const account = (bytes: number): void => {
    total += bytes;
    if (total > MAX_TAPE_BYTES) throw new ReplayUnavailable("over-tape-limit");
  };
  return Object.assign((row: EvidenceEvent) => {
    const loaded = readEventPayload(workspace, row, { maxBytes: MAX_PAYLOAD_BYTES });
    if (loaded.status !== "ok") throw new ReplayUnavailable(loaded.status === "pruned" ? "missing-payload" : loaded.reason);
    account(loaded.bytes.length);
    return loaded.bytes;
  }, { workspace, account });
}

function textPayload(bytes: Buffer): string {
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) throw new ReplayUnavailable("unsupported-history");
  return text;
}

const sha = z.string().regex(/^[0-9a-f]{64}$/);
const shortString = z.string().min(1).max(512);
const nonnegative = z.number().int().nonnegative();
const usageSchema = z.object({
  reported: z.boolean(), complete: z.boolean(), inputTokens: nonnegative, outputTokens: nonnegative,
  cacheReadTokens: nonnegative.nullable(), cacheWriteTokens: nonnegative.nullable(), reasoningTokens: nonnegative.nullable()
});
const responseSchema = z.object({
  headerEventId: shortString, requestDigest: sha, providerId: shortString, adapterId: shortString, adapterVersion: nonnegative,
  turn: nonnegative, step: nonnegative, outcome: z.literal("completed"), finishReason: z.enum(["stop", "tool_calls"]),
  httpStatus: z.number().int().min(200).max(299), durationMs: nonnegative, dispatchAttempted: z.literal(true).optional(),
  usage: usageSchema, blocks: z.array(z.object({ eventId: shortString, ordinal: nonnegative, kind: z.enum(["text", "tool_use"]),
    status: z.literal("completed"), reason: z.null() })).max(128)
});
const toolsSchema = z.array(z.strictObject({
  name: shortString, description: z.string().max(65_536), parameters: z.record(z.string(), z.unknown()), modelAlias: shortString.optional()
})).max(512);
const callSchema = z.object({
  toolCallId: shortString, toolName: shortString, argsSha256: sha, dispatch: z.literal("native"), parentToken: z.null(),
  gemini: z.never().optional(), providerName: z.never().optional()
});
const resultSchema = z.object({
  toolCallId: shortString, outcome: z.enum(["OK", "ERROR", "DENIED"]),
  exitCode: z.number().int().nullable(), timedOut: z.literal(false), denied: z.boolean(), spilled: z.unknown()
});
const hookSchema = z.object({
  schemaVersion: z.literal("2026-11-24"), event: z.enum(NATIVE_COMMAND_HOOK_EVENTS), hooksSha256: sha.nullable(),
  sessionId: shortString.nullable(), callId: shortString.nullish(), toolName: shortString.nullish(),
  preApproval: z.boolean().optional(), hook: shortString.nullable(), commandSha256: sha.nullable(),
  decision: z.enum(["deny", "ask", "abstain", "not-run"]), ignored: z.array(z.enum(["allow", "approve"])).max(3),
  code: z.enum(["HOOKS_INVALID", "HOOKS_UNTRUSTED", "INPUT_TOO_LARGE"]).optional(),
  exitCode: z.number().int().nullable().optional(), terminatedBy: shortString.nullable().optional(), durationMs: nonnegative.optional()
});
const humanAnswerSchema = z.object({
  schemaVersion: z.literal("2026-10-07"), tool: z.literal("ask_user"), sessionId: shortString, callId: shortString,
  questionId: shortString, questionSha256: sha, answerSha256: sha, questionCount: nonnegative.min(1)
});
const authorizationAuditSchema = z.object({
  toolName: shortString, callId: shortString, agentId: shortString, decisionId: shortString, decision: z.boolean(),
  ownerStep: z.object({ sessionId: shortString, turn: nonnegative, step: nonnegative, callId: shortString }),
});
const authorizationPayloadSchema = z.object({ auditType: z.literal(AUTHZ_DECISION_AUDIT_TYPE), entry: authzDecisionLogEntrySchema });
const delegationLinkSchema = z.object({ childRunAs: shortString, childSessionId: shortString, packetId: shortString });
const delegationTools = new Set(NATIVE_DELEGATION_CAPABILITIES.map(tool => tool.name));

type StepKey = `${number}:${number}`;
type Span = { rows: EvidenceEvent[]; harness: HarnessRow | null };
type VerifiedStore = Pick<SessionEventHistory, "events" | "sessions">;

interface RecordedReplayTool {
  readonly id: string;
  readonly name: string;
  readonly argsDigest: string;
  readonly decisionAfterSeq: number;
  readonly resultSeq: number;
  readonly resultSha: string;
  readonly result: ToolCallOutcome;
  readonly delegationRunAs: string | null;
  /** Set when this build's spill policy would not reproduce the recorded preview. */
  readonly spill: SpillDifference | null;
}

export interface RecordedReplayStep extends RecordedReplayResponse {
  readonly index: number;
  readonly turn: number;
  readonly step: number;
  readonly harness: NonNullable<HarnessRow["record"]>;
  readonly harnessDigest: string;
  readonly messages: readonly string[];
  readonly schemas: readonly ToolSchema[] | null;
  readonly tools: readonly RecordedReplayTool[];
  readonly endingDigest: string;
  /** Request-boundary retries before the final, successful attempt, in recorded order. */
  readonly failures: readonly RecordedFailedAttempt[];
  /** HL-20: each kept shell capture of this step and what the verified read found (replay runs no shell). */
  readonly fullCaptures: readonly { readonly callId: string; readonly status: FullCaptureStatus }[];
}

export interface RecordedReplayTape {
  readonly prompt: string;
  readonly steps: readonly RecordedReplayStep[];
  readonly turns: readonly RecordedReplayStep[][];
  readonly decisions: Readonly<{ approvals: number; hooks: number; subagents: number; humanAnswers: number }>;
  /** The route's retry policy configuration rebuilt from the signed run settings; only read when the trace retried. */
  readonly retry: RetryPolicyConfig | undefined;
}

export function replayArgsDigest(raw: string): string {
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new ReplayUnavailable("unsupported-history"); }
  return sha256Hex(canonicalize(value));
}

function one(rows: readonly EvidenceEvent[], type: EvidenceEvent["event_type"]): EvidenceEvent {
  const matched = rows.filter(row => row.event_type === type);
  if (matched.length !== 1) throw new ReplayUnavailable("unsupported-history");
  return matched[0]!;
}

function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ReplayUnavailable("unsupported-history");
  return parsed.data;
}

function addHistoryRow(spans: Map<StepKey, Span>, endings: number[], row: EvidenceEvent, harness: HarnessRow | null): void {
  const envelope = extractEnvelope(row.meta_json);
  if (row.event_type === "tool/spill-commitment" && !isToolResultSpillCommitment(row) && !isFullCaptureCommitment(row)) throw new ReplayUnavailable("unsupported-spill");
  const meta = JSON.parse(row.meta_json);
  if (row.event_type === "request/failure" && meta.failure?.code === LLM_FAILURE_CODE.CONTEXT_WINDOW_EXCEEDED) {
    throw new ReplayUnavailable("unsupported-overflow-retry");
  }
  if (row.event_type === "audit" && meta.auditType === OVERFLOW_DECISION_AUDIT) throw new ReplayUnavailable("unsupported-overflow-retry");
  if (row.event_type === "audit" && meta.auditType === ROUTE_FAILOVER_AUDIT) throw new ReplayUnavailable("unsupported-failover");
  if (envelope === null || envelope.synthetic || ["loop/compact", "loop/cancel", "loop/veto",
    "user/attachment", "session/recovered", "session/migration"].includes(row.event_type)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  if (envelope.surface.op !== "none" && !["system/prompt", "user/message", "assistant/block", "tool/call", "tool/result"].includes(row.event_type)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  if (row.event_type === "audit") {
    if (meta.auditType === "NATIVE_REPLAY_RESULT" || meta.phase === "check-start" ||
        (Array.isArray(meta.argumentCoercions) && meta.argumentCoercions.length > 0)) throw new ReplayUnavailable("unsupported-history");
  }
  if (row.event_type === "session/open" && "parentSession" in JSON.parse(row.meta_json)) throw new ReplayUnavailable("unsupported-history");
  if (row.event_type === "turn/end") {
    if (envelope.turn === null || JSON.parse(row.meta_json).reason !== "complete") throw new ReplayUnavailable("unsupported-history");
    endings.push(envelope.turn);
  }
  if (envelope.turn === null || envelope.step === null) {
    if (["request/header", "request/response", "request/failure", "loop/retry", "tool/call", "tool/result"].includes(row.event_type)) throw new ReplayUnavailable("unsupported-history");
    return;
  }
  const key: StepKey = `${envelope.turn}:${envelope.step}`;
  const span = spans.get(key) ?? { rows: [], harness: null };
  span.rows.push(row);
  if (row.event_type === "request/header") span.harness = harness;
  spans.set(key, span);
}

function stepSchemas(rows: readonly EvidenceEvent[], header: RecordedReplayResponse["header"], read: Read): readonly ToolSchema[] | null {
  if (header.toolSchemaEventId === null) return null;
  const row = rows.find(candidate => candidate.event_type === "request/tools" && candidate.id === header.toolSchemaEventId);
  if (row === undefined || row.payload_sha256 !== header.toolSchemaSha256) throw new ReplayUnavailable("unsupported-history");
  const bytes = read(row);
  const schemas = parse(toolsSchema, JSON.parse(bytes.toString("utf8")));
  if (!canonicalToolSchemaBytes(schemas as ToolSchema[]).equals(bytes)) throw new ReplayUnavailable("unsupported-history");
  return schemas as ToolSchema[];
}

function recordedTool(call: EvidenceEvent, result: EvidenceEvent | undefined, schemas: readonly ToolSchema[] | null,
  text: string, read: Read, previous: RecordedReplayTool | undefined, commitments: readonly EvidenceEvent[]): RecordedReplayTool {
  const callMeta = parse(callSchema, JSON.parse(call.meta_json));
  if (!result || !schemas?.some(schema => schema.name === callMeta.toolName) || callMeta.argsSha256 !== call.payload_sha256) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const resultMeta = parse(resultSchema, JSON.parse(result.meta_json));
  if (resultMeta.toolCallId !== callMeta.toolCallId) throw new ReplayUnavailable("unsupported-history");
  if ((resultMeta.outcome === "DENIED") !== resultMeta.denied) throw new ReplayUnavailable("inconsistent-record");
  const argsDigest = replayArgsDigest(text);
  const runAs: unknown = callMeta.toolName === "delegate" ? JSON.parse(text)?.runAs : null;
  // Call rows are written as a batch. The previous result is the next unambiguous execution boundary.
  const decisionAfterSeq = Math.max(extractEnvelope(call.meta_json)!.seq, previous?.resultSeq ?? 0);
  const content = read(result);
  const committed = commitments.filter(row => JSON.parse(row.meta_json).toolCallId === callMeta.toolCallId);
  const spilled = checkSpilledResult(read.workspace, result, committed[0], content);
  if (spilled.status === "refused") throw new ReplayUnavailable(spilled.reason);
  if (committed.length > (spilled.status === "checked" ? 1 : 0)) throw new ReplayUnavailable("inconsistent-record");
  if (spilled.status === "checked") read.account(spilled.bytes);
  return { id: callMeta.toolCallId, name: callMeta.toolName, argsDigest, decisionAfterSeq, resultSeq: extractEnvelope(result.meta_json)!.seq,
    resultSha: result.payload_sha256, result: { outcome: resultMeta.outcome, exitCode: resultMeta.exitCode, timedOut: false,
      denied: resultMeta.denied, content }, delegationRunAs: typeof runAs === "string" ? runAs.trim() : null,
    spill: spilled.status === "checked" ? spilled.difference : null };
}

function recordedBlocks(rows: readonly EvidenceEvent[], response: RequestResponseMeta, schemas: readonly ToolSchema[] | null, read: Read) {
  const blockRows = rows.filter(row => row.event_type === "assistant/block" || row.event_type === "tool/call");
  const resultRows = rows.filter(row => row.event_type === "tool/result");
  const commitments = rows.filter(row => row.event_type === "tool/spill-commitment" && !isFullCaptureCommitment(row));
  const chunks: StreamChunk[] = [];
  const tools: RecordedReplayTool[] = [];
  if (blockRows.length !== response.blocks.length) throw new ReplayUnavailable("unsupported-history");
  for (const [index, ref] of response.blocks.entries()) {
    const row = blockRows[index]!;
    if (row.id !== ref.eventId || index !== ref.ordinal) throw new ReplayUnavailable("unsupported-history");
    const text = textPayload(read(row));
    chunks.push({ type: "block-start", index, blockKind: ref.kind });
    if (ref.kind === "text" && row.event_type === "assistant/block" && !("gemini" in JSON.parse(row.meta_json))) {
      chunks.push({ type: "text-delta", index, text }, { type: "block-end", index, block: { kind: "text", text } });
    } else if (ref.kind === "tool_use" && row.event_type === "tool/call") {
      const tool = recordedTool(row, resultRows[tools.length], schemas, text, read, tools.at(-1), commitments);
      tools.push(tool);
      const id = toolCallId(tool.id);
      chunks.push({ type: "tool-call-delta", index, id, name: tool.name, argumentsDelta: text },
        { type: "block-end", index, block: { kind: "tool_use", id, name: tool.name, arguments: text } });
    } else throw new ReplayUnavailable("unsupported-history");
  }
  if (tools.length !== resultRows.length) throw new ReplayUnavailable("unsupported-history");
  if (commitments.some(row => !tools.some(tool => tool.id === JSON.parse(row.meta_json).toolCallId))) {
    throw new ReplayUnavailable("inconsistent-record");
  }
  // HL-20: a kept shell capture is history only when it names a call of this step; any other is refused as before.
  if (rows.some(row => isFullCaptureCommitment(row) && !tools.some(tool => tool.id === JSON.parse(row.meta_json).callId))) {
    throw new ReplayUnavailable("unsupported-spill");
  }
  const fullCaptures = rows.filter(isFullCaptureCommitment)
    .map(row => ({ callId: String(JSON.parse(row.meta_json).callId), status: checkFullCapture(read.workspace, row) }));
  const u = response.usage;
  if (u.reported && u.complete) chunks.push({ type: "usage", usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens,
    ...(u.cacheReadTokens === null ? {} : { cacheReadTokens: u.cacheReadTokens }),
    ...(u.cacheWriteTokens === null ? {} : { cacheWriteTokens: u.cacheWriteTokens }),
    ...(u.reasoningTokens === null ? {} : { reasoningTokens: u.reasoningTokens }) } });
  chunks.push({ type: "finish", reason: { kind: response.finishReason } });
  return { chunks, tools, fullCaptures };
}

function loadStep(span: Span, index: number, prompts: ReadonlySet<string>, read: Read): RecordedReplayStep {
  const { rows, harness } = span;
  if (!harness?.record?.run || !harness.harnessDigest) throw new ReplayUnavailable("missing-harness");
  if (harness.record.run.fallbackRoutes.length) throw new ReplayUnavailable("unsupported-failover");
  if (harness.record.run.settings.toolMode === "code"
      || harness.record.run.settings.validation !== null || harness.record.run.settings.runLimits !== null) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const headers = rows.filter(row => row.event_type === "request/header").map(row => ({ row, meta: parseRequestHeaderMeta(row.meta_json) }));
  if (headers.length === 0) throw new ReplayUnavailable("unsupported-history");
  const headerRow = headers.at(-1)!.row;
  const header = headers.at(-1)!.meta;
  const response = parse(responseSchema, JSON.parse(one(rows, "request/response").meta_json));
  const envelope = extractEnvelope(headerRow.meta_json)!;
  if (!header || !prompts.has(header.systemPromptEventId) || response.headerEventId !== headerRow.id ||
      response.requestDigest !== header.requestDigest || response.providerId !== header.providerId ||
      envelope.turn !== response.turn || envelope.step !== response.step) throw new ReplayUnavailable("unsupported-history");
  const started = one(rows, "step/start");
  const ended = one(rows, "step/end");
  if (rows.indexOf(started) >= rows.indexOf(headers[0]!.row) || rows.indexOf(ended) <= rows.indexOf(headerRow)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  let failures: RecordedFailedAttempt[];
  try { failures = recordedFailedAttempts(rows, headers.map(({ row, meta }) => ({ row, meta: meta! }))); }
  catch (error) { throw error instanceof RetryRefused ? new ReplayUnavailable(error.reason) : error; }
  // A retry asks the same question again: the same prompt, route and offered tools.
  if (headers.some(({ meta }) => meta === null || !prompts.has(meta.systemPromptEventId) || meta.toolSchemaSha256 !== header?.toolSchemaSha256
      || meta.providerId !== header?.providerId || meta.model !== header?.model) || failures.some(({ header: failed }) =>
      failed.toolSchemaEventId !== null && !rows.some(row => row.id === failed.toolSchemaEventId && row.payload_sha256 === failed.toolSchemaSha256))) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const schemas = stepSchemas(rows, header, read);
  const messages = rows.filter(row => row.event_type === "user/message").map(row => {
    if (extractEnvelope(row.meta_json)?.surface.op !== "append") throw new ReplayUnavailable("unsupported-history");
    return textPayload(read(row));
  });
  return { header, response, index, turn: response.turn, step: response.step, harness: harness.record,
    harnessDigest: harness.harnessDigest, messages, schemas, endingDigest: replayStepEndingDigest(ended), failures,
    ...recordedBlocks(rows, response, schemas, read) };
}

export function replayStepEndingDigest(row: EvidenceEvent): string {
  const envelope = extractEnvelope(row.meta_json);
  const meta = JSON.parse(row.meta_json);
  return sha256Hex(canonicalize([envelope?.turn ?? null, envelope?.step ?? null, meta.stopReason ?? null, meta.usage ?? null]));
}

function decisionToolKey(turn: number | null, step: number | null, id: string): string {
  return `${turn}:${step}:${id}`;
}

function matchesDecisionTool(tool: RecordedReplayTool | undefined, name: string | null, seq: number): tool is RecordedReplayTool {
  return tool !== undefined && (name === null || name === tool.name) && tool.decisionAfterSeq < seq && seq < tool.resultSeq;
}

function deniedResult(tool: RecordedReplayTool): boolean {
  return tool.result.outcome === "DENIED" && tool.result.denied;
}

function checkHookDecision(meta: unknown, envelope: SessionEnvelope, tools: ReadonlyMap<string, RecordedReplayTool>): void {
  const hook = parse(hookSchema, meta);
  const refusal = hook.code !== undefined;
  const toolHook = ["PreToolUse", "PermissionRequest", "PostToolUse"].includes(hook.event);
  const hookNumber = hook.hook?.startsWith(`${hook.event} #`) ? Number(hook.hook.slice(hook.event.length + 2)) : NaN;
  if ((hook.sessionId !== null && hook.sessionId !== envelope.sessionId)
      || (hook.decision === "ask" && hook.event !== "PermissionRequest")
      || (hook.event === "PreToolUse") !== (hook.preApproval !== undefined)
      || (refusal
        ? hook.hook !== null || hook.commandSha256 !== null || hook.ignored.length !== 0
          || !["deny", "not-run"].includes(hook.decision) || hook.exitCode !== undefined
          || hook.terminatedBy !== undefined || hook.durationMs !== undefined
        : !Number.isInteger(hookNumber) || hookNumber < 1 || hookNumber > NATIVE_COMMAND_HOOK_LIMITS.handlers
          || hook.hook !== `${hook.event} #${hookNumber}`
          || hook.hooksSha256 === null || hook.commandSha256 === null || hook.decision === "not-run"
          || hook.exitCode === undefined || hook.terminatedBy === undefined || hook.durationMs === undefined)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  if (toolHook) {
    const tool = hook.callId == null ? undefined : tools.get(decisionToolKey(envelope.turn, envelope.step, hook.callId));
    if (hook.toolName == null || !matchesDecisionTool(tool, hook.toolName, envelope.seq)) {
      throw new ReplayUnavailable("inconsistent-record");
    }
    if ((hook.event === "PreToolUse" || hook.event === "PermissionRequest") && hook.decision === "deny" && !deniedResult(tool)) {
      throw new ReplayUnavailable("inconsistent-record");
    }
  } else if (hook.callId != null || hook.toolName != null) {
    throw new ReplayUnavailable("unsupported-history");
  }
}

type ApprovalPair = { tool: RecordedReplayTool; request: SessionEnvelope; answered: boolean };

function recordApprovalDecision(row: EvidenceEvent, tools: ReadonlyMap<string, RecordedReplayTool>, approvals: Map<string, ApprovalPair>): void {
  const envelope = extractEnvelope(row.meta_json)!;
  if (row.event_type === "approval/request") {
    const request = readApprovalRequestMeta(row.meta_json);
    const tool = request === null ? undefined : tools.get(decisionToolKey(request.turn, request.step, request.toolCallId));
    const coercions: unknown = JSON.parse(row.meta_json).argumentCoercions;
    if (!request || request.turn !== envelope.turn || request.step !== envelope.step || approvals.has(request.approvalId)
        || (coercions !== undefined && (!Array.isArray(coercions) || coercions.length > 0))) {
      throw new ReplayUnavailable("unsupported-history");
    }
    if (!matchesDecisionTool(tool, request.toolName, envelope.seq)) throw new ReplayUnavailable("inconsistent-record");
    approvals.set(request.approvalId, { tool, request: envelope, answered: false });
    return;
  }
  const answer = readApprovalAnswerMeta(row.meta_json);
  const pair = answer && approvals.get(answer.approvalId);
  if (!answer || !pair || pair.answered || answer.turn !== envelope.turn || answer.step !== envelope.step
      || pair.request.turn !== envelope.turn || pair.request.step !== envelope.step
      || envelope.seq <= pair.request.seq || envelope.seq >= pair.tool.resultSeq) {
    throw new ReplayUnavailable("unsupported-history");
  }
  if (answer.answer !== "allow" && !deniedResult(pair.tool)) throw new ReplayUnavailable("inconsistent-record");
  pair.answered = true;
}

function delegationBounds(rows: readonly EvidenceEvent[], tool: RecordedReplayTool) {
  const links = rows.filter(row => (row.event_type === "agent_delegation_started" || row.event_type === "agent_delegation_completed")
    && matchesDecisionTool(tool, "delegate", extractEnvelope(row.meta_json)!.seq));
  const [opened, closed] = links;
  if (links.length !== 2 || opened?.event_type !== "agent_delegation_started" || closed?.event_type !== "agent_delegation_completed") {
    throw new ReplayUnavailable("inconsistent-record");
  }
  const start = delegationLinkSchema.extend({ governedAs: shortString }).safeParse(JSON.parse(opened.meta_json));
  const finish = delegationLinkSchema.extend({ settledAs: z.literal("reported") }).safeParse(JSON.parse(closed.meta_json));
  if (!start.success || !finish.success || start.data.childRunAs !== tool.delegationRunAs || start.data.childRunAs !== finish.data.childRunAs
      || start.data.childSessionId !== finish.data.childSessionId || start.data.packetId !== finish.data.packetId) {
    throw new ReplayUnavailable("inconsistent-record");
  }
  return { child: start.data.childSessionId, governedAs: start.data.governedAs, opened, closed };
}

function completedChild(events: readonly EvidenceEvent[], first: EvidenceEvent, last: EvidenceEvent, governedAs: string): boolean {
  const turn = events.filter(row => row.event_type === "turn/end").at(-1);
  return JSON.parse(first.meta_json).agentId === governedAs && JSON.parse(last.meta_json).reason === "completed"
    && turn !== undefined && readTurnEndMeta(turn.meta_json)?.reason === "complete";
}

function checkDelegatedResults(spans: ReadonlyMap<StepKey, Span>, steps: readonly RecordedReplayStep[], read: Read, store: VerifiedStore): number {
  const calls = steps.flatMap(step => step.tools.filter(tool => delegationTools.has(tool.name) && !deniedResult(tool))
    .map(tool => ({ rows: spans.get(`${step.turn}:${step.step}`)!.rows, tool })));
  // These result formats have no one-shot child binding in their recorded call.
  if (calls.some(({ tool }) => tool.name !== "delegate")) throw new ReplayUnavailable("inconsistent-record");
  const delegated = calls.filter(({ tool }) => tool.result.outcome === "OK");
  if (delegated.length === 0) return 0;
  const sealed = new Set(store.sessions.filter(record => record.ended_ts !== null).map(record => record.session_id));
  const order = new Map(store.events.map((row, index) => [row.id, index]));
  const evidence = new Map<string, EvidenceEvent[]>();
  for (const row of store.events) {
    if (!sealed.has(row.session_id)) continue;
    const session = evidence.get(row.session_id);
    if (session === undefined) evidence.set(row.session_id, [row]);
    else session.push(row);
  }
  for (const { rows, tool } of delegated) {
    const { child, governedAs, opened, closed } = delegationBounds(rows, tool);
    const events = evidence.get(child), first = events?.[0], last = events?.at(-1);
    if (events === undefined || first?.event_type !== "session/open" || last?.event_type !== "session/close"
        || !(order.get(opened.id)! < order.get(first.id)! && order.get(last.id)! < order.get(closed.id)!)) {
      throw new ReplayUnavailable("inconsistent-record");
    }
    if (!completedChild(events, first, last, governedAs)) throw new ReplayUnavailable("inconsistent-record");
    const inSummary = compactionSummaryRows(events);
    const text = events.filter(row => row.event_type === "assistant/block" && !inSummary(row) && JSON.parse(row.meta_json).blockKind === "text")
      .map(row => textPayload(read(row))).join("\n");
    if (sha256Hex(text) !== tool.resultSha) throw new ReplayUnavailable("inconsistent-record");
  }
  return delegated.length;
}

/** Built-in authorization bookkeeping corroborates the call and records the same final outcome. */
function checkAuthorizationAudit(row: EvidenceEvent, meta: unknown, tools: ReadonlyMap<string, RecordedReplayTool>, read: Read): void {
  const parsed = authorizationAuditSchema.safeParse(meta);
  if (!parsed.success) throw new ReplayUnavailable("inconsistent-record");
  const audit = parsed.data, envelope = extractEnvelope(row.meta_json)!;
  const tool = tools.get(decisionToolKey(envelope.turn, envelope.step, audit.callId));
  if (audit.ownerStep.callId !== audit.callId || audit.ownerStep.sessionId !== envelope.sessionId
      || audit.ownerStep.turn !== envelope.turn || audit.ownerStep.step !== envelope.step
      || !matchesDecisionTool(tool, audit.toolName, envelope.seq)
      || (audit.decision ? tool.result.denied : !deniedResult(tool))) {
    throw new ReplayUnavailable("inconsistent-record");
  }
  const bytes = read(row);
  let payload: unknown;
  try { payload = JSON.parse(textPayload(bytes)); }
  catch { throw new ReplayUnavailable("inconsistent-record"); }
  const signed = authorizationPayloadSchema.safeParse(payload);
  if (!signed.success) throw new ReplayUnavailable("inconsistent-record");
  const { entry } = signed.data;
  if (entry.decisionId !== audit.decisionId || entry.decision !== audit.decision || entry.subject.id !== audit.agentId
      || entry.action.properties.tool !== audit.toolName || entry.resource.id !== audit.toolName
      || (entry.context.sessionId !== null && entry.context.sessionId !== envelope.sessionId)) {
    throw new ReplayUnavailable("inconsistent-record");
  }
}

/** Take decisions only from rows that bind to this verified session and its recorded tool results. */
function recordedDecisions(rows: readonly EvidenceEvent[], steps: readonly RecordedReplayStep[], read: Read): Omit<RecordedReplayTape["decisions"], "subagents"> {
  const tools = new Map<string, RecordedReplayTool>();
  for (const step of steps) {
    for (const tool of step.tools) {
      const key = decisionToolKey(step.turn, step.step, tool.id);
      if (tools.has(key)) throw new ReplayUnavailable("unsupported-history");
      tools.set(key, tool);
    }
  }
  const approvals = new Map<string, ApprovalPair>();
  const humanAnswers = new Set<string>();
  let hooks = 0;
  for (const row of rows) {
    if (row.event_type === "approval/request" || row.event_type === "approval/answer") {
      read(row);
      recordApprovalDecision(row, tools, approvals);
    } else if (row.event_type === "audit") {
      const meta = JSON.parse(row.meta_json);
      if (meta.auditType === "NATIVE_COMMAND_HOOK_RUN") {
        checkHookDecision(meta, extractEnvelope(row.meta_json)!, tools);
        read(row);
        hooks += 1;
      } else if (meta.auditType === AUTHZ_DECISION_AUDIT_TYPE) {
        checkAuthorizationAudit(row, meta, tools, read);
      } else if (meta.auditType === "NATIVE_ASK_USER" && meta.decision === "allow") {
        const answer = parse(humanAnswerSchema, meta);
        const envelope = extractEnvelope(row.meta_json)!;
        const key = decisionToolKey(envelope.turn, envelope.step, answer.callId);
        const tool = tools.get(key);
        if (answer.sessionId !== envelope.sessionId || !matchesDecisionTool(tool, answer.tool, envelope.seq)
            || tool.result.outcome !== "OK" || tool.result.denied || humanAnswers.has(key)) {
          throw new ReplayUnavailable("unsupported-history");
        }
        read(row);
        humanAnswers.add(key);
      } else if (Object.hasOwn(meta, "decision")) {
        throw new ReplayUnavailable("unrecognised-decision");
      }
    }
  }
  if ([...approvals.values()].some(pair => !pair.answered)) throw new ReplayUnavailable("unsupported-history");
  return { approvals: approvals.size, hooks, humanAnswers: humanAnswers.size };
}

/** One retry policy for the whole run, rebuilt from its signed setting; read only when some step retried. */
function tapeRetryConfig(steps: readonly RecordedReplayStep[]): RetryPolicyConfig | undefined {
  if (!steps.some(step => step.failures.length > 0)) return undefined;
  const settings = new Set(steps.map(step => step.harness.run?.settings.retries ?? null));
  if (settings.size !== 1) throw new ReplayUnavailable("unsupported-retry-policy");
  try { return recordedRetryConfig([...settings][0]); }
  catch (error) { throw error instanceof RetryRefused ? new ReplayUnavailable(error.reason) : error; }
}

export function readRecordedReplayTape(workspace: string, rows: readonly EvidenceEvent[], verifiedStore: VerifiedStore): RecordedReplayTape {
  if (rows.length > MAX_ROWS) throw new ReplayUnavailable("over-row-limit");
  if (!rows.some(row => row.event_type === "request/header")) throw new ReplayUnavailable("unsupported-history");
  const read = payloadReader(workspace);
  const prompts = rows.filter(row => row.event_type === "system/prompt");
  if (!prompts.length) throw new ReplayUnavailable("unsupported-history");
  const prompt = read(prompts[0]!);
  for (const row of prompts.slice(1)) {
    if (!read(row).equals(prompt)) throw new ReplayUnavailable("unsupported-history");
  }
  const promptIds = new Set(prompts.map(row => row.id));
  const harnessRows = new Map(harnessRowsOf(rows).map(row => [row.eventId, row]));
  const spans = new Map<StepKey, Span>();
  const endings: number[] = [];
  let harness: HarnessRow | null = null;
  for (const row of rows) {
    harness = harnessRows.get(row.id) ?? harness;
    addHistoryRow(spans, endings, row, harness);
  }
  if (spans.size > MAX_STEPS) throw new ReplayUnavailable("over-step-limit");
  const steps = [...spans.values()].map((span, index) => loadStep(span, index + 1, promptIds, read));
  const turns: RecordedReplayStep[][] = [];
  for (const step of steps) {
    if (step.turn === turns.length + 1 && step.step === 1 && step.messages.length > 0) turns.push([]);
    const turn = turns.at(-1);
    if (!turn || step.turn !== turns.length || step.step !== turn.length + 1) throw new ReplayUnavailable("unsupported-history");
    turn.push(step);
  }
  if (endings.length !== turns.length || endings.some((turn, i) => turn !== i + 1)) throw new ReplayUnavailable("unsupported-history");
  const decisions = recordedDecisions(rows, steps, read);
  const subagents = checkDelegatedResults(spans, steps, read, verifiedStore);
  return { prompt: textPayload(prompt), steps, turns, decisions: { ...decisions, subagents }, retry: tapeRetryConfig(steps) };
}
