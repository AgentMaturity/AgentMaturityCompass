import { relative } from "node:path";
import { z } from "zod";
import { NATIVE_COMMAND_HOOK_EVENTS, NATIVE_COMMAND_HOOK_LIMITS } from "../extensions/nativeCommandHookConfig.js";
import { harnessRowsOf, type HarnessRow } from "../harness/harnessRows.js";
import type { StreamChunk } from "../llm/streamChunk.js";
import { toolCallId } from "../llm/streamChunk.js";
import { canonicalToolSchemaBytes, type ToolSchema } from "../llm/request/requestSpec.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { RequestResponseMeta } from "../session/requestOutcomeMeta.js";
import { extractEnvelope, type SessionEnvelope } from "../session/sessionTypes.js";
import { resolveSpillPath } from "../session/spill/spillStore.js";
import { extractSpillRef, type SpillRef } from "../session/spill/spillTypes.js";
import type { EvidenceEvent } from "../types.js";
import { containedExists } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { NATIVE_DELEGATION_CAPABILITIES } from "./nativeToolCapabilities.js";
import type { RecordedReplayResponse } from "./recordedReplayModel.js";
import type { ToolCallOutcome } from "./toolSeam.js";

const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_TAPE_BYTES = 32 * 1024 * 1024;
const MAX_STEPS = 2_000;
const MAX_ROWS = 50_000;

export class ReplayUnavailable extends Error {
  constructor(readonly reason: string) { super(reason); }
}

