import { join } from "node:path";
import type { DiagnosticReport } from "../types.js";
import { generateReport } from "../diagnostic/runner.js";
import { withoutPublicAnchorLine } from "../transparency/anchors/anchorStatus.js";
import { pathExists, readUtf8 } from "../utils/fs.js";

/**
 * The report Markdown that goes under a bundle's signature as run.md: the stored report when it exists, else a fresh
 * render, without the write-time public log anchor line, which is workspace state and not part of the run.
 */
export function reportMarkdownForSignedCopy(reportsDir: string, runId: string, report: DiagnosticReport): string {
  const reportMdPath = join(reportsDir, `${runId}.md`);
  return withoutPublicAnchorLine(pathExists(reportMdPath) ? readUtf8(reportMdPath) : (generateReport(report, "md") as string));
}
