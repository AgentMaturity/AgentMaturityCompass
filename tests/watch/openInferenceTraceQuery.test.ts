import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createProviderAdapter } from "../../src/watch/observabilityBridge.js";

const kinds = [
  ["LLM", "llm_call"], ["TOOL", "tool_call"], ["AGENT", "agent_step"], ["CHAIN", "chain"],
  ["RETRIEVER", "retrieval"], ["EMBEDDING", "embedding"], ["RERANKER", "rerank"], ["GUARDRAIL", "guard"],
  ["EVALUATOR", "evaluation"], ["PROMPT", "prompt"], ["DECISION", "decision"], ["UNKNOWN", "unknown"],
  ["UNRECOGNIZED", "retrieval"],
] as const;

describe.each(["otlp-json", "jaeger"] as const)("OpenInference trace query over %s", (format) => {
  it("preserves declared kinds, attribution and reported USD through list and detail", async () => {
    const traceId = "0123456789abcdef0123456789abcdef";
    const spans = kinds.map(([kind], i) => {
      const spanId = (i + 1).toString(16).padStart(16, "0");
      const attributes: Record<string, string | number> = { "openinference.span.kind": kind };
      if (kind === "LLM") Object.assign(attributes, {
        "gen_ai.request.model": "   ", "llm.model_name": "sample-model",
        "gen_ai.provider.name": 42, "gen_ai.system": " ", "llm.provider": " sample-provider ",
        "gen_ai.usage.input_tokens": -1, "gen_ai.usage.prompt_tokens": 1.5,
        "gen_ai.usage.output_tokens": "invalid", "gen_ai.usage.cost": " ",
        "llm.token_count.prompt": 7, "llm.token_count.completion": 3, "llm.cost.total": 0,
      });
      if (kind === "TOOL") Object.assign(attributes, { "tool.name": 7, "gen_ai.tool.name": " lookup " });
      if (kind === "EMBEDDING") Object.assign(attributes, {
        "llm.model_name": 7, "llm.provider": 3, "tool.name": 0,
        "llm.token_count.prompt": 1, "llm.token_count.completion": 0,
      });
      return { spanId, attributes };
    });
    const resourceSpans = [{ scopeSpans: [{ spans: spans.map(({ spanId, attributes }) => ({
      traceId, spanId, name: "search", attributes: Object.entries(attributes).map(([key, value]) => ({
        key, value: typeof value === "string" ? { stringValue: value } : { doubleValue: value },
      })),
    })) }] }];
    const jaeger = { traceID: traceId, spans: spans.map(({ spanId, attributes }) => ({
      traceID: traceId, spanID: spanId, operationName: "search", startTime: 0, duration: 1000,
      tags: Object.entries(attributes).map(([key, value]) => ({ key, value })),
    })) };
    const listPath = format === "jaeger" ? "/api/traces" : "/v1/traces";
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/" && req.method === "GET") {
        res.writeHead(200).end();
        return;
      }
      // The second detail route deliberately returns a real trace with the wrong ID.
      const detail = [`/api/traces/${traceId}`, "/api/traces/missing"].includes(url.pathname);
      const list = url.pathname === listPath && url.searchParams.get("limit") === "10";
      if (req.method !== "GET" || !(detail || list)) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(format === "jaeger" ? { data: [jaeger] } : { resourceSpans }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const adapter = createProviderAdapter("trace-query");
    try {
      await adapter.connect({ provider: "trace-query", endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
      const [trace] = await adapter.fetchTraces(0, 10);
      expect(trace?.spans.map(s => s.kind)).toEqual(kinds.map(([, expected]) => expected));
      expect(trace?.spans[0]).toMatchObject({ model: "sample-model", provider: "sample-provider", costUsd: 0, costSource: "reported" });
      expect(trace?.spans[1]?.toolName).toBe("lookup");
      const embedding = trace?.spans.find(span => span.kind === "embedding");
      expect(embedding?.model).toBeUndefined();
      expect(embedding?.provider).toBeUndefined();
      expect(embedding?.toolName).toBeUndefined();
      expect(embedding?.costSource).toBe("unknown");
      expect(trace).toMatchObject({ totalTokens: 11, totalCostUsd: 0, llmCallCount: 1, toolCallCount: 1,
        modelBreakdown: { "sample-model": { tokens: 10, costUsd: 0, calls: 1 } } });
      expect(await adapter.fetchTrace(traceId)).toEqual(trace);
      expect(await adapter.fetchTrace("missing")).toBeNull();
    } finally {
      await adapter.disconnect();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

it("reads the support replay through Watch without losing late children or counting missing usage", async () => {
  const fixtureDir = new URL("../../examples/harness-comparison/support-trace/", import.meta.url);
  const recorded = JSON.parse(readFileSync(new URL("trace.json", fixtureDir), "utf8")) as {
    deliveries: {request: {resourceSpans: unknown[]}}[];
  };
  const expected = JSON.parse(readFileSync(new URL("expected.json", fixtureDir), "utf8")) as {
    traceId: string; spans: [string, string | null, string, number][];
  };
  const body = JSON.stringify({ resourceSpans: recorded.deliveries.flatMap(delivery => delivery.request.resourceSpans) });
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "GET" && ["/v1/traces", `/api/traces/${expected.traceId}`].includes(path)) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(body);
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const adapter = createProviderAdapter("trace-query");
  try {
    await adapter.connect({ provider: "trace-query", endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const [trace] = await adapter.fetchTraces(0, 10);
    expect(trace).toMatchObject({ traceId: expected.traceId, errorCount: 2, llmCallCount: 1, toolCallCount: 3,
      status: "error", tokenUsageComplete: false, costUsageComplete: false });
    expect(trace?.spans).toHaveLength(expected.spans.length);
    const normalizedKinds = new Map<string, string>(kinds);
    for (const [id, parent, kind, code] of expected.spans) {
      const span = trace!.spans.find(item => item.spanId === id);
      expect(span).toMatchObject({ kind: normalizedKinds.get(kind), status: code === 1 ? "ok" : "error" });
      expect(span?.parentSpanId).toBe(parent ?? undefined);
    }
    expect(await adapter.fetchTrace(expected.traceId)).toEqual(trace);
  } finally {
    await adapter.disconnect();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