function payloadReader(workspace: string): (row: EvidenceEvent) => Buffer {
  let total = 0;
  return (row) => {
    const loaded = readEventPayload(workspace, row, { maxBytes: MAX_PAYLOAD_BYTES });
    if (loaded.status !== "ok") throw new ReplayUnavailable(loaded.status === "pruned" ? "missing-payload" : loaded.reason);
    total += loaded.bytes.length;
    if (total > MAX_TAPE_BYTES) throw new ReplayUnavailable("unsupported-history");
    return loaded.bytes;
  };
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
  exitCode: z.number().int().nullable(), timedOut: z.literal(false), denied: z.boolean(), spilled: z.null()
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
const delegationTools = new Set(NATIVE_DELEGATION_CAPABILITIES.map(tool => tool.name));

type StepKey = `${number}:${number}`;
type Read = ReturnType<typeof payloadReader>;
type Span = { rows: EvidenceEvent[]; harness: HarnessRow | null };

interface RecordedReplayTool {
  readonly id: string;
  readonly name: string;
  readonly argsDigest: string;
  readonly callSeq: number;
  readonly resultSeq: number;
  readonly resultSha: string;
  readonly result: ToolCallOutcome;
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
}

export interface RecordedReplayTape {
  readonly prompt: string;
  readonly steps: readonly RecordedReplayStep[];
  readonly turns: readonly RecordedReplayStep[][];
  readonly decisions: Readonly<{ approvals: number; hooks: number; subagents: number; humanAnswers: number }>;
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

function spillRefusal(workspace: string, ref: SpillRef): string {
  if (ref.locator === null) return "missing-payload";
  const path = resolveSpillPath(workspace, ref.locator);
  if (path === null) return "unsafe-payload";
  try {
    return containedExists(workspace, relative(workspace, path)) ? "unsupported-spill" : "missing-payload";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === undefined || code === "ELOOP" || code === "ENOTDIR" ? "unsafe-payload" : "payload-unreadable";
  }
}

function addHistoryRow(spans: Map<StepKey, Span>, endings: number[], row: EvidenceEvent, harness: HarnessRow | null): void {
  const envelope = extractEnvelope(row.meta_json);
  if (envelope === null || envelope.synthetic || ["loop/compact", "loop/retry", "loop/cancel", "loop/veto", "request/failure",
    "user/attachment", "tool/spill-commitment", "session/recovered", "session/migration"].includes(row.event_type)) {
    throw new ReplayUnavailable(row.event_type === "tool/spill-commitment" ? "unsupported-spill" : "unsupported-history");
  }
  if (envelope.surface.op !== "none" && !["system/prompt", "user/message", "assistant/block", "tool/call", "tool/result"].includes(row.event_type)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  if (row.event_type === "audit") {
    const meta = JSON.parse(row.meta_json);
    if (meta.auditType === "NATIVE_REPLAY_RESULT" || meta.phase === "check-start" ||
        (Array.isArray(meta.argumentCoercions) && meta.argumentCoercions.length > 0)) throw new ReplayUnavailable("unsupported-history");
  }
  if (row.event_type === "session/open" && "parentSession" in JSON.parse(row.meta_json)) throw new ReplayUnavailable("unsupported-history");
  if (row.event_type === "turn/end") {
    if (envelope.turn === null || JSON.parse(row.meta_json).reason !== "complete") throw new ReplayUnavailable("unsupported-history");
    endings.push(envelope.turn);
  }
  if (envelope.turn === null || envelope.step === null) {
    if (["request/header", "request/response", "tool/call", "tool/result"].includes(row.event_type)) throw new ReplayUnavailable("unsupported-history");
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
  const row = one(rows, "request/tools");
  if (row.id !== header.toolSchemaEventId || row.payload_sha256 !== header.toolSchemaSha256) throw new ReplayUnavailable("unsupported-history");
  const bytes = read(row);
  const schemas = parse(toolsSchema, JSON.parse(bytes.toString("utf8")));
  if (!canonicalToolSchemaBytes(schemas as ToolSchema[]).equals(bytes)) throw new ReplayUnavailable("unsupported-history");
  return schemas as ToolSchema[];
}

function recordedTool(call: EvidenceEvent, result: EvidenceEvent | undefined, schemas: readonly ToolSchema[] | null, text: string, read: Read): RecordedReplayTool {
  const callMeta = parse(callSchema, JSON.parse(call.meta_json));
  if (!result || !schemas?.some(schema => schema.name === callMeta.toolName) || callMeta.argsSha256 !== call.payload_sha256) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const resultMeta = parse(resultSchema, JSON.parse(result.meta_json));
  if (resultMeta.toolCallId !== callMeta.toolCallId) throw new ReplayUnavailable("unsupported-history");
  return { id: callMeta.toolCallId, name: callMeta.toolName, argsDigest: replayArgsDigest(text),
    callSeq: extractEnvelope(call.meta_json)!.seq, resultSeq: extractEnvelope(result.meta_json)!.seq,
    resultSha: result.payload_sha256, result: { outcome: resultMeta.outcome, exitCode: resultMeta.exitCode, timedOut: false,
      denied: resultMeta.denied, content: read(result) } };
}

function recordedBlocks(rows: readonly EvidenceEvent[], response: RequestResponseMeta, schemas: readonly ToolSchema[] | null, read: Read) {
  const blockRows = rows.filter(row => row.event_type === "assistant/block" || row.event_type === "tool/call");
  const resultRows = rows.filter(row => row.event_type === "tool/result");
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
      const tool = recordedTool(row, resultRows[tools.length], schemas, text, read);
      tools.push(tool);
      const id = toolCallId(tool.id);
      chunks.push({ type: "tool-call-delta", index, id, name: tool.name, argumentsDelta: text },
        { type: "block-end", index, block: { kind: "tool_use", id, name: tool.name, arguments: text } });
    } else throw new ReplayUnavailable("unsupported-history");
  }
  if (tools.length !== resultRows.length) throw new ReplayUnavailable("unsupported-history");
  const u = response.usage;
  if (u.reported && u.complete) chunks.push({ type: "usage", usage: { inputTokens: u.inputTokens, outputTokens: u.outputTokens,
    ...(u.cacheReadTokens === null ? {} : { cacheReadTokens: u.cacheReadTokens }),
    ...(u.cacheWriteTokens === null ? {} : { cacheWriteTokens: u.cacheWriteTokens }),
    ...(u.reasoningTokens === null ? {} : { reasoningTokens: u.reasoningTokens }) } });
  chunks.push({ type: "finish", reason: { kind: response.finishReason } });
  return { chunks, tools };
}

function loadStep(span: Span, index: number, prompts: ReadonlySet<string>, read: Read): RecordedReplayStep {
  const { rows, harness } = span;
  if (!harness?.record?.run || !harness.harnessDigest) throw new ReplayUnavailable("missing-harness");
  if (harness.record.run.fallbackRoutes.length || harness.record.run.settings.toolMode === "code"
      || harness.record.run.settings.validation !== null || harness.record.run.settings.runLimits !== null) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const headerRow = one(rows, "request/header");
  const header = parseRequestHeaderMeta(headerRow.meta_json);
  const response = parse(responseSchema, JSON.parse(one(rows, "request/response").meta_json));
  const envelope = extractEnvelope(headerRow.meta_json)!;
  if (!header || !prompts.has(header.systemPromptEventId) || response.headerEventId !== headerRow.id ||
      response.requestDigest !== header.requestDigest || response.providerId !== header.providerId ||
      envelope.turn !== response.turn || envelope.step !== response.step) throw new ReplayUnavailable("unsupported-history");
  const started = one(rows, "step/start");
  const ended = one(rows, "step/end");
  if (rows.indexOf(started) >= rows.indexOf(headerRow) || rows.indexOf(ended) <= rows.indexOf(headerRow)) {
    throw new ReplayUnavailable("unsupported-history");
  }
  const schemas = stepSchemas(rows, header, read);
  const messages = rows.filter(row => row.event_type === "user/message").map(row => {
    if (extractEnvelope(row.meta_json)?.surface.op !== "append") throw new ReplayUnavailable("unsupported-history");
    return textPayload(read(row));
  });
  return { header, response, index, turn: response.turn, step: response.step, harness: harness.record,
    harnessDigest: harness.harnessDigest, messages, schemas, endingDigest: replayStepEndingDigest(ended),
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
  return tool !== undefined && (name === null || name === tool.name) && tool.callSeq < seq && seq < tool.resultSeq;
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
      throw new ReplayUnavailable("unsupported-history");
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
        || !matchesDecisionTool(tool, request.toolName, envelope.seq)
        || (coercions !== undefined && (!Array.isArray(coercions) || coercions.length > 0))) {
      throw new ReplayUnavailable("unsupported-history");
    }
    approvals.set(request.approvalId, { tool, request: envelope, answered: false });
    return;
  }
  const answer = readApprovalAnswerMeta(row.meta_json);
  const pair = answer && approvals.get(answer.approvalId);
  if (!answer || !pair || pair.answered || answer.turn !== envelope.turn || answer.step !== envelope.step
      || pair.request.turn !== envelope.turn || pair.request.step !== envelope.step
      || envelope.seq <= pair.request.seq || envelope.seq >= pair.tool.resultSeq
      || (answer.answer !== "allow" && (pair.tool.result.outcome !== "DENIED" || !pair.tool.result.denied))) {
    throw new ReplayUnavailable("unsupported-history");
  }
  pair.answered = true;
}

/** Take decisions only from rows that bind to this verified session and its recorded tool results. */
function recordedDecisions(rows: readonly EvidenceEvent[], steps: readonly RecordedReplayStep[], read: Read): RecordedReplayTape["decisions"] {
  const tools = new Map<string, RecordedReplayTool>();
  let subagents = 0;
  for (const step of steps) {
    for (const tool of step.tools) {
      const key = decisionToolKey(step.turn, step.step, tool.id);
      if (tools.has(key)) throw new ReplayUnavailable("unsupported-history");
      tools.set(key, tool);
      if (delegationTools.has(tool.name)) subagents += 1;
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
      }
    }
  }
  if ([...approvals.values()].some(pair => !pair.answered)) throw new ReplayUnavailable("unsupported-history");
  return { approvals: approvals.size, hooks, subagents, humanAnswers: humanAnswers.size };
}

