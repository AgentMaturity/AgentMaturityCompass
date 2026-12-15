import type { NormalizedSpan, NormalizedTrace, TraceStatus } from "./observabilityBridge.js";
import { attributeUsage, buildTrace } from "./observabilityUsage.js";
import { declaredOperationKind } from "./traceOperation.js";

export interface OTLPResourceSpan {
  scopeSpans?: Array<{
    spans?: OTLPSpan[];
  }>;
}

interface OTLPSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  startTimeUnixNano?: string | number;
  endTimeUnixNano?: string | number;
  attributes?: Array<{ key: string; value: { stringValue?: string; intValue?: number; doubleValue?: number; boolValue?: boolean } }>;
  status?: { code?: number; message?: string };
}

export interface JaegerTrace {
  traceID: string;
  spans?: JaegerSpan[];
}

interface JaegerSpan {
  traceID: string;
  spanID: string;
  operationName: string;
  startTime: number; // microseconds
  duration: number; // microseconds
  tags?: Array<{ key: string; value: unknown; type?: string }>;
  references?: Array<{ refType: string; traceID: string; spanID: string }>;
}

export function normalizeOTLP(resourceSpans: OTLPResourceSpan[]): NormalizedTrace[] {
  const traceMap = new Map<string, NormalizedSpan[]>();

  for (const rs of resourceSpans) {
    for (const scopeSpan of rs.scopeSpans ?? []) {
      for (const span of scopeSpan.spans ?? []) {
        const traceId = span.traceId;
        if (!traceMap.has(traceId)) traceMap.set(traceId, []);
        traceMap.get(traceId)!.push(normalizeOTLPSpan(span));
      }
    }
  }

  return Array.from(traceMap.entries()).map(([traceId, spans]) => buildTrace(traceId, spans));
}

function normalizeOTLPSpan(span: OTLPSpan): NormalizedSpan {
  const attrs = attrMap(span.attributes ?? []);
  const startNano = Number(span.startTimeUnixNano ?? 0);
  const endNano = Number(span.endTimeUnixNano ?? 0);
  const startMs = startNano / 1_000_000, endMs = endNano / 1_000_000;

  const status: TraceStatus = span.status?.code === 2 ? "error"
    : span.status?.code === 1 ? "ok"
    : "unknown";

  return {
    spanId: span.spanId,
    traceId: span.traceId,
    parentSpanId: span.parentSpanId || undefined,
    name: span.name,
    ...traceQueryFields(span.name, attrs),
    startTimeMs: startMs,
    endTimeMs: endMs,
    durationMs: endMs - startMs,
    status,
    error: status === "error" ? { type: span.status?.message ?? "error", message: attrs["exception.message"] ?? span.status?.message ?? "unknown" } : undefined,
    toolSuccess: attrs["tool.success"] !== undefined ? attrs["tool.success"] === "true" : undefined,
    metadata: Object.keys(attrs).length > 0 ? attrs : undefined,
  };
}

export function normalizeJaegerTrace(jaeger: JaegerTrace): NormalizedTrace {
  const spans: NormalizedSpan[] = (jaeger.spans ?? []).map((s) => {
    const tags = tagMap(s.tags ?? []);
    const startMs = s.startTime / 1000;
    const endMs = (s.startTime + s.duration) / 1000;

    return {
      spanId: s.spanID,
      traceId: s.traceID,
      parentSpanId: s.references?.[0]?.spanID,
      name: s.operationName,
      ...traceQueryFields(s.operationName, tags),
      startTimeMs: startMs,
      endTimeMs: endMs,
      durationMs: endMs - startMs,
      status: tags["otel.status_code"] === "ERROR" ? "error" as TraceStatus : "ok" as TraceStatus,
    };
  });
  return buildTrace(jaeger.traceID, spans);
}

const openInferenceKinds = new Map<string, NormalizedSpan["kind"]>([
  ["LLM", "llm_call"], ["CHAIN", "chain"], ["TOOL", "tool_call"], ["RETRIEVER", "retrieval"],
  ["RERANKER", "rerank"], ["EMBEDDING", "embedding"], ["AGENT", "agent_step"], ["GUARDRAIL", "guard"],
  ["EVALUATOR", "evaluation"], ["PROMPT", "prompt"], ["DECISION", "decision"], ["UNKNOWN", "unknown"],
]);

const modelKeys = ["gen_ai.request.model", "llm.model_name", "llm.model", "ai.model"];
const providerKeys = ["gen_ai.provider.name", "gen_ai.system", "llm.provider"];
const toolKeys = ["tool.name", "gen_ai.tool.name"];
const textKeys = new Set([...modelKeys, ...providerKeys, ...toolKeys, "openinference.span.kind", "gen_ai.operation.name"]);

function traceQueryFields(name: string, attrs: Record<string, string | undefined>) {
  const firstText = (keys: string[]) => keys.map(key => attrs[key]).find(Boolean);
  const model = firstText(modelKeys);
  return {
    kind: openInferenceKinds.get(attrs["openinference.span.kind"] ?? "") ?? classifySpanKind(name, attrs),
    model,
    provider: firstText(providerKeys),
    toolName: firstText(toolKeys),
    ...attributeUsage(model, attrs),
  };
}

export function classifySpanKind(name: string, attrs: Record<string, string | undefined>): NormalizedSpan["kind"] {
  const operation = declaredOperationKind(attrs["gen_ai.operation.name"]);
  if (operation) return openInferenceKinds.get(operation)!;
  const n = name.toLowerCase();
  if (n.includes("chat.completion") || n.includes("messages.create") || n.includes("generate_content")) return "llm_call";
  if (n.includes("embed")) return "embedding";
  if (n.includes("tool") || n.includes("function_call") || attrs["tool.name"] || attrs["gen_ai.tool.name"]) return "tool_call";
  if (n.includes("retriev") || n.includes("search") || n.includes("rag")) return "retrieval";
  if (n.includes("rerank")) return "rerank";
  if (n.includes("guard") || n.includes("shield") || n.includes("safety")) return "guard";
  if (n.includes("chain") || n.includes("sequence") || n.includes("pipeline")) return "chain";
  if (n.includes("agent") || n.includes("step")) return "agent_step";
  if (attrs["gen_ai.provider.name"] || attrs["gen_ai.system"] || attrs["llm.provider"]) return "llm_call";
  return "unknown";
}

function queryAttribute(key: string, value: unknown, isText: boolean): string | undefined {
  if (textKeys.has(key)) return isText && typeof value === "string" ? value.trim() || undefined : undefined;
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

function attrMap(attrs: Array<{ key: string; value: { stringValue?: string; intValue?: number; doubleValue?: number; boolValue?: boolean } }>): Record<string, string | undefined> {
  const map: Record<string, string | undefined> = Object.create(null);
  for (const { key, value } of attrs) {
    if (!value) continue;
    const raw = value.stringValue ?? value.intValue ?? value.doubleValue ?? value.boolValue;
    const parsed = queryAttribute(key, raw, typeof value.stringValue === "string");
    if (parsed !== undefined) map[key] = parsed;
  }
  return map;
}

function tagMap(tags: Array<{ key: string; value: unknown; type?: string }>): Record<string, string | undefined> {
  const map: Record<string, string | undefined> = Object.create(null);
  for (const { key, value, type } of tags) {
    const parsed = queryAttribute(key, value, type === undefined || type === "string");
    if (parsed !== undefined) map[key] = parsed;
  }
  return map;
}
