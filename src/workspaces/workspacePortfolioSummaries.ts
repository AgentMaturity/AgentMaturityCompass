import { loadBinderCache } from "../audit/binderStore.js";
import { benchComparisonLatestForApi, benchImportsForApi } from "../bench/benchApi.js";
import { loadLatestForecastArtifact } from "../forecast/forecastStore.js";
import type { WorkspaceManager } from "./workspaceManager.js";

/**
 * Per-workspace rows of the host portfolio pages (/host/api/portfolio/forecast, /host/api/bench/portfolio,
 * /host/api/audit/portfolio). Each reads one workspace through the manager and never throws: a workspace that
 * cannot be read reports as missing or unavailable, so one bad workspace does not fail the whole portfolio.
 */

export function summarizeWorkspaceForecast(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  generatedTs: number | null;
  status: "OK" | "INSUFFICIENT_EVIDENCE" | "MISSING";
  maturityOverall: number | null;
  integrityIndex: number | null;
  riskIndexComposite: number | null;
  valueComposite: number | null;
  advisoryCount: number;
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = loadLatestForecastArtifact(context.workspaceDir, {
        type: "WORKSPACE",
        id: "workspace"
      });
      if (!latest) {
        return {
          workspaceId,
          generatedTs: null,
          status: "MISSING" as const,
          maturityOverall: null,
          integrityIndex: null,
          riskIndexComposite: null,
          valueComposite: null,
          advisoryCount: 0
        };
      }
      const maturityOverall =
        latest.series.maturityOverall.points[latest.series.maturityOverall.points.length - 1]?.value ?? null;
      const integrityIndex =
        latest.series.integrityIndex.points[latest.series.integrityIndex.points.length - 1]?.value ?? null;
      const riskIds = [
        "EcosystemFocusRisk",
        "ClarityPathRisk",
        "EconomicSignificanceRisk",
        "RiskAssuranceRisk",
        "DigitalDualityRisk"
      ] as const;
      const riskValues = riskIds
        .map((id) => latest.series.indices[id]?.points.at(-1)?.value)
        .filter((value): value is number => typeof value === "number");
      const riskIndexComposite =
        riskValues.length > 0 ? Number((riskValues.reduce((sum, value) => sum + value, 0) / riskValues.length).toFixed(6)) : null;
      const valueIds = ["EmotionalValue", "FunctionalValue", "EconomicValue", "BrandValue", "LifetimeValue"] as const;
      const valueValues = valueIds
        .map((id) => latest.series.value[id]?.points.at(-1)?.value)
        .filter((value): value is number => typeof value === "number");
      const valueComposite =
        valueValues.length > 0 ? Number((valueValues.reduce((sum, value) => sum + value, 0) / valueValues.length).toFixed(6)) : null;
      return {
        workspaceId,
        generatedTs: latest.generatedTs,
        status: latest.status,
        maturityOverall,
        integrityIndex,
        riskIndexComposite,
        valueComposite,
        advisoryCount: latest.advisories.length
      };
    });
  } catch {
    return {
      workspaceId,
      generatedTs: null,
      status: "MISSING",
      maturityOverall: null,
      integrityIndex: null,
      riskIndexComposite: null,
      valueComposite: null,
      advisoryCount: 0
    };
  }
}

export function summarizeWorkspaceBench(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  comparisonTs: number | null;
  ecosystemPercentile: number | null;
  peerGroup: string | null;
  warnings: string[];
  importsCount: number;
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = benchComparisonLatestForApi(context.workspaceDir).latest;
      const importsCount = benchImportsForApi(context.workspaceDir).length;
      if (!latest) {
        return {
          workspaceId,
          comparisonTs: null,
          ecosystemPercentile: null,
          peerGroup: null,
          warnings: ["NO_COMPARISON"],
          importsCount
        };
      }
      return {
        workspaceId,
        comparisonTs: latest.generatedTs,
        ecosystemPercentile: latest.percentiles.overall ?? null,
        peerGroup: latest.peerGroup.id,
        warnings: latest.warnings,
        importsCount
      };
    });
  } catch {
    return {
      workspaceId,
      comparisonTs: null,
      ecosystemPercentile: null,
      peerGroup: null,
      warnings: ["BENCH_UNAVAILABLE"],
      importsCount: 0
    };
  }
}

export function summarizeWorkspaceAudit(manager: WorkspaceManager, workspaceId: string): {
  workspaceId: string;
  generatedTs: number | null;
  trustLabel: "LOW" | "MEDIUM" | "HIGH" | null;
  controls: { pass: number; fail: number; insufficient: number };
  binderId: string | null;
  status: "OK" | "INSUFFICIENT_EVIDENCE" | "MISSING";
} {
  try {
    return manager.withWorkspace(workspaceId, (context) => {
      const latest = loadBinderCache({
        workspace: context.workspaceDir,
        scopeType: "WORKSPACE",
        scopeId: "workspace"
      });
      if (!latest) {
        return {
          workspaceId,
          generatedTs: null,
          trustLabel: null,
          controls: {
            pass: 0,
            fail: 0,
            insufficient: 0
          },
          binderId: null,
          status: "MISSING" as const
        };
      }
      const controls = latest.sections.controls.families.reduce(
        (acc, family) => {
          acc.pass += family.statusSummary.pass;
          acc.fail += family.statusSummary.fail;
          acc.insufficient += family.statusSummary.insufficient;
          return acc;
        },
        { pass: 0, fail: 0, insufficient: 0 }
      );
      return {
        workspaceId,
        generatedTs: latest.generatedTs,
        trustLabel: latest.trust.trustLabel,
        controls,
        binderId: latest.binderId,
        status: latest.sections.maturity.status
      };
    });
  } catch {
    return {
      workspaceId,
      generatedTs: null,
      trustLabel: null,
      controls: {
        pass: 0,
        fail: 0,
        insufficient: 0
      },
      binderId: null,
      status: "MISSING"
    };
  }
}