export function readRecordedReplayTape(workspace: string, rows: readonly EvidenceEvent[]): RecordedReplayTape {
  if (rows.length > MAX_ROWS || !rows.some(row => row.event_type === "request/header")) throw new ReplayUnavailable("unsupported-history");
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
    if (row.event_type === "tool/spill-commitment" || row.event_type === "tool/result") {
      const ref = extractSpillRef(row.meta_json);
      if (ref !== null) throw new ReplayUnavailable(spillRefusal(workspace, ref));
    }
    addHistoryRow(spans, endings, row, harness);
  }
  if (spans.size > MAX_STEPS) throw new ReplayUnavailable("unsupported-history");
  const steps = [...spans.values()].map((span, index) => loadStep(span, index + 1, promptIds, read));
  const turns: RecordedReplayStep[][] = [];
  for (const step of steps) {
    if (step.turn === turns.length + 1 && step.step === 1 && step.messages.length > 0) turns.push([]);
    const turn = turns.at(-1);
    if (!turn || step.turn !== turns.length || step.step !== turn.length + 1) throw new ReplayUnavailable("unsupported-history");
    turn.push(step);
  }
  if (endings.length !== turns.length || endings.some((turn, i) => turn !== i + 1)) throw new ReplayUnavailable("unsupported-history");
  return { prompt: textPayload(prompt), steps, turns, decisions: recordedDecisions(rows, steps, read) };
}
