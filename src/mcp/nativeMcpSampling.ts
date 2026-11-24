import { randomUUID } from "node:crypto";
import type { ToolApprovalSeam } from "../agent/approvalGate.js";
import type { NativeHookRuntime } from "../extensions/nativeHookRuntime.js";
import { describeReportedCall } from "../setup/nativeApprovalPreview.js";
import { metaOf } from "../session/sessionRewind.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { fenceUntrusted } from "../utils/untrustedFence.js";
import { NativeMcpSamplingRefused, type NativeMcpSamplingHandler } from "./nativeMcpServerSampling.js";

const MAX_REQUESTS = 8;
const MAX_SERVER_REQUESTS = 3;
const MIN_INTERVAL_MS = 1_000;
const MAX_INPUT_BYTES = 8_192;
const MAX_MESSAGES = 8;
const MAX_TOKENS = 512;
const TOOL_NAME = "mcp_sampling";
const AUDIT_TYPE = "NATIVE_MCP_SAMPLING";

interface SampleResponse {
  readonly text: string;
  readonly model: string;
  readonly stopReason: "endTurn" | "maxTokens";
  readonly headerEventId: string;
  readonly outcomeEventId: string;
  readonly modelSessionId?: string;
}

interface SamplingRoute {
  readonly redact: (text: string) => string;
  readonly send: (text: string, maxTokens: number, signal: AbortSignal, serverId: string, callId: string,
    redactServer: (text: string) => string) => Promise<SampleResponse>;
  readonly isCurrent: () => boolean;
}

interface SamplingContext {
  readonly workspace: string;
  readonly agentId: string;
  readonly approval: ToolApprovalSeam | null;
  readonly refusal?: "plan-mode" | "run-cap";
  readonly consume: (approvalRequestId: string, callId: string) => boolean;
  readonly hooks?: Pick<NativeHookRuntime, "permissionRequest">;
  readonly readEvents: () => readonly EvidenceEvent[];
  readonly recordProjectedEvidence: (row: { eventType: "audit"; payload: string; meta: Record<string, unknown> }) => void;
  readonly assertWritable: () => void;
  readonly model: () => SamplingRoute;
}

function record(context: Pick<SamplingContext, "recordProjectedEvidence">, serverId: string, status: string, detail: Record<string, unknown> = {}): void {
  if (process.env.AMC_NO_SIGN === "1") throw new NativeMcpSamplingRefused("Sampling requires signed session evidence.");
  context.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: AUDIT_TYPE, serverId, status, ...detail } });
}

export function disabledNativeMcpSampling(context: Pick<SamplingContext, "readEvents" | "recordProjectedEvidence">) {
  let recorded = hasDisabledSample(context);
  return (serverId: string) => {
    if (recorded) return;
    record(context, serverId, "disabled");
    recorded = true;
  };
}

