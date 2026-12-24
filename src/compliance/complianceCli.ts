import { familyReview, type ComplianceFramework, type FamilyReview } from "./frameworks.js";
import type { Station } from "../domains/stations.js";
import { generateComplianceReport, initComplianceMaps, initComplianceMapsAsync, loadVerifiedComplianceMaps, verifyComplianceMapsSignature } from "./complianceEngine.js";
import { mergeMissingBuiltInFrameworks } from "./complianceMapsUpgrade.js";
import YAML from "yaml";
import { assertStartingFile } from "../utils/startingFile.js";
import { defaultComplianceMapsFile } from "./builtInMappings.js";
import { complianceMapsPath } from "./complianceMapPublication.js";
import { writeComplianceReport, diffComplianceReports } from "./complianceReport.js";
import { listAgents } from "../fleet/registry.js";
import { envelopeForComplianceReport } from "../claims/eligibility/adapters/results.js";
import { claimFields, type ClaimFields } from "../claims/eligibility/render.js";
import { parseWindowToMs } from "../utils/time.js";
import type { ClaimEnvelope } from "../claims/eligibility/types.js";

function assertComplianceMapsStart(workspace: string): void {
  assertStartingFile(workspace, complianceMapsPath(workspace), YAML.stringify(defaultComplianceMapsFile()), "amc fix-signatures");
}

export function initComplianceMapsCli(workspace: string): { path: string; sigPath: string } {
  assertComplianceMapsStart(workspace);
  return initComplianceMaps(workspace);
}

/**
 * `--merge` (SH-TRUST-04): keep the workspace's signed mappings and append the built-in frameworks it does not have yet.
 * The existing file is merged only from bytes whose signature verified; an unsigned or tampered file is refused
 * (`ComplianceMapsUntrustedError`) and left untouched (fix3 S11).
 */
export async function initComplianceMapsCliAsync(workspace: string, options: { merge?: boolean } = {}): Promise<{ path: string; sigPath: string }> {
  if (options.merge !== true) assertComplianceMapsStart(workspace);
  return initComplianceMapsAsync(workspace, options.merge === true ? mergeMissingBuiltInFrameworks(loadVerifiedComplianceMaps(workspace)) : undefined);
}

export function verifyComplianceMapsCli(workspace: string): {
  valid: boolean;
  signatureExists: boolean;
  reason: string | null;
  path: string;
  sigPath: string;
} {
  return verifyComplianceMapsSignature(workspace);
}

export function complianceReportCli(params: {
  workspace: string;
  framework: ComplianceFramework;
  window: string;
  outFile: string;
  createOnly?: boolean;
  format: "md" | "json";
  agentId?: string;
  station?: Station;
}): {
  outFile: string;
  report: ReturnType<typeof generateComplianceReport>;
} {
  const report = generateComplianceReport({
    workspace: params.workspace,
    framework: params.framework,
    window: params.window,
    agentId: params.agentId,
    station: params.station
  });
  const outFile = writeComplianceReport({
    workspace: params.workspace,
    outFile: params.outFile,
    createOnly: params.createOnly,
    report,
    format: params.format
  });
  return {
    outFile,
    report
  };
}

export function complianceFleetReportCli(params: {
  workspace: string;
  framework: ComplianceFramework;
  window: string;
  station?: Station;
  windowEndTs?: number;
}): {
  framework: ComplianceFramework;
  station?: Station;
  generatedTs: number;
  windowStartTs: number;
  windowEndTs: number;
  /** Experimental until a named expert signs off, with the family's currency flags (P1-45). */
  familyReview: FamilyReview;
  agents: Array<{
    agentId: string;
    /** Null when no category was evaluated for this agent. */
    score: number | null;
    satisfied: number;
    partial: number;
    missing: number;
    unknown: number;
    notEvaluated: number;
    configTrusted: boolean;
    /** The agent's report claim: no more than its weakest category. */
    claim: ClaimEnvelope & ClaimFields;
  }>;
} {
  const generatedTs = Date.now();
  const windowEndTs = params.windowEndTs ?? generatedTs;
  const agents = [...new Set([...listAgents(params.workspace).map((row) => row.id), "default"])];
  return {
    framework: params.framework,
    ...(params.station ? { station: params.station } : {}),
    generatedTs, windowEndTs, windowStartTs: windowEndTs - parseWindowToMs(params.window),
    familyReview: familyReview(params.framework),
    agents: agents.map((agentId) => {
      const report = generateComplianceReport({
        workspace: params.workspace,
        framework: params.framework,
        window: params.window, windowEndTs,
        station: params.station,
        agentId
      });
      const claim = envelopeForComplianceReport(report, report.ts);
      return {
        agentId,
        score: report.coverage.score,
        satisfied: report.coverage.satisfied,
        partial: report.coverage.partial,
        missing: report.coverage.missing,
        unknown: report.coverage.unknown,
        notEvaluated: report.coverage.notEvaluated,
        configTrusted: report.configTrusted,
        claim: { ...claim, ...claimFields(claim) }
      };
    })
  };
}

export function complianceDiffCli(a: string, b: string): ReturnType<typeof diffComplianceReports> {
  const reportA = JSON.parse(a) as Parameters<typeof diffComplianceReports>[0];
  const reportB = JSON.parse(b) as Parameters<typeof diffComplianceReports>[1];
  return diffComplianceReports(reportA, reportB);
}
