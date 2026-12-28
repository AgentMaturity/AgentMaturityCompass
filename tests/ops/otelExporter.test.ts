import { expect, it, vi } from "vitest";
import { OTELExporter } from "../../src/ops/otelExporter.js";

it("OTLP flush reports collector refusal and does not resend the same batch on an empty flush", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  try {
    const exporter = new OTELExporter({ enabled: true, endpoint: "http://localhost/traces" });
    exporter.addTraces([{ amc_trace_v: 1, ts: 1000, agentId: "one", event: "tool_result" }]);
    expect(exporter.getLastPayload()?.resourceSpans[0]?.scopeSpans[0]?.spans[0]?.kind).toBe(5);
    expect(await exporter.flush()).toMatchObject({ success: false, error: "HTTP 503" });
    expect(await exporter.flush()).toMatchObject({ success: true, spansExported: 0 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(exporter.historySize).toBe(1);
    expect(exporter.bufferSize).toBe(0);
  } finally { vi.unstubAllGlobals(); }
});

it("periodic exports count each batch once and shutdown drains the last traces", async () => {
  vi.useFakeTimers();
  try {
    const exporter = new OTELExporter({ enabled: false, flushIntervalMs: 1000 });
    const trace = { amc_trace_v: 1, ts: 1000, agentId: "one", event: "tool_result" } as const;
    exporter.startPeriodicFlush();
    exporter.startPeriodicFlush();
    exporter.addTrace(trace);
    await vi.advanceTimersByTimeAsync(1000);
    expect(exporter.getStats()).toEqual({ totalSpansBuffered: 0, totalSpansExported: 1 });
    exporter.addTraces([trace, { ...trace, ts: 2000 }]);
    expect(await exporter.shutdown()).toMatchObject({ success: true, spansExported: 2 });
    expect(exporter.getExportHistory().map(one => one.spansExported)).toEqual([1, 2]);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
