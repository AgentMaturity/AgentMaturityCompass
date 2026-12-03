import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { sha256Hex } from "../../src/utils/hash.js";
import { revokeSessionByToken } from "../../src/auth/authApi.js";
import { CostTracker, type CostRecord } from "../../src/observability/costTracker.js";
import { researchProjectCosts } from "../../src/observability/projectCostResearch.js";
import { registerProjectTraceMetricCommands } from "../../src/observability/projectTraceMetricCommands.js";
import { projectResearchToolInput } from "../../src/observability/projectTraceResearch.js";
import { buildTrace } from "../../src/watch/observabilityUsage.js";
import { governanceFixture, cleanupGovernanceFixtures, loginAs, AGENT } from "../governor/governanceFixture.js";

const cwd = process.cwd();
afterEach(() => {
  process.chdir(cwd);
  vi.restoreAllMocks();
  cleanupGovernanceFixtures();
});
function setup() {
  const { workspace } = governanceFixture(),
    { tokenFile } = loginAs(workspace, "research-owner", ["OWNER"]);
  const fromMs = Date.now() - 12_000,
    untilMs = fromMs + 5_000;
  const options = {
    agentId: AGENT,
    projectId: "support",
    fromMs,
    untilMs,
    maxReceipts: 32,
    traffic: "all-recorded" as const,
  };
  const directory = join(workspace, ".amc", "agents", AGENT, "costs");
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "cost_records.json");
  const record = (
    id: string,
    ts: number,
    costUsd: number | null,
    extra: Partial<CostRecord> = {}
  ): CostRecord => ({
    id,
    ts,
    costUsd,
    costSource: costUsd === null ? "unknown" : "reported",
    agentId: AGENT,
    traceId: id,
    projectId: "support",
    billingVersion: 2,
    model: "chat",
    provider: "engine",
    durationMs: 10,
    totalTokens: 10,
    completionTokens: 4,
    promptTokens: 6,
    status: "ok",
    ...extra,
  });
  // Controlled historical-format snapshots allow coverage of legacy bases and credits.
  const save = (rows: CostRecord[]) => {
    const text = JSON.stringify(rows);
    writeFileSync(path, text);
    writeFileSync(
      join(directory, "cost_coverage.json"),
      JSON.stringify({
        schema: "amc.watch.cost-coverage/v2",
        agentId: AGENT,
        recordsSha256: sha256Hex(text),
        evictedFamilies: Buffer.alloc(8192).toString("base64"),
        retainedFromMs: 0,
      })
    );
  };
  const read = () => researchProjectCosts(workspace, options, tokenFile);
  return { workspace, tokenFile, options, record, save, read, path, fromMs, untilMs };
}