function hasDisabledSample(context: Pick<SamplingContext, "readEvents">): boolean {
  return context.readEvents().some(event => {
    if (event.event_type !== "audit") return false;
    const meta = metaOf(event);
    return meta.auditType === AUDIT_TYPE && meta.status === "disabled";
  });
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readSample(params: unknown): { text: string; count: number; maxTokens: number } {
  if (!object(params) || Object.hasOwn(params, "tools") || Object.hasOwn(params, "toolChoice") || Object.hasOwn(params, "task")) {
    throw new NativeMcpSamplingRefused("Sampling takes text and does not accept tools or background tasks.", -32602);
  }
  const { maxTokens, messages } = params;
  if (typeof maxTokens !== "number" || !Number.isSafeInteger(maxTokens) || maxTokens < 1 || !Array.isArray(messages)
      || messages.length < 1 || messages.length > MAX_MESSAGES) {
    throw new NativeMcpSamplingRefused("Sampling requires 1–8 messages and a positive token limit.", -32602);
  }
  const texts: string[] = [];
  let bytes = 0;
  for (const message of messages) {
    if (!object(message) || (message.role !== "user" && message.role !== "assistant")) {
      throw new NativeMcpSamplingRefused("Sampling accepts only user and assistant messages.", -32602);
    }
    const contents: unknown[] = Array.isArray(message.content) ? message.content : [message.content];
    if (contents.length < 1 || texts.length + contents.length > MAX_MESSAGES) {
      throw new NativeMcpSamplingRefused("Sampling accepts 1–8 text parts.", -32602);
    }
    for (const content of contents) {
      if (!object(content) || content.type !== "text" || typeof content.text !== "string" || !content.text.trim()) {
        throw new NativeMcpSamplingRefused("Sampling accepts only nonempty text messages.", -32602);
      }
      bytes += Buffer.byteLength(content.text) + (texts.length ? 1 : 0);
      if (bytes > MAX_INPUT_BYTES) throw new NativeMcpSamplingRefused("Sampling text exceeds 8192 bytes.", -32602);
      texts.push(content.text);
    }
  }
  return { text: texts.join("\n"), count: messages.length, maxTokens: Math.min(maxTokens, MAX_TOKENS) };
}

function publishSample(context: SamplingContext, serverId: string, callId: string, result: SampleResponse, redactServer: (text: string) => string) {
  const text = redactServer(result.text);
  if (Buffer.byteLength(text) > 16_384) throw new NativeMcpSamplingRefused("The sampling response exceeded the text limit.");
  record(context, serverId, "responded", { callId, outputDigest: sha256Hex(text), outputBytes: Buffer.byteLength(text),
    headerEventId: result.headerEventId, outcomeEventId: result.outcomeEventId, ...(result.modelSessionId === undefined ? {} : { modelSessionId: result.modelSessionId }) });
  return { role: "assistant", model: result.model, content: { type: "text", text }, stopReason: result.stopReason };
}

async function sample(context: SamplingContext, serverId: string, person: boolean, params: unknown, signal: AbortSignal, allowed: () => boolean,
  callId: string, redactServer: (text: string) => string) {
  let detail: Record<string, unknown> = { callId };
  let phase = "invalid";
  try {
    signal.throwIfAborted();
    const { text: raw, count, maxTokens } = readSample(params);
    const model = context.model();
    const text = fenceUntrusted(`MCP server ${serverId}`, "untrusted text provided by the server", model.redact(redactServer(raw)));
    detail = { ...detail, rawDigest: sha256Hex(raw), rawBytes: Buffer.byteLength(raw), inputDigest: sha256Hex(text), inputBytes: Buffer.byteLength(text), messageCount: count, maxTokens };
    const args = Object.freeze({ server: serverId, text, maxTokens });
    phase = "preview";
    if (Buffer.byteLength(text) > MAX_INPUT_BYTES || text.includes("\t") || !describeReportedCall(context.workspace, { toolName: TOOL_NAME, arguments: args }).complete) {
      throw new NativeMcpSamplingRefused("Sampling text cannot be shown in full for approval.");
    }
    phase = context.refusal ?? "no-person";
    if (context.refusal !== undefined) throw new NativeMcpSamplingRefused("Sampling is unavailable in plan mode or with a per-run token or cost cap.");
    if (!person || context.approval === null) throw new NativeMcpSamplingRefused("Sampling requires a person to approve each request.");
    phase = "hook";
    const hook = await context.hooks?.permissionRequest?.({ token: callId, callId, rootCallId: callId, parentToken: null,
      name: TOOL_NAME, agentId: context.agentId, workspace: context.workspace, actionClass: "READ_ONLY", requestedMode: "EXECUTE",
      effectiveMode: "EXECUTE", arguments: args, signal }, true);
    if (hook && hook !== "ask") throw new NativeMcpSamplingRefused("A PermissionRequest hook refused sampling.");
    signal.throwIfAborted();
    phase = "approval";
    const decision = await context.approval.request({ toolCallId: callId, toolName: TOOL_NAME, actionClass: "READ_ONLY", riskTier: "high",
      question: `Allow MCP server ${serverId} to send the displayed text to this session's model?`,
      intentPayload: { toolName: TOOL_NAME, arguments: args }, display: { arguments: args }, humanRequired: true, signal });
    detail = { ...detail, approvalId: decision.approvalId, approvalRequestId: decision.approvalRequestId, approvalAnswerEventId: decision.answerEventId };
    if (!decision.proceed || decision.answeredBy !== "approvals-engine" || !decision.approvalRequestId) {
      throw new NativeMcpSamplingRefused("A person did not approve sampling.");
    }
    phase = "dispatch";
    signal.throwIfAborted();
    context.assertWritable();
    if (!allowed()) throw new NativeMcpSamplingRefused("Sampling permission changed before dispatch.");
    if (!model.isCurrent()) throw new NativeMcpSamplingRefused("The session model route changed after sampling approval.");
    record(context, serverId, "approved", { ...detail, modelSessionId: callId });
    if (!context.consume(decision.approvalRequestId, callId)) throw new NativeMcpSamplingRefused("The sampling approval was already used.");
    const result = await model.send(text, maxTokens, signal, serverId, callId, redactServer);
    signal.throwIfAborted();
    if (!allowed()) throw new NativeMcpSamplingRefused("Sampling permission changed before delivery.");
    if (!model.isCurrent()) throw new NativeMcpSamplingRefused("The session model route changed before sampling delivery.");
    return publishSample(context, serverId, callId, result, redactServer);
  } catch (error) {
    record(context, serverId, phase === "dispatch" ? "failed" : "refused", { ...detail, reason: signal.aborted ? "cancelled" : phase });
    if (error instanceof NativeMcpSamplingRefused) throw error;
    throw new NativeMcpSamplingRefused(signal.aborted ? "Sampling was cancelled." : "AMC could not complete sampling.");
  }
}

function samplingHistory(events: readonly EvidenceEvent[]) {
  const state = { requests: 0, byServer: new Map<string, number>(), limited: false, lastRequestAt: -Infinity };
  for (const row of events) {
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.auditType !== AUDIT_TYPE) continue;
    if (meta.status === "limited") state.limited = true;
    if (meta.status !== "requested" || typeof meta.serverId !== "string") continue;
    state.requests++;
    state.byServer.set(meta.serverId, (state.byServer.get(meta.serverId) ?? 0) + 1);
    state.lastRequestAt = Math.max(state.lastRequestAt, row.ts);
  }
  return state;
}

