import type { DiagnosticReport } from "../types.js";
import { envelopeForStoredRun } from "../claims/eligibility/adapters/results.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { generateReport } from "../diagnostic/runner.js";

/**
 * run.md of a bundle, written from the run report the bundle carries as run.json and dated like that report. The stored
 * Markdown is not read: it is unsigned, and its line on the public log is workspace state, not part of the run.
 */
export function reportMarkdownForSignedCopy(workspace: string, report: DiagnosticReport): string {
  const sealVerified = sealedRunReportVerifies(workspace, report as unknown as Record<string, unknown>);
  return generateReport(report, "md", envelopeForStoredRun(report, { sealVerified, now: report.ts })) as string;
}
