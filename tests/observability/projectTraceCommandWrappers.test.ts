/**
 * In-process tests of the `amc trace` metric, monitor, research, research-schedule and incident command wrappers.
 * The signed stores behind them have their own fixture tests (projectTraceIncidents, projectCostResearch); here they
 * are replaced so each wrapper's argument mapping, printed output and refusals are checked directly.
 */
import { Command } from "commander";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const incidents = vi.hoisted(() => ({
  configureIncidentSink: vi.fn(async () => ({ sink: "configured" })),
  configureIncidentProvider: vi.fn(async () => ({ provider: "configured" })),
  dispatchIncidentProvider: vi.fn(async () => ({ dispatched: true })),
  deliverProjectIncident: vi.fn(async () => ({ delivered: true })),
  flagProjectIncident: vi.fn(async () => ({ flagged: true })),
  linkIncidentCase: vi.fn(async () => ({ linked: true })),
  projectIncidentRecurrence: vi.fn(() => ({ recurrence: true })),
  projectIncidentStatus: vi.fn(() => ({ status: "open" })),
}));
const schedules = vi.hoisted(() => ({
  createResearchSchedule: vi.fn(async () => ({ id: "sched" })),
  researchScheduleStatus: vi.fn((): { nextWindowEndMs: number | null } => ({ nextWindowEndMs: null })),
  tickResearchSchedule: vi.fn(async () => ({ state: "completed", proposalId: "p1" })),
  cancelResearchSchedule: vi.fn(async () => ({ cancelled: true })),
  decideResearchProposal: vi.fn(async () => ({ decided: true })),
}));
const metrics = vi.hoisted(() => ({
  saveProjectMetric: vi.fn(() => "metric-id"),
  saveProjectMonitor: vi.fn(() => "monitor-id"),
  listProjectMetricRevisions: vi.fn(() => [{ id: "r1", name: "n1" }]),
  loadProjectMetric: vi.fn(() => ({ loaded: true })),
  sampleProjectMetric: vi.fn(() => ({
    startMs: 0, endMs: 10, unit: "spans", unavailable: 0, conflicts: 1, excluded: 2, issues: [{ kind: "LLM" }],
    overall: { group: "all", status: "measured", value: 3, spanCount: 3, measured: 3, unknown: 0 },
    groups: [{ group: "TOOL", status: "insufficient", value: null, spanCount: 1, measured: 0, unknown: 1 }],
  })),
  checkProjectMonitor: vi.fn(async () => ({ state: "ok" })),
  projectMonitorHistory: vi.fn(() => ({ history: [] })),
  researchProjectCosts: vi.fn(async () => ({ cost: "report" })),
  runProjectTraceResearch: vi.fn(async () => ({ research: "report" })),
}));
vi.mock("../../src/observability/projectTraceIncidents.js", () => incidents);
vi.mock("../../src/observability/projectResearchSchedule.js", () => schedules);
vi.mock("../../src/observability/projectTraceMetrics.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/observability/projectTraceMetrics.js")>()),
  saveProjectMetric: metrics.saveProjectMetric, saveProjectMonitor: metrics.saveProjectMonitor,
  listProjectMetricRevisions: metrics.listProjectMetricRevisions, loadProjectMetric: metrics.loadProjectMetric,
  sampleProjectMetric: metrics.sampleProjectMetric,
}));
vi.mock("../../src/observability/projectTraceMonitor.js", () => ({
  checkProjectMonitor: metrics.checkProjectMonitor, projectMonitorHistory: metrics.projectMonitorHistory,
}));
vi.mock("../../src/observability/projectCostResearch.js", () => ({ researchProjectCosts: metrics.researchProjectCosts }));
vi.mock("../../src/observability/projectTraceResearch.js", () => ({ runProjectTraceResearch: metrics.runProjectTraceResearch }));

import { registerProjectTraceMetricCommands } from "../../src/observability/projectTraceMetricCommands.js";

const cwd = process.cwd();
let workspace = "";
let logs: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-trace-wrappers-")));
  process.chdir(workspace);
  logs = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  process.chdir(cwd);
  vi.clearAllMocks();
  vi.restoreAllMocks();
  rmSync(workspace, { recursive: true, force: true });
});

function program(): Command {
  const root = new Command().exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  registerProjectTraceMetricCommands(root);
  return root;
}
const run = (...args: string[]) => program().parseAsync(["node", "amc", ...args]);
const printed = () => JSON.parse(String(logs.mock.calls.at(-1)?.[0]));
const scopeArgs = ["--agent", "a1", "--project", "p1"];

