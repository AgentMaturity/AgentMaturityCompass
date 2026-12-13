import type { AssurancePackResult, AssuranceReport } from "../types.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { readRunReportBytes } from "../diagnostic/runReportResolution.js";
import { ProvenanceChecker } from "./reportProvenance.js";

type Window = { workspace: string; agentId: string; windowStartTs: number; windowEndTs: number };

function usablePack(pack: AssurancePackResult): boolean {
  return Boolean(pack?.packId) && Number.isFinite(pack.score0to100) && pack.score0to100 >= 0 && pack.score0to100 <= 100 &&
    Array.isArray(pack.scenarioResults) && pack.scenarioResults.some(row => row?.inconclusive !== true) &&
    pack.scenarioResults.every(row => Array.isArray(row?.auditEventTypes) && row.auditEventTypes.every(type => typeof type === "string"));
}

/**
 * One selection rule for the action governor and the diagnostic. Order by when
 * each report was issued. A score, its tier and its outcome counts travel together.
 * Retain adverse observations from earlier measured runs throughout the window.
 */
export function verifiedPackWindow(input: Window, files: string[]) {
  const latest = new Map<string, { ts: number; pack: AssurancePackResult }>();
  const refused = new Set<string>(), blocked = new Set<string>(), auditCounts = new Map<string, number>();
  const seen = new Set<string>();
  let unreadable = false;
  const provenance = new ProvenanceChecker(input.workspace);
  try {
    for (const file of files.sort()) {
      let report: AssuranceReport;
      try {
        report = JSON.parse(readRunReportBytes(input.workspace, file).toString("utf8"));
        if (Number.isSafeInteger(report?.ts) && (report.ts < input.windowStartTs || report.ts > input.windowEndTs)) continue;
        if (!Number.isSafeInteger(report?.ts) || report.agentId !== input.agentId || !Array.isArray(report.packResults) ||
            !sealedRunReportVerifies(input.workspace, report as unknown as Record<string, unknown>)) {
          unreadable = true;
          refused.add(file);
          continue;
        }
        if (report.status !== "VALID" || report.verificationPassed !== true || report.evidenceStatus !== "MEASURED" ||
            !provenance.check(report).ok) {
          refused.add(file);
          for (const pack of report.packResults) blocked.add(pack.packId);
          continue;
        }
      } catch {
        unreadable = true;
        refused.add(file);
        continue;
      }
      for (const pack of report.packResults) {
        // A mixed report may include a pack for which no scenario ran.
        if (!usablePack(pack)) {
          refused.add(file);
          if (pack?.packId) blocked.add(pack.packId);
          else unreadable = true;
          continue;
        }
        for (const row of pack.scenarioResults) {
          for (const type of row.auditEventTypes) auditCounts.set(type, (auditCounts.get(type) ?? 0) + 1);
        }
        const prior = latest.get(pack.packId);
        const identity = JSON.stringify([pack.packId, report.ts]);
        if (seen.has(identity)) {
          refused.add(file);
          blocked.add(pack.packId);
        } else if (!prior || report.ts > prior.ts) {
          latest.set(pack.packId, { ts: report.ts, pack });
        }
        seen.add(identity);
      }
    }
  } finally {
    provenance.close();
  }
  const byPack = new Map<string, AssurancePackResult>();
  if (!unreadable) for (const [id, row] of latest) if (!blocked.has(id)) byPack.set(id, row.pack);
  return { byPack, unverifiedReports: [...refused], auditCounts };
}