it("reads the real Watch writer through the registered research command, ranks contributors and repeats deterministically", async () => {
  const f = setup(),
    t = f.fromMs,
    writer = new CostTracker({ workspace: f.workspace, agentId: AGENT });
  function post(id: string, ts: number, model: string, amount: number, projectId = "support") {
    const trace = buildTrace(id, [
      {
        traceId: id,
        spanId: "s",
        kind: "llm_call",
        name: "call",
        startTimeMs: ts - 1,
        endTimeMs: ts,
        durationMs: 1,
        status: "ok",
        model,
        provider: "engine",
        costUsd: amount,
      },
    ]);
    writer.recordTrace({ ...trace, projectId });
  }
  post("past", t - 5001, "outside", 999);
  post("baseline", t - 5000, "smaller", 0.1);
  post("current-a", t, "smaller", 0.2);
  post("current-b", t + 1, "larger", 0.3);
  post("foreign", t + 1, "foreign-model", 1000, "foreign");
  post("future", f.untilMs, "outside", 999);
  writer.flush();
  const normal = new Command();
  registerProjectTraceMetricCommands(normal.command("trace"));
  process.chdir(f.workspace);
  const logs = vi.spyOn(console, "log").mockImplementation(() => undefined);
  await normal.parseAsync(
    [
      "trace",
      "research",
      "cost-anomaly",
      "--agent",
      AGENT,
      "--project",
      "support",
      "--from",
      String(t),
      "--until",
      String(f.untilMs),
      "--max-receipts",
      "3",
      "--traffic",
      "all-recorded",
      "--session-token-file",
      f.tokenFile,
    ],
    { from: "user" }
  );
  const report = JSON.parse(String(logs.mock.calls.at(-1)?.[0]));
  expect(report).toMatchObject({
    state: "increase",
    reportedDeltaUsd: "0.4",
    examined: 3,
    baseline: { calls: 1, reportedNetUsd: "0.1" },
    current: { calls: 2, reportedNetUsd: "0.5" },
    findings: [
      { model: "larger", observedReportedDeltaUsd: "0.3" },
      { model: "smaller", observedReportedDeltaUsd: "0.1" },
    ],
  });
  expect(report.findings[0].currentCitations[0]).toMatchObject({
    id: expect.stringMatching(/^[a-f0-9]{64}$/),
    digest: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(
    await researchProjectCosts(f.workspace, { ...f.options, increasePercent: 400 }, f.tokenFile)
  ).toMatchObject({ state: "increase" });
  expect(
    await researchProjectCosts(f.workspace, { ...f.options, increasePercent: 401 }, f.tokenFile)
  ).toMatchObject({ state: "within_threshold" });
  expect(JSON.stringify(report)).not.toContain("foreign-model");
  expect(await researchProjectCosts(f.workspace, { ...f.options, maxReceipts: 3 }, f.tokenFile)).toEqual(
    report
  );
  expect(await researchProjectCosts(f.workspace, { ...f.options, maxReceipts: 2 }, f.tokenFile)).toMatchObject({
    state: "budget_exhausted",
    findings: [],
  });
});

it("preserves missing, estimated, unattributed, credit, zero and failed amounts without issuing a measured-spend finding", async () => {
  const f = setup(),
    t = f.fromMs;
  f.save([
    f.record("baseline", t - 10, 1),
    f.record("free", t, 0),
    f.record("charge", t, 5, { status: "error" }),
    f.record("credit", t, -0.05),
    f.record("estimate", t, 2, { costSource: "estimated" }),
    f.record("unknown", t, null),
    f.record("old", t, 7, { costSource: undefined }),
    f.record("unassigned-secret-attempt", t, 777, { projectId: undefined }),
  ]);
  const report = await f.read();
  expect(report).toMatchObject({
    state: "insufficient_evidence",
    reportedDeltaUsd: null,
    findings: [],
    current: {
      calls: 6,
      failedCalls: 1,
      reportedRows: 3,
      reportedNetUsd: "4.95",
      reportedCreditRows: 1,
      reportedCreditUsd: "-0.05",
      reportedZeroRows: 1,
      unpriced: 1,
      estimatedRows: 1,
      estimatedUsd: "2",
      unclassifiedRows: 1,
      unclassifiedUsd: "7",
      unscoped: 1,
    },
  });
  expect(JSON.stringify(report)).not.toContain("unassigned-secret-attempt");
  f.save([f.record("free", t - 1, 0), f.record("charge", t, 1)]);
  expect(await f.read()).toMatchObject({ state: "nonpositive_baseline", reportedDeltaUsd: "1", findings: [] });
  f.save([f.record("current", t, 1)]);
  expect(await f.read()).toMatchObject({
    state: "insufficient_evidence",
    reportedDeltaUsd: null,
    baseline: { calls: 0 },
  });
});

it("reconciles parent and child amounts across window edges and accepts a late bill on subsequent reads", async () => {
  const f = setup(),
    t = f.fromMs;
  const parent = f.record("root", t - 1, 10, { sourceTraceKey: "family", spanId: "p" });
  const child = f.record("child", t, 10, { sourceTraceKey: "family", parentSpanId: "p", spanId: "c" });
  const baseline = f.record("baseline", t - 1, 3),
    unknown = f.record("retry", t, null),
    actual = { ...unknown, costUsd: 2, costSource: "reported" as const };
  f.save([parent, child, baseline, unknown]);
  expect(await f.read()).toMatchObject({
    state: "insufficient_evidence",
    baseline: { reportedNetUsd: "3" },
    current: { reportedNetUsd: "10", unpriced: 1 },
  });
  f.save([parent, child, baseline, actual]);
  expect(await f.read()).toMatchObject({
    state: "increase",
    baseline: { reportedNetUsd: "3" },
    current: { reportedNetUsd: "12" },
    reportedDeltaUsd: "9",
  });
  f.save([baseline, { ...baseline, costUsd: 5 }]);
  await expect(f.read()).rejects.toThrow(/duplicate/i);
});

it("requires a current owner and complete valid windows; traffic filters and billing access stay separate from the MCP grant", async () => {
  const f = setup();
  const operator = loginAs(f.workspace, "cost-operator", ["OPERATOR"]);
  await expect(researchProjectCosts(f.workspace, f.options, operator.tokenFile)).rejects.toThrow(/owner/);
  await expect(researchProjectCosts(f.workspace, f.options, undefined)).rejects.toThrow(/owner/);
  expect(projectResearchToolInput.safeParse({ ...f.options, job: "cost-anomaly" }).success).toBe(false);
  await expect(
    researchProjectCosts(f.workspace, { ...f.options, untilMs: Date.now() + 1000 }, f.tokenFile)
  ).rejects.toThrow(/ended/);
  await expect(
    researchProjectCosts(f.workspace, { ...f.options, increasePercent: 0 }, f.tokenFile)
  ).rejects.toThrow();
  const control = new AbortController();
  control.abort();
  expect(await researchProjectCosts(f.workspace, f.options, f.tokenFile, control.signal)).toMatchObject({
    state: "cancelled",
    findings: [],
  });
  f.save([f.record("one", f.fromMs, 1)]);
  const pending = f.read();
  revokeSessionByToken({ workspace: f.workspace, token: readFileSync(f.tokenFile, "utf8").trim() });
  await expect(pending).rejects.toThrow(/tracked local human/);
});

it.each(["age", "capacity"])(
  "withholds a spurious increase after %s eviction and preserves the lost-history frontier across restart",
  async (mode) => {
    const f = setup();
    const times = { oldest: f.fromMs - 4900, recent: f.fromMs - 10, current: f.fromMs + 10 };
    // First inserted is *newer* than second; the capacity rule evicts by insertion order.
    const maxAge = (Date.now() - f.fromMs + 2000) / 86_400_000;
    const tracker = new CostTracker({
      workspace: f.workspace,
      agentId: AGENT,
      retentionDays: mode === "age" ? maxAge : 90,
    });
    if (mode === "capacity") Object.assign(tracker, { maxRecords: 2 });
    function put(tracker: CostTracker, id: string, ts: number, amount: number) {
      tracker.recordTrace({
        ...buildTrace(id, [
          {
            traceId: id,
            spanId: "s",
            name: "call",
            kind: "llm_call",
            startTimeMs: ts - 1,
            endTimeMs: ts,
            durationMs: 1,
            status: "ok",
            costUsd: amount,
            costSource: "reported",
            model: "chat",
          },
        ]),
        projectId: "support",
      });
    }
    put(tracker, "dropped", mode === "age" ? times.oldest : times.recent, 9);
    put(tracker, "retained-baseline", mode === "age" ? times.recent : times.oldest, 1);
    put(tracker, "current", times.current, 10);
    tracker.flush();
    const expectedFloor = (mode === "age" ? times.oldest : times.recent) + 1;
    expect(await f.read()).toMatchObject({
      state: "insufficient_evidence",
      retainedFromMs: expectedFloor,
      baseline: { reportedNetUsd: "1", retained: false },
      current: { reportedNetUsd: "10", retained: true },
      findings: [],
    });
    const reopened = new CostTracker({ workspace: f.workspace, agentId: AGENT });
    put(reopened, "additional", times.current + 1, 2);
    reopened.flush();
    expect(await f.read()).toMatchObject({
      state: "insufficient_evidence",
      retainedFromMs: expectedFloor,
      findings: [],
    });
  }
);
it("makes legacy or interrupted coverage unknown and establishes a conservative frontier on the next managed update", async () => {
  const f = setup(),
    historical = [f.record("before", f.fromMs - 1, 1), f.record("after", f.fromMs, 5)];
  f.save(historical);
  unlinkSync(join(f.path, "..", "cost_coverage.json"));
  expect(await f.read()).toMatchObject({ state: "insufficient_evidence", retainedFromMs: null, findings: [] });
  f.save(historical);
  writeFileSync(f.path, JSON.stringify(historical, null, 2));
  expect(await f.read()).toMatchObject({ state: "insufficient_evidence", retainedFromMs: null, findings: [] });
  const writer = new CostTracker({ workspace: f.workspace, agentId: AGENT });
  const t = Date.now(),
    span = {
      traceId: "new",
      spanId: "s",
      name: "call",
      kind: "llm_call" as const,
      startTimeMs: t - 1,
      endTimeMs: t,
      durationMs: 1,
      status: "ok" as const,
      costUsd: 2,
    };
  writer.recordTrace({ ...buildTrace("new", [span]), projectId: "support" });
  writer.flush();
  const report = await f.read();
  expect(report).toMatchObject({ state: "insufficient_evidence", findings: [] });
  expect("retainedFromMs" in report && report.retainedFromMs! >= t).toBe(true);
});

it("withholds the duplicated parent when an earlier itemized child is evicted, including parents that arrive after eviction", async () => {
  const f = setup(),
    base = f.fromMs,
    childMs = base - 8000;
  const seed = (
    source: string,
    id: string,
    ts: number,
    dollars: number,
    parent?: string,
    project = "support"
  ) => ({
    ...buildTrace(source, [
      {
        traceId: source,
        spanId: id,
        name: "call",
        kind: "llm_call" as const,
        startTimeMs: ts - 1,
        endTimeMs: ts,
        status: "ok" as const,
        durationMs: 1,
        costUsd: dollars,
        model: "chat",
        ...(parent ? { parentSpanId: parent } : {}),
      },
    ]),
    projectId: project,
  });
  const tracker = new CostTracker({ workspace: f.workspace, agentId: AGENT });
  tracker.recordTrace(seed("family", "child", childMs, 50, "parent"));
  tracker.recordTrace(seed("late", "child", childMs, 90, "parent"));
  tracker.recordTrace(seed("family", "parent", base + 1, 50));
  tracker.recordTrace(seed("independent-base", "a", base - 1, 1));
  tracker.recordTrace(seed("independent-current", "b", base + 2, 1));
  tracker.recordTrace(seed("other-base", "c", base - 1, 1, undefined, "other"));
  tracker.recordTrace(seed("other-current", "d", base + 2, 3, undefined, "other"));
  tracker.flush();
  expect(await f.read()).toMatchObject({ state: "within_threshold", reportedDeltaUsd: "0" });
  const pruning = new CostTracker({
    workspace: f.workspace,
    agentId: AGENT,
    retentionDays: (Date.now() - base + 6000) / 86400000,
  });
  pruning.recordTrace(seed("new", "s", base + 5001, 1));
  pruning.flush();
  const reopened = new CostTracker({ workspace: f.workspace, agentId: AGENT });
  reopened.recordTrace(seed("late", "parent", base + 3, 90));
  reopened.flush();
  expect(await f.read()).toMatchObject({
    state: "insufficient_evidence",
    retainedFromMs: childMs + 1,
    current: { retained: true, incompleteFamilyRows: 2, reportedNetUsd: "141" },
    reportedDeltaUsd: null,
    findings: [],
  });
  expect(
    await researchProjectCosts(f.workspace, { ...f.options, projectId: "other" }, f.tokenFile)
  ).toMatchObject({ state: "increase", reportedDeltaUsd: "2" });
});