describe("trace metric and monitor commands", () => {
  const metricFile = () => {
    const path = join(workspace, "metric.json");
    writeFileSync(path, JSON.stringify({ schema: "amc.project-trace-metric/v1", agentId: "a1", projectId: "p1", name: "Errors",
      operation: "error_rate", groupBy: "kind", traffic: "all", windowMs: 1000, minimum: 1 }));
    return path;
  };

  it("saves and previews a validated definition and refuses an invalid one", async () => {
    const path = metricFile();
    await run("metric", "save", path);
    expect(printed()).toEqual({ id: "metric-id" });
    expect(metrics.saveProjectMetric).toHaveBeenCalledWith(workspace, expect.objectContaining({ name: "Errors", operation: "error_rate" }));
    await run("metric", "preview", path, "--end", "5000");
    expect(metrics.sampleProjectMetric).toHaveBeenLastCalledWith(workspace, expect.objectContaining({ name: "Errors" }), 5000);
    const bad = join(workspace, "bad.json");
    writeFileSync(bad, JSON.stringify({ schema: "amc.project-trace-metric/v1", name: "x" }));
    await expect(run("metric", "save", bad)).rejects.toThrow();
    expect(metrics.saveProjectMetric).toHaveBeenCalledTimes(1);
  });

  it("lists, samples as JSON or table, and reports issues", async () => {
    await run("metric", "list", ...scopeArgs);
    expect(metrics.listProjectMetricRevisions).toHaveBeenCalledWith(workspace, { agentId: "a1", projectId: "p1" }, "metrics");
    expect(printed()).toEqual([{ id: "r1", name: "n1" }]);
    await run("metric", "sample", "rev", "--end", "10", ...scopeArgs);
    expect(metrics.loadProjectMetric).toHaveBeenCalledWith(workspace, { agentId: "a1", projectId: "p1" }, "rev");
    expect(printed()).toMatchObject({ unit: "spans", overall: { value: 3 } });
    logs.mockClear();
    await run("metric", "sample", "rev", "--end", "10", "--table", ...scopeArgs);
    expect(logs.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "group\tstate\tvalue\tunit\tspans\tmeasured\tunknown", "all\tmeasured\t3\tspans\t3\t3\t0", "TOOL\tinsufficient\tunavailable\tspans\t1\t0\t1",
    ]);
    await run("metric", "issues", "rev", "--end", "10", ...scopeArgs);
    expect(printed()).toEqual({ startMs: 0, endMs: 10, incomplete: true, unavailable: 0, conflicts: 1, excluded: 2, issues: [{ kind: "LLM" }] });
  });

  it("saves, lists, checks and reads monitor history", async () => {
    const path = join(workspace, "monitor.json");
    writeFileSync(path, JSON.stringify({ schema: "amc.project-trace-monitor/v1", agentId: "a1", projectId: "p1", name: "Watch",
      metricId: "a".repeat(64), direction: "above", threshold: 0.5, owner: "ops", delayMs: 0, breachWindows: 1, recoveryWindows: 1 }));
    await run("monitor", "save", path);
    expect(printed()).toEqual({ id: "monitor-id" });
    await run("monitor", "list", ...scopeArgs);
    expect(metrics.listProjectMetricRevisions).toHaveBeenLastCalledWith(workspace, { agentId: "a1", projectId: "p1" }, "monitors");
    await run("monitor", "check", "rev", "--end", "99", ...scopeArgs);
    expect(metrics.checkProjectMonitor).toHaveBeenCalledWith(workspace, { agentId: "a1", projectId: "p1" }, "rev", 99);
    expect(printed()).toEqual({ state: "ok" });
    await run("monitor", "history", "rev", ...scopeArgs);
    expect(printed()).toEqual({ history: [] });
  });
});

describe("trace research", () => {
  const window = ["--from", "1", "--until", "2", "--max-receipts", "3", "--traffic", "all"];

  it("routes cost-anomaly to cost research and refuses options it does not accept", async () => {
    await run("research", "cost-anomaly", ...scopeArgs, ...window, "--increase-percent", "25", "--session-token-file", "tok");
    expect(metrics.researchProjectCosts).toHaveBeenCalledWith(workspace,
      { agentId: "a1", projectId: "p1", fromMs: 1, untilMs: 2, maxReceipts: 3, traffic: "all", increasePercent: 25 }, "tok", expect.any(AbortSignal));
    expect(printed()).toEqual({ cost: "report" });
    await run("research", "cost-anomaly", ...scopeArgs, ...window);
    expect(metrics.researchProjectCosts).toHaveBeenLastCalledWith(workspace, expect.objectContaining({ increasePercent: undefined }), undefined, expect.any(AbortSignal));
    await expect(run("research", "cost-anomaly", ...scopeArgs, ...window, "--expected-kinds", "LLM")).rejects.toThrow("billing window options only");
    await expect(run("research", "cost-anomaly", ...scopeArgs, ...window, "--online-job", "j")).rejects.toThrow("billing window options only");
    expect(process.listenerCount("SIGINT")).toBe(0);
  });

  it("routes other jobs to trace research and refuses a cost-only option", async () => {
    await run("research", "triage", ...scopeArgs, ...window, "--expected-kinds", "LLM,TOOL", "--online-job", "j1", "--session-token-file", "tok");
    expect(metrics.runProjectTraceResearch).toHaveBeenCalledWith(workspace, { agentId: "a1", projectId: "p1", job: "triage", fromMs: 1, untilMs: 2,
      maxReceipts: 3, traffic: "all", expectedKinds: ["LLM", "TOOL"], onlineJobId: "j1" }, { signal: expect.any(AbortSignal), sessionTokenFile: "tok" });
    expect(printed()).toEqual({ research: "report" });
    await expect(run("research", "triage", ...scopeArgs, ...window, "--increase-percent", "5")).rejects.toThrow("cost-anomaly only");
    expect(metrics.runProjectTraceResearch).toHaveBeenCalledTimes(1);
  });
});

