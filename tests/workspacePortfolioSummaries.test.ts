import { beforeEach, describe, expect, test, vi } from "vitest";

const loaders = vi.hoisted(() => ({ forecast: vi.fn(), comparison: vi.fn(), imports: vi.fn(), binder: vi.fn() }));
vi.mock("../src/forecast/forecastStore.js", () => ({ loadLatestForecastArtifact: loaders.forecast }));
vi.mock("../src/bench/benchApi.js", () => ({ benchComparisonLatestForApi: loaders.comparison, benchImportsForApi: loaders.imports }));
vi.mock("../src/audit/binderStore.js", () => ({ loadBinderCache: loaders.binder }));

import type { WorkspaceManager } from "../src/workspaces/workspaceManager.js";
import { summarizeWorkspaceAudit, summarizeWorkspaceBench, summarizeWorkspaceForecast } from "../src/workspaces/workspacePortfolioSummaries.js";

/** A manager that opens every workspace at one folder, or (with null) cannot open any. */
function managerAt(workspaceDir: string | null): WorkspaceManager {
  return {
    withWorkspace: <T>(_workspaceId: string, fn: (context: { workspaceDir: string }) => T): T => {
      if (workspaceDir === null) throw new Error("workspace unavailable");
      return fn({ workspaceDir });
    }
  } as unknown as WorkspaceManager;
}

const series = (...values: number[]) => ({ points: values.map((value) => ({ value })) });

