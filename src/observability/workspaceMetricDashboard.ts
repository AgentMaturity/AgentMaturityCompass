import { registerProjectTraceIndex } from "./projectTraceIndex.js";
import { realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { Command } from "commander";
import { z } from "zod";
import { localObservabilityPrincipal } from "../auth/observabilityPrincipal.js";
import { readFileBounded } from "../utils/boundedRead.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";
import { hasProjectTraceGrant, traceMemberRoles } from "../watch/projectTraceGrants.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { loadProjectMetric, metricScope, sampleProjectMetric, type MetricCell } from "./projectTraceMetrics.js";

const path = z.string().max(4096).refine(isAbsolute);
const source = metricScope
  .extend({
    workspace: path,
    workspaceId: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    sessionFile: path,
    revision: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();
const definition = z.strictObject({
  schema: z.literal("amc.workspace-metric-dashboard/v1"),
  sources: z.array(source).min(1).max(8),
  maxReceiptsPerSource: z.number().int().min(1).max(4096).default(256),
});
type Source = z.infer<typeof source>;

function authorize(s: Source) {
  if (realpathSync(s.workspace) !== s.workspace || workspaceIdFromDirectory(s.workspace) !== s.workspaceId)
    throw new Error("Dashboard workspace identity or directory changed.");
  const actor = localObservabilityPrincipal(s.workspace, s.sessionFile);
  if (
    !actor.roles.includes("OWNER") &&
    !(
      traceMemberRoles(actor.roles) &&
      hasProjectTraceGrant(s.workspace, {
        subjectUserId: actor.userId,
        agentId: s.agentId,
        projectId: s.projectId,
      })
    )
  )
    throw new Error("Dashboard requires a current grant in every selected source.");
  return actor.userId;
}

function combine(cells: MetricCell[], operation: string): MetricCell {
  const spanCount = cells.reduce((n, c) => n + c.spanCount, 0);
  const measured = cells.reduce((n, c) => n + c.measured, 0);
  const unknown = cells.reduce((n, c) => n + c.unknown, 0);
  const status = cells.some((c) => c.status === "incomplete")
    ? "incomplete"
    : !spanCount
    ? "empty"
    : cells.some((c) => c.status === "insufficient")
    ? "insufficient"
    : "measured";
  const sum = cells.reduce((n, c) => n + (c.value ?? 0) * (operation === "count" ? 1 : c.measured), 0);
  const value = status === "measured" ? (operation === "count" ? sum : sum / measured) : null;
  return { group: "all", status, spanCount, measured, unknown, value };
}

/** Each entry is one separately authenticated read-only workspace snapshot. Only aggregates leave the reader. */
export function workspaceMetricDashboard(raw: unknown, endMs: number) {
  const plan = definition.parse(raw);
  if (!Number.isSafeInteger(endMs) || endMs <= 0 || endMs > Date.now())
    throw new Error("Choose a completed dashboard window.");
  const ids = plan.sources.map((s) => s.workspaceId);
  if (new Set(ids).size !== ids.length) throw new Error("Each dashboard workspace ID must be unique.");
  const actors = plan.sources.map(authorize);
  const entries = plan.sources.map((s) => {
    const def = loadProjectMetric(s.workspace, { agentId: s.agentId, projectId: s.projectId }, s.revision);
    const { operation, kind, groupBy, minimum, traffic, windowMs } = def;
    const policy = { operation, kind, groupBy, minimum, traffic, windowMs };
    return { s, def, policy };
  });
  const policy = entries[0]!.policy;
  if (entries.some((e) => canonicalize(e.policy) !== canonicalize(policy)))
    throw new Error("Dashboard sources must use the same metric policy.");
  const rows = entries.map(({ s, def }) => {
    const sample = sampleProjectMetric(s.workspace, def, endMs, {
      maxReceipts: plan.maxReceiptsPerSource,
      maxLedgerRows: 16384,
    });
    return {
      workspaceId: s.workspaceId,
      agentId: s.agentId,
      projectId: s.projectId,
      revision: s.revision,
      evidenceSha256: sample.evidenceSha256,
      candidates: sample.candidates,
      excluded: sample.excluded,
      unavailable: sample.unavailable,
      conflicts: sample.conflicts,
      overall: sample.overall,
      groups: sample.groups,
    };
  });
  const overall = combine(
    rows.map((r) => r.overall),
    policy.operation
  );
  const result = {
    schema: "amc.workspace-metric-report/v1",
    clock: "receipt",
    startMs: endMs - policy.windowMs,
    endMs,
    policy,
    overall,
    sources: rows,
  };
  const reportSha256 = sha256Hex(canonicalize(result));
  if (plan.sources.some((s, i) => authorize(s) !== actors[i])) throw new Error("Dashboard identity changed.");
  return { ...result, reportSha256 };
}

function html(report: ReturnType<typeof workspaceMetricDashboard>) {
  const escape = (text: string) =>
    text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
  const row = (label: string, c: MetricCell) =>
    '<tr><th scope="row">' +
    escape(label) +
    "</th>" +
    [c.group, c.status, c.value ?? "unavailable", c.measured, c.unknown]
      .map((v) => "<td>" + escape(String(v)) + "</td>")
      .join("") +
    "</tr>";
  const items = report.sources.flatMap((s) =>
    [s.overall, ...s.groups].map((c) => row([s.workspaceId, s.projectId, s.agentId].join(" / "), c))
  );
  return (
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;"><title>Workspace metrics</title>' +
    "<main><h1>Workspace metrics</h1><p>" +
    escape(report.policy.operation) +
    " · " +
    new Date(report.startMs).toISOString() +
    " to " +
    new Date(report.endMs).toISOString() +
    " (end excluded)</p><table><caption>Verified metric samples</caption><thead><tr>" +
    ["Workspace / project / agent", "Group", "State", "Value", "Measured", "Unknown"]
      .map((h) => '<th scope="col">' + h + "</th>")
      .join("") +
    "</tr></thead><tbody>" +
    row("All sources", report.overall) +
    items.join("") +
    "</tbody></table><p>Report SHA-256 <code>" +
    report.reportSha256 +
    "</code></p></main></html>"
  );
}

export function registerWorkspaceMetricDashboard(metric: Command) {
  registerProjectTraceIndex(metric);
  metric
    .command("dashboard <manifest>")
    .requiredOption("--end <ms>")
    .option("--html", "render the accessible aggregate table")
    .description("Read pinned metrics across separately authorized workspaces")
    .action((file: string, options: { end: string; html?: boolean }) => {
      const report = workspaceMetricDashboard(
        JSON.parse(readFileBounded(file, 32768).toString("utf8")),
        Number(options.end)
      );
      console.log(options.html ? html(report) : JSON.stringify(report, null, 2));
    });
}
