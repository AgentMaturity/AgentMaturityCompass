import { join, resolve } from "node:path";
import chalk from "chalk";
import { formatClaimLabel, renderClaimLabel } from "../claims/eligibility/index.js";
import { printClaimResult, withClaimFields } from "../cli/claimOutput.js";
import { readRunReportBytes, runReportFilesIn } from "../diagnostic/runReportResolution.js";
import { collectValidationEvidence } from "../compliance/validationEvidenceInputs.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { sealedRunReportVerifies } from "../diagnostic/reportSeal.js";
import { getAgentPaths, resolveAgentId } from "../fleet/paths.js";
import type { DiagnosticReport } from "../types.js";
import { writeFileAtomic } from "../utils/fs.js";
import { buildGrcEvidenceManifest, grcManifestToSarif, type GrcFramework } from "./grcEvidenceExport.js";

const ALLOWED: GrcFramework[] = ["SOC2", "NIST_AI_RMF", "ISO_42001", "EU_AI_ACT"];

/**
 * The agent's newest run by ts, from its runs folder and the legacy .amc/runs, skipping other agents'
 * runs. Unlike resolveRunReport("latest") it does not prefer an older run marked VALID: the unverified
 * status in a run file never decides which run is exported. The seal is checked by the caller.
 */
function newestRun(workspace: string, agentId: string): DiagnosticReport {
  const id = resolveAgentId(workspace, agentId);
  let newest: DiagnosticReport | null = null;
  let remaining = 10_000;
  let remainingBytes = 64 * 1024 * 1024;
  for (const dir of new Set([getAgentPaths(workspace, id).runsDir, join(workspace, ".amc", "runs")])) {
    const files = runReportFilesIn(workspace, dir);
    remaining -= files.length;
    if (remaining < 0) throw new Error("More than 10,000 diagnostic files were found in the workspace.");
    for (const file of files) {
      let bytes: Buffer;
      try {
        bytes = readRunReportBytes(workspace, file);
      } catch {
        continue; // an unreadable file is not a run
      }
      remainingBytes -= bytes.length;
      if (remainingBytes < 0) throw new Error("The diagnostic files exceed the 64 MiB export read limit.");
      let report: DiagnosticReport | null;
      try {
        report = JSON.parse(bytes.toString("utf8")) as DiagnosticReport | null;
      } catch {
        continue; // a corrupt file is not a run
      }
      if (!report || (report.agentId && report.agentId !== id) || !Number.isFinite(report.ts)) continue;
      if (newest === null || report.ts > newest.ts) newest = report;
    }
  }
  if (newest === null) throw new Error("No run reports found. Run `amc` first.");
  return newest;
}

export function runGrcExportCli(params: {
  workspace: string;
  agentId: string;
  framework: string;
  out: string;
  sarif?: string;
  json?: boolean;
}): void {
  const fw = params.framework.toUpperCase() as GrcFramework;
  if (!ALLOWED.includes(fw)) {
    throw new Error(`--framework must be one of: ${ALLOWED.join(", ")}`);
  }
  // The seal decides what the run may claim; selection never reads the run's own status.
  const report = newestRun(params.workspace, params.agentId);
  const sealVerified = sealedRunReportVerifies(params.workspace, report as unknown as Record<string, unknown>);
  const manifest = buildGrcEvidenceManifest(fw, { ...report, agentId: report.agentId || params.agentId },
    { sealVerified, now: Date.now(), evidence: sealVerified && report.agentId === params.agentId
      && Number.isSafeInteger(report.windowStartTs) && Number.isSafeInteger(report.windowEndTs)
      && report.windowStartTs >= 0 && report.windowEndTs >= report.windowStartTs
      ? collectValidationEvidence({ workspace: params.workspace, agentId: params.agentId,
        since: report.windowStartTs, now: report.windowEndTs }) : undefined });
  writeFileAtomic(resolve(params.workspace, params.out), JSON.stringify(manifest, null, 2), 0o644);
  if (params.sarif) {
    writeFileAtomic(resolve(params.workspace, params.sarif), JSON.stringify(grcManifestToSarif(manifest), null, 2), 0o644);
  }
  if (params.json) {
    console.log(escapeTerminalControls(JSON.stringify(withClaimFields(manifest, manifest.run.claim), null, 2)));
    return;
  }
  console.log(`Run ${oneLineText(manifest.runId)} (agent ${oneLineText(manifest.agentId)}) · seal ${sealVerified ? "verified" : "not verified"}`);
  printClaimResult(manifest.run.claim, {});
  console.log(chalk.gray("Framework:"), manifest.framework, chalk.gray("(experimental mapping, not expert-reviewed)"));
  for (const c of manifest.controls) {
    console.log(`  ${c.controlId} not evaluated — ${c.title}`);
    console.log(chalk.gray(`    ${formatClaimLabel(renderClaimLabel(c.claim), "cli")}`));
    console.log(`    Bound evidence: ${c.controlEvidence.state} (${c.controlEvidence.references.length} references)`);
  }
  console.log(chalk.gray("The original diagnostic claim stays not evaluated for each control. Bound evidence is shown separately."));
  console.log(chalk.gray("Manifest:"), escapeTerminalControls(params.out));
  if (params.sarif) console.log(chalk.gray("SARIF:"), escapeTerminalControls(params.sarif));
}