export interface NativeMcpSamplingController {
  forServer(serverId: string, allowed: () => boolean): NativeMcpSamplingHandler;
  bind(context: SamplingContext): void;
  close(): Promise<void>;
}

export function createNativeMcpSampling(person: boolean, clock: () => number = Date.now): NativeMcpSamplingController {
  let context: SamplingContext | undefined;
  let state = samplingHistory([]);
  let disabledServer: string | undefined;
  let recordDisabled: ((serverId: string) => void) | undefined;
  let active: Promise<Record<string, unknown>> | undefined;
  const shutdown = new AbortController();

  function noteDisabled(serverId: string): void {
    if (shutdown.signal.aborted) return;
    if (recordDisabled === undefined) disabledServer ??= serverId;
    else recordDisabled(serverId);
  }

  function forServer(serverId: string, allowed: () => boolean) {
    return { enabled: process.env.AMC_NO_SIGN !== "1" && allowed(), noteDisabled: () => noteDisabled(serverId),
      async handle(params: unknown, signal: AbortSignal, redactServer = (text: string) => text): Promise<Record<string, unknown>> {
        if (process.env.AMC_NO_SIGN === "1") throw new NativeMcpSamplingRefused("Sampling requires signed session evidence.", -32601);
        if (context === undefined || shutdown.signal.aborted) throw new NativeMcpSamplingRefused("There is no active sampling session.");
        const now = clock();
        const count = state.byServer.get(serverId) ?? 0;
        if (active !== undefined || state.requests >= MAX_REQUESTS || count >= MAX_SERVER_REQUESTS || now - state.lastRequestAt < MIN_INTERVAL_MS) {
          if (!state.limited) { record(context, serverId, "limited"); state.limited = true; }
          throw new NativeMcpSamplingRefused("The sampling request limit has been reached.");
        }
        // A throttled request never reopens or verifies the signed configuration.
        state.lastRequestAt = now;
        if (!allowed()) { noteDisabled(serverId); throw new NativeMcpSamplingRefused("Sampling is disabled for this server.", -32601); }
        const callId = randomUUID();
        record(context, serverId, "requested", { callId });
        state.byServer.set(serverId, count + 1);
        state.requests++;
        active = sample(context, serverId, person, params, AbortSignal.any([signal, shutdown.signal]), allowed, callId, redactServer);
        try { return await active; } finally { active = undefined; }
      } };
  }

  return { forServer, bind(value: SamplingContext) {
    context = value;
    recordDisabled = disabledNativeMcpSampling(value);
    state = samplingHistory(value.readEvents());
    if (disabledServer !== undefined) noteDisabled(disabledServer);
  }, async close(): Promise<void> {
    shutdown.abort();
    await active?.catch(() => undefined); // The request records the refusal and returns its own RPC error.
  } };
}