describe("trace research-schedule", () => {
  const session = ["--session-token-file", "tok"];
  const ctx = () => ({ workspace, session: "tok" });

  it("creates from a bounded definition file and runs status, cancel, tick, accept and dismiss", async () => {
    const def = join(workspace, "schedule.json");
    writeFileSync(def, JSON.stringify({ job: "triage" }));
    await run("research-schedule", "create", def, ...session);
    expect(schedules.createResearchSchedule).toHaveBeenCalledWith(ctx(), { job: "triage" });
    expect(printed()).toEqual({ id: "sched" });
    await run("research-schedule", "status", "s1", ...session);
    expect(schedules.researchScheduleStatus).toHaveBeenCalledWith(ctx(), "s1");
    await run("research-schedule", "cancel", "s1", ...session);
    expect(printed()).toEqual({ cancelled: true });
    await run("research-schedule", "tick", "s1", "--window-end", "77", ...session);
    expect(schedules.tickResearchSchedule).toHaveBeenCalledWith(ctx(), "s1", 77);
    await run("research-schedule", "accept", "s1", "p1", "--reason", "useful", ...session);
    expect(schedules.decideResearchProposal).toHaveBeenLastCalledWith(ctx(), "s1", "p1", "accepted", "useful");
    await run("research-schedule", "dismiss", "s1", "p2", "--reason", "noise", ...session);
    expect(schedules.decideResearchProposal).toHaveBeenLastCalledWith(ctx(), "s1", "p2", "dismissed", "noise");
    await expect(run("research-schedule", "status", "s1")).rejects.toThrow(/session-token-file/);
  });

  it("runs due windows up to the selected count, stops at a future window, and refuses a bad count", async () => {
    const past = Date.now() - 10_000;
    schedules.researchScheduleStatus
      .mockReturnValueOnce({ nextWindowEndMs: past })
      .mockReturnValueOnce({ nextWindowEndMs: past + 1 })
      .mockReturnValueOnce({ nextWindowEndMs: Date.now() + 60_000 });
    await run("research-schedule", "run-due", "s1", "--max-windows", "5", ...session);
    expect(printed()).toEqual({ id: "s1", windows: [{ toMs: past, state: "completed", proposal: "p1" }, { toMs: past + 1, state: "completed", proposal: "p1" }],
      externalCostUsd: 0 });
    expect(schedules.tickResearchSchedule).toHaveBeenCalledWith(ctx(), "s1", past, expect.any(AbortSignal));
    expect(process.listenerCount("SIGTERM")).toBe(0);

    schedules.researchScheduleStatus.mockReturnValue({ nextWindowEndMs: past });
    await run("research-schedule", "run-due", "s1", ...session);
    expect(printed().windows).toHaveLength(1);
    schedules.researchScheduleStatus.mockReturnValue({ nextWindowEndMs: null });
    await run("research-schedule", "run-due", "s1", ...session);
    expect(printed().windows).toEqual([]);
    for (const bad of ["0", "33", "1.5", "x"])
      await expect(run("research-schedule", "run-due", "s1", "--max-windows", bad, ...session)).rejects.toThrow("Select 1 to 32 windows.");
  });
});

