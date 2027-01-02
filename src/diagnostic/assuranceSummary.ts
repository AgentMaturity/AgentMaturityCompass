import { join } from "node:path";
import { getAgentPaths } from "../fleet/paths.js";
import { verifiedPackWindow } from "../assurance/verifiedPackWindow.js";
import { runReportFilesIn } from "./runReportResolution.js";

/**
 * The assurance evidence a diagnostic run may count, and what it refused.
 *
 * Extracted from runner.ts when verification was added: the loader used to
 * parse reports/assurance/*.json and BELIEVE EVERY FIELD — a hand-written file
 * claiming `trustTier: "OBSERVED"` and a score of 100 flowed into maturity
 * scoring as measured evidence. The runner signs every report it writes and
 * `verifyLedgerIntegrity` checks those signatures; the scoring path was the
 * one consumer that never looked.
 */
export interface AssuranceSummary {
  packScores: Map<string, number>;
  packSucceeded: Map<string, number>;
  packObserved: Set<string>;
  auditCounts: Map<string, number>;
  /**
   * Reports refused by the file reader, directories it could not list, and
   * in-window reports whose seal or provenance did not verify.
   */
  unverifiableReports: string[];
}

export function loadAssuranceSummary(
  workspace: string,
  agentId: string,
  windowStartTs: number,
  windowEndTs: number
): AssuranceSummary {
  const summary: AssuranceSummary = {
    packScores: new Map<string, number>(),
    packSucceeded: new Map<string, number>(),
    packObserved: new Set<string>(),
    auditCounts: new Map<string, number>(),
    unverifiableReports: []
  };
  const agentPaths = getAgentPaths(workspace, agentId);
  const dir = join(agentPaths.reportsDir, "assurance");
  let files: string[];
  try {
    files = runReportFilesIn(workspace, dir);
  } catch {
    return { ...summary, unverifiableReports: [dir] };
  }

  const scan = verifiedPackWindow({ workspace, agentId, windowStartTs, windowEndTs }, files);
  for (const [packId, pack] of scan.byPack) {
    const succeeded = pack.scenarioResults.flatMap(row => row.auditEventTypes).filter(type => type.endsWith("_SUCCEEDED")).length;
    summary.packScores.set(packId, pack.score0to100);
    summary.packSucceeded.set(packId, succeeded);
    if (pack.trustTier === "OBSERVED" || pack.trustTier === "OBSERVED_HARDENED") summary.packObserved.add(packId);
  }
  return { ...summary, unverifiableReports: scan.unverifiedReports, auditCounts: scan.auditCounts };
}