// The host portfolio pages show one row per workspace; a workspace that cannot be read must not fail the page.
describe("host portfolio workspace summaries", () => {
  beforeEach(() => {
    for (const loader of Object.values(loaders)) loader.mockReset();
  });

  test("a forecast row carries the latest points and the mean of the risk and value indices that have points", () => {
    loaders.forecast.mockReturnValue({
      generatedTs: 1700,
      status: "OK",
      advisories: [{}, {}],
      series: {
        maturityOverall: series(2, 3.5),
        integrityIndex: series(0.25, 0.75),
        indices: { EcosystemFocusRisk: series(10, 20), ClarityPathRisk: series(40), EconomicSignificanceRisk: series() },
        value: { EmotionalValue: series(1), FunctionalValue: series(2), EconomicValue: series(4) }
      }
    });
    expect(summarizeWorkspaceForecast(managerAt("/ws/a"), "a")).toEqual({
      workspaceId: "a",
      generatedTs: 1700,
      status: "OK",
      maturityOverall: 3.5,
      integrityIndex: 0.75,
      riskIndexComposite: 30,
      valueComposite: 2.333333,
      advisoryCount: 2
    });
    expect(loaders.forecast).toHaveBeenCalledWith("/ws/a", { type: "WORKSPACE", id: "workspace" });
  });

  test("a forecast whose newest run measured no integrity shows none, not an older run's", () => {
    const at = (...points: Array<[ts: number, value: number]>) => ({ points: points.map(([ts, value]) => ({ ts, value })) });
    loaders.forecast.mockReturnValue({ generatedTs: 1702, status: "OK", advisories: [],
      series: { maturityOverall: at([1, 3], [2, 0]), integrityIndex: at([1, 0.75]), indices: {}, value: {} } });
    expect(summarizeWorkspaceForecast(managerAt("/ws/a"), "a")).toMatchObject({ maturityOverall: 0, integrityIndex: null });
  });

  test("a forecast without points reports no numbers rather than zeros", () => {
    loaders.forecast.mockReturnValue({
      generatedTs: 1701,
      status: "INSUFFICIENT_EVIDENCE",
      advisories: [],
      series: { maturityOverall: series(), integrityIndex: series(), indices: {}, value: {} }
    });
    expect(summarizeWorkspaceForecast(managerAt("/ws/a"), "a")).toEqual({
      workspaceId: "a",
      generatedTs: 1701,
      status: "INSUFFICIENT_EVIDENCE",
      maturityOverall: null,
      integrityIndex: null,
      riskIndexComposite: null,
      valueComposite: null,
      advisoryCount: 0
    });
  });

  test("a workspace with no forecast, or one that cannot be opened, is a missing forecast row", () => {
    const missing = {
      workspaceId: "a",
      generatedTs: null,
      status: "MISSING",
      maturityOverall: null,
      integrityIndex: null,
      riskIndexComposite: null,
      valueComposite: null,
      advisoryCount: 0
    };
    loaders.forecast.mockReturnValue(null);
    expect(summarizeWorkspaceForecast(managerAt("/ws/a"), "a")).toEqual(missing);
    expect(summarizeWorkspaceForecast(managerAt(null), "a")).toEqual(missing);
  });

  test("a bench row carries the latest comparison and the number of imported benches", () => {
    loaders.comparison.mockReturnValue({
      latest: { generatedTs: 9, percentiles: { overall: 71 }, peerGroup: { id: "fintech" }, warnings: ["SMALL_PEER_GROUP"] }
    });
    loaders.imports.mockReturnValue([{}, {}]);
    expect(summarizeWorkspaceBench(managerAt("/ws/b"), "b")).toEqual({
      workspaceId: "b",
      comparisonTs: 9,
      ecosystemPercentile: 71,
      peerGroup: "fintech",
      warnings: ["SMALL_PEER_GROUP"],
      importsCount: 2
    });
    expect(loaders.comparison).toHaveBeenCalledWith("/ws/b");
    expect(loaders.imports).toHaveBeenCalledWith("/ws/b");

    loaders.comparison.mockReturnValue({ latest: { generatedTs: 10, percentiles: {}, peerGroup: { id: "fintech" }, warnings: [] } });
    expect(summarizeWorkspaceBench(managerAt("/ws/b"), "b").ecosystemPercentile).toBeNull();
  });

  test("a workspace with no comparison says so, and an unreadable bench store is unavailable", () => {
    loaders.comparison.mockReturnValue({ latest: null });
    loaders.imports.mockReturnValue([{}]);
    expect(summarizeWorkspaceBench(managerAt("/ws/b"), "b")).toEqual({
      workspaceId: "b",
      comparisonTs: null,
      ecosystemPercentile: null,
      peerGroup: null,
      warnings: ["NO_COMPARISON"],
      importsCount: 1
    });

    loaders.comparison.mockImplementation(() => {
      throw new Error("comparison file is not valid");
    });
    expect(summarizeWorkspaceBench(managerAt("/ws/b"), "b")).toEqual({
      workspaceId: "b",
      comparisonTs: null,
      ecosystemPercentile: null,
      peerGroup: null,
      warnings: ["BENCH_UNAVAILABLE"],
      importsCount: 0
    });
  });

  test("an audit row adds up the control families of the workspace binder", () => {
    loaders.binder.mockReturnValue({
      generatedTs: 5,
      binderId: "binder-1",
      trust: { trustLabel: "HIGH" },
      sections: {
        maturity: { status: "INSUFFICIENT_EVIDENCE" },
        controls: {
          families: [
            { statusSummary: { pass: 2, fail: 1, insufficient: 0 } },
            { statusSummary: { pass: 3, fail: 0, insufficient: 4 } }
          ]
        }
      }
    });
    expect(summarizeWorkspaceAudit(managerAt("/ws/c"), "c")).toEqual({
      workspaceId: "c",
      generatedTs: 5,
      trustLabel: "HIGH",
      controls: { pass: 5, fail: 1, insufficient: 4 },
      binderId: "binder-1",
      status: "INSUFFICIENT_EVIDENCE"
    });
    expect(loaders.binder).toHaveBeenCalledWith({ workspace: "/ws/c", scopeType: "WORKSPACE", scopeId: "workspace" });
  });

  test("a workspace with no binder, or one that cannot be opened, is a missing audit row", () => {
    const missing = {
      workspaceId: "c",
      generatedTs: null,
      trustLabel: null,
      controls: { pass: 0, fail: 0, insufficient: 0 },
      binderId: null,
      status: "MISSING"
    };
    loaders.binder.mockReturnValue(null);
    expect(summarizeWorkspaceAudit(managerAt("/ws/c"), "c")).toEqual(missing);
    expect(summarizeWorkspaceAudit(managerAt(null), "c")).toEqual(missing);
  });
});