describe("trace incident", () => {
  const base = ["--agent", "a1", "--project", "p1", "--session-token-file", "tok"];
  const ctx = () => ({ workspace, session: "tok", scope: { agentId: "a1", projectId: "p1" }, monitorId: "m1" });

  it("reads status and flags ack and silence with the signed breach end", async () => {
    await run("incident", "status", "m1", ...base, "--breach-end", "100");
    expect(incidents.projectIncidentStatus).toHaveBeenCalledWith(ctx(), 100);
    expect(printed()).toEqual({ status: "open" });
    await run("incident", "ack", "m1", ...base, "--breach-end", "100", "--reason", "seen");
    expect(incidents.flagProjectIncident).toHaveBeenLastCalledWith(ctx(), 100, "ack", "seen", undefined);
    await run("incident", "silence", "m1", ...base, "--breach-end", "100", "--reason", "quiet", "--until", "500");
    expect(incidents.flagProjectIncident).toHaveBeenLastCalledWith(ctx(), 100, "silence", "quiet", 500);
    await expect(run("incident", "silence", "m1", ...base, "--breach-end", "100", "--reason", "quiet")).rejects.toThrow(/--until/);
  });

  it("configures a sink or provider only when exactly one of a name or --disable is given", async () => {
    await run("incident", "configure-sink", "m1", ...base, "--sink", "outbox");
    expect(incidents.configureIncidentSink).toHaveBeenLastCalledWith(ctx(), "outbox");
    await run("incident", "configure-sink", "m1", ...base, "--disable");
    expect(incidents.configureIncidentSink).toHaveBeenLastCalledWith(ctx(), null);
    await expect(run("incident", "configure-sink", "m1", ...base)).rejects.toThrow("Select a local sink name or disable delivery.");
    await expect(run("incident", "configure-sink", "m1", ...base, "--sink", "x", "--disable")).rejects.toThrow("Select a local sink name");
    await run("incident", "configure-provider", "m1", ...base, "--channel", "approved");
    expect(incidents.configureIncidentProvider).toHaveBeenLastCalledWith(ctx(), "approved");
    await run("incident", "configure-provider", "m1", ...base, "--disable");
    expect(incidents.configureIncidentProvider).toHaveBeenLastCalledWith(ctx(), null);
    expect(printed()).toEqual({ provider: "configured" });
    await expect(run("incident", "configure-provider", "m1", ...base)).rejects.toThrow("Select a connector or disable external delivery.");
    expect(incidents.configureIncidentSink).toHaveBeenCalledTimes(2);
    expect(incidents.configureIncidentProvider).toHaveBeenCalledTimes(2);
  });

  it("delivers locally or through the provider and refuses a retry without a provider", async () => {
    const deliver = [...base, "--breach-end", "100", "--transition", "breach"];
    await run("incident", "deliver", "m1", ...deliver);
    expect(incidents.deliverProjectIncident).toHaveBeenCalledWith(ctx(), 100, "breach");
    await run("incident", "deliver", "m1", ...deliver, "--provider", "--retry");
    expect(incidents.dispatchIncidentProvider).toHaveBeenLastCalledWith(ctx(), 100, "breach", true);
    await run("incident", "deliver", "m1", ...deliver, "--provider");
    expect(incidents.dispatchIncidentProvider).toHaveBeenLastCalledWith(ctx(), 100, "breach", undefined);
    await expect(run("incident", "deliver", "m1", ...deliver, "--retry")).rejects.toThrow("Only a provider dispatch accepts an explicit retry.");
    expect(incidents.deliverProjectIncident).toHaveBeenCalledTimes(1);
  });

  it("reads recurrence and links a case with or without a canonical decision packet", async () => {
    await run("incident", "recurrence", "m1", ...base, "--breach-end", "100", "--link-sequence", "3", "--through", "900");
    expect(incidents.projectIncidentRecurrence).toHaveBeenCalledWith(ctx(), 100, 3, 900);
    const link = [...base, "--breach-end", "100", "--issue", "fp", "--dataset", "ds", "--revision", "rv", "--example", "ex"];
    await run("incident", "link-case", "m1", ...link);
    expect(incidents.linkIncidentCase).toHaveBeenLastCalledWith(ctx(), 100,
      { fingerprint: "fp", dataset: "ds", revision: "rv", exampleId: "ex", decisionPacket: undefined });
    const packet = join(workspace, "decision.json");
    writeFileSync(packet, '{"a":1,"b":[2]}');
    await run("incident", "link-case", "m1", ...link, "--decision", packet);
    expect(incidents.linkIncidentCase).toHaveBeenLastCalledWith(ctx(), 100, expect.objectContaining({ decisionPacket: { a: 1, b: [2] } }));
    expect(printed()).toEqual({ linked: true });
    const linked = join(workspace, "linked.json");
    symlinkSync(packet, linked);
    await expect(run("incident", "link-case", "m1", ...link, "--decision", linked)).rejects.toThrow();
    writeFileSync(packet, '{"b":1, "a":2}');
    await expect(run("incident", "link-case", "m1", ...link, "--decision", packet)).rejects.toThrow();
    expect(incidents.linkIncidentCase).toHaveBeenCalledTimes(2);
  });
});
