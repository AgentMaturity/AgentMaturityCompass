import type { Command } from "commander";
import { mkdirSync, rmdirSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { registerCanaryCommands } from "./cli-canary-commands.js";
import { containedExists, ensureContainedDir, removeContained, writeContained } from "./utils/containedFs.js";
import { canonicalize, isExactIsoTime } from "./utils/json.js";
import { containedPath, safeIdSchema } from "./utils/pathSafety.js";
import { escapeTerminalControls, oneLineText } from "./utils/terminalEscape.js";

interface ReportOptions { agent: string; since: string; until: string; out?: string; json?: boolean }
interface ReportPaths { json: string; html: string }

function reportPaths(workspace: string, out: string): ReportPaths {
  const path = relative(workspace, containedPath(workspace, "the workspace", out)).split(sep).join("/");
  if (!path.endsWith(".json") || path.split("/")[0]?.toLowerCase() === ".amc") {
    throw new Error("--out must name a new .json file in the workspace outside .amc.");
  }
  const paths = { json: path, html: `${path.slice(0, -5)}.html` };
  assertNewReportPaths(workspace, paths);
  return paths;
}

function assertNewReportPaths(workspace: string, paths: ReportPaths): void {
  if (containedExists(workspace, paths.json) || containedExists(workspace, paths.html)) {
    throw new Error("Choose a new report name. The JSON or HTML destination already exists.");
  }
}

function publishReport(workspace: string, paths: ReportPaths, json: string, html: string): void {
  const directory = dirname(paths.json).split(sep).join("/");
  const parent = directory === "." ? workspace : ensureContainedDir(workspace, directory);
  const claim = join(parent, `.${basename(paths.json)}.publishing`);
  // An exclusive directory claims the two sibling names without reading an existing lock file.
  mkdirSync(claim, { mode: 0o700 });
  try {
    assertNewReportPaths(workspace, paths);
    writeContained(workspace, paths.html, html, 0o600);
    try {
      writeContained(workspace, paths.json, json, 0o600);
    } catch (error) {
      try { removeContained(workspace, paths.html); }
      catch (cleanupError) { throw new Error("Could not publish the report. An HTML copy may remain.", { cause: new AggregateError([error, cleanupError]) }); }
      throw error;
    }
  } finally {
    rmdirSync(claim);
  }
}

export async function parseWindow(since: string, until: string): Promise<{ since: number; until: number }> {
  const { parseIsoTimestamp } = await import("./incidents/incidentClockEvents.js");
  function parse(value: string, option: string): number {
    const day = `${value.slice(0, 10)}T00:00:00.000Z`;
    if (!isExactIsoTime(day)) throw new Error(`${option} must be a real UTC date or an ISO timestamp with a zone.`);
    return value.length === 10 ? Date.parse(day) : parseIsoTimestamp(value, option);
  }
  const start = parse(since, "--since"), end = parse(until, "--until");
  if (start >= end) throw new Error("--until must be later than --since.");
  return { since: start, until: end };
}

function fail(error: unknown): void {
  console.error(oneLineText(error instanceof Error ? error.message : String(error), 1024));
  process.exitCode = 1;
}

async function reportCommand(opts: ReportOptions): Promise<void> {
  const workspace = process.cwd();
  const agentId = safeIdSchema.parse(opts.agent);
  const window = await parseWindow(opts.since, opts.until);
  const paths = opts.out === undefined ? null : reportPaths(workspace, opts.out);
  const { createMonitoringReport, renderMonitoringReportHtml } = await import("./lifecycle/monitoringReport.js");
  const artifact = await createMonitoringReport({ workspace, agentId, ...window });
  const json = canonicalize(artifact);
  if (paths) publishReport(workspace, paths, json, renderMonitoringReportHtml(artifact));
  if (opts.json) {
    console.log(escapeTerminalControls(json));
    return;
  }
  const { sessions, versions, denials, approvals, incidents, killSwitches, suites, driftChecks, budgetRefusals, gaps } = artifact.report;
  const lines = [`Post-market monitoring report for ${agentId}`,
    `Period ${new Date(window.since).toISOString()} to ${new Date(window.until).toISOString()} (end excluded)`,
    `Sessions run ${sessions.ran}. Verified sessions ${sessions.verified}. Versions in use ${versions.length}.`,
    `Denials ${denials.reduce((sum, row) => sum + row.count, 0)}. Budget refusals ${budgetRefusals.length}.`,
    `Approvals requested ${approvals.requested}, granted ${approvals.granted}, refused ${approvals.refused}, expired ${approvals.expired}.`,
    `Incidents ${incidents.length}. Kill switch activations ${killSwitches.length}. Suite runs ${suites.length}. Drift checks ${driftChecks.length}.`,
    `Canary changes ${artifact.report.canary?.changes.length ?? 0}. Traffic drift reports ${artifact.report.canary?.driftReports.length ?? 0}.`,
    `Unverified evidence entries ${gaps.unverified.length}. Periods with no verified data ${gaps.noData.length}.`];
  if (paths) lines.push(`Wrote ${paths.json} and ${paths.html}.`);
  else lines.push("Use --json to see the signed report, or --out to save JSON and HTML.");
  console.log(escapeTerminalControls(lines.join("\n")));
}

export function registerMonitoringCommands(audit: Command): void {
  const monitoring = audit.command("monitoring").description("Build and check post-market monitoring reports from recorded evidence");
  registerCanaryCommands(monitoring);
  monitoring.command("report")
    .description("Build a signed record of verified monitoring evidence for one agent and period")
    .requiredOption("--agent <id>", "agent ID to report on")
    .requiredOption("--since <date>", "inclusive start (UTC date or ISO timestamp with zone)")
    .requiredOption("--until <date>", "exclusive end (UTC date or ISO timestamp with zone)")
    .option("--json", "print the signed report as JSON")
    .option("--out <file.json>", "save the signed JSON and a sibling HTML file inside the workspace")
    .action(async (opts: ReportOptions) => { try { await reportCommand(opts); } catch (error) { fail(error); } });
  monitoring.command("verify <file>")
    .description("Check a monitoring report's signature against the workspace keys")
    .option("--json", "print the verdict as JSON")
    .action(async (file: string, opts: { json?: boolean }) => {
      try {
        const workspace = process.cwd();
        const { readMonitoringReport, verifyMonitoringReport } = await import("./lifecycle/monitoringReport.js");
        const ok = await verifyMonitoringReport(workspace, readMonitoringReport(workspace, file));
        console.log(opts.json ? JSON.stringify({ ok }) : ok ? "The report signature verifies." : "The report signature does not verify.");
        if (!ok) process.exitCode = 1;
      } catch (error) { fail(error); }
    });
}
