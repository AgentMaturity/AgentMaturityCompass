import { createServer } from "node:http";
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CostTracker } from "../../src/observability/costTracker.js";
import { createObservabilityBridge } from "../../src/watch/observabilityBridge.js";

it("writes scoped charges from a real polling backend, recovers pending prices after restart and counts distinct retry spans", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-billing-poll-"));
  const traceId = "same-id",
    now = BigInt(Date.now()) * 1000000n;
  let list = true,
    settled = false,
    reopened = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    const project = req.headers["x-fixture-project"];
    const detail = url.pathname === "/api/traces/" + traceId;
    const query = url.pathname === "/v1/traces";
    const span = (id: string, cost?: number) => ({
      name: "chat.completion",
      traceId,
      spanId: id,
      status: { code: id === "retry" ? 2 : 1 },
      startTimeUnixNano: String(now),
      endTimeUnixNano: String(now + 1000000n),
      attributes: [
        { key: "gen_ai.request.model", value: { stringValue: "billing-fixture" } },
        ...(cost === undefined
          ? []
          : [
              { key: "gen_ai.usage.cost", value: { doubleValue: cost } },
              { key: "gen_ai.usage.input_tokens", value: { intValue: 3 } },
              { key: "gen_ai.usage.output_tokens", value: { intValue: 4 } },
            ]),
      ],
    });
    const spans =
      project === "second"
        ? [span("attempt", 0)]
        : settled
        ? [span("attempt", 0.2), span("retry", 0.1)]
        : [span("attempt")];
    if (detail) reopened++;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ resourceSpans: (query && list) || detail ? [{ scopeSpans: [{ spans }] }] : [] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const endpoint = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const open = () =>
    createObservabilityBridge({
      workspace,
      agentId: "support",
      pollIntervalMs: 600000,
      providers: ["first", "second"].map((projectId) => ({
        provider: "trace-query",
        endpoint,
        projectId,
        headers: { "x-fixture-project": projectId },
      })),
    });
  const report = () => new CostTracker({ workspace, agentId: "support" }).generateReport();
  let bridge = open();
  try {
    await bridge.start();
    expect(report()).toMatchObject({ totalCalls: 2, unpricedCalls: 1, totalCostUsd: 0, callsWithUnknownTokens: 1 });
    expect(bridge.getTrace(traceId)).toBeUndefined();
    expect(bridge.getTrace(traceId, { projectId: "second" })?.costUsageComplete).toBe(true);
    await bridge.stop();
    list = false;
    settled = true;
    bridge = open();
    await bridge.start();
    expect(reopened).toBe(1);
    expect(report()).toMatchObject({
      totalCalls: 3,
      totalTokens: 21,
      unpricedCalls: 0,
      errorCount: 1,
      costComplete: true,
    });
    expect(report().totalCostUsd).toBeCloseTo(0.3);
    list = true;
    await Promise.all([bridge.pollAll(), bridge.pollAll()]);
    expect(report().totalCalls).toBe(3);
    expect(report().topExpensiveTraces.map((row) => row.projectId)).toEqual(["first", "second"]);
    expect(
      readdirSync(join(workspace, ".amc", "agents", "support", "traces")).every((name) =>
        /^[a-f0-9]{64}\.json$/.test(name)
      )
    ).toBe(true);
  } finally {
    await bridge.stop();
    await new Promise<void>((done) => server.close(() => done()));
    rmSync(workspace, { recursive: true, force: true });
  }
});

it("pairs aggregate amounts with their completeness and refuses mismatched source identities", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "amc-aggregate-poll-"));
  const bridge = createObservabilityBridge({
    workspace,
    agentId: "support",
    providers: [{ provider: "webhook", endpoint: "http://localhost", projectId: "first" }],
    pollIntervalMs: 600000,
  });
  try {
    await bridge.start();
    const adapter = bridge.getWebhookAdapter()!;
    const stamp = Date.now(),
      seed = {
        traceId: "rollup",
        startTimeMs: stamp,
        endTimeMs: stamp,
        durationMs: 0,
        status: "ok" as const,
        spans: [],
        totalTokens: 100,
        totalCostUsd: 10,
        tokenUsageComplete: true,
        costUsageComplete: true,
        modelBreakdown: {},
        errorCount: 0,
        toolCallCount: 0,
        llmCallCount: 1,
      };
    adapter.ingest(seed);
    await bridge.pollAll();
    const errors: string[] = [];
    bridge.on("adapter_error", (e) => errors.push(e.error));
    adapter.ingest({
      ...seed,
      startTimeMs: Date.now(),
      totalTokens: 20,
      totalCostUsd: 2,
      tokenUsageComplete: false,
      costUsageComplete: false,
    });
    adapter.ingest({ ...seed, startTimeMs: Date.now(), traceId: "foreign", projectId: "wrong" });
    await bridge.pollAll();
    expect(errors).toHaveLength(1);
    expect(bridge.getStats()).toMatchObject({
      totalCostUsd: 10,
      totalTokens: 100,
      costUsageComplete: true,
      tokenUsageComplete: true,
    });
    expect(new CostTracker({ workspace, agentId: "support" }).generateReport()).toMatchObject({
      totalCalls: 1,
      totalCostUsd: 10,
      totalTokens: 100,
    });
  } finally {
    await bridge.stop();
    rmSync(workspace, { recursive: true, force: true });
  }
});
