import { escapeReportHtml } from "../cli/reportRenderers.js";
import { traceTable, worldTime } from "./traceShell.js";
import type {
  MetricDefinition,
  ProjectMetricSample,
} from "../observability/projectTraceMetrics.js";
type Scope = { agentId: string; projectId: string };
const esc = (value: unknown) => escapeReportHtml(String(value));
function address(
  path: string,
  scope: Scope,
  rest: Record<string, string> = {}
) {
  return (
    path +
    "?" +
    esc(
      new URLSearchParams({
        agent: scope.agentId,
        project: scope.projectId,
        ...rest,
      }).toString()
    )
  );
}
export function metricIndex(
  scope: Scope,
  definitions: { id: string; name: string }[],
  end: number
) {
  const items = definitions
    .slice(0, 50)
    .map(
      (d) =>
        '<li><a href="' +
        address("trace-metrics", scope, { revision: d.id, end: String(end) }) +
        '">' +
        esc(d.name) +
        "</a> <code>" +
        esc(d.id) +
        "</code></li>"
    )
    .join("");
  const next =
    definitions.length > 50
      ? '<a href="' +
        address("trace-metrics", scope, {
          after: definitions[49]!.id,
          end: String(end),
        }) +
        '">Next metric revisions</a>'
      : "";
  return (
    "<h2>Project metrics</h2><p>" +
    esc(scope.projectId) +
    " · " +
    esc(scope.agentId) +
    "</p>" +
    (items
      ? "<ul>" + items + "</ul>" + next
      : '<p role="status">No saved metric revisions on this page.</p>') +
    '<p><a href="' +
    address("trace-investigation", scope) +
    '">Return to project spans</a></p>'
  );
}
export function metricDashboard(
  scope: Scope,
  revision: string,
  definition: MetricDefinition,
  sample: ProjectMetricSample
) {
  const cells = [sample.overall, ...sample.groups];
  const bound =
    definition.operation === "error_rate"
      ? 1
      : Math.max(1, ...cells.map((c) => c.value ?? 0));
  const rows = cells
    .map(
      (c) =>
        '<tr><th scope="row">' +
        esc(c.group) +
        "</th><td>" +
        esc(c.status) +
        "</td><td>" +
        (c.value === null
          ? "Unavailable"
          : '<meter aria-label="' +
            esc(c.group) +
            '" min="0" max="' +
            bound +
            '" value="' +
            c.value +
            '"></meter> ' +
            c.value) +
        "</td><td>" +
        c.spanCount +
        "</td><td>" +
        c.measured +
        "</td><td>" +
        c.unknown +
        "</td></tr>"
    )
    .join("");
  const params = { revision, end: String(sample.endMs) };
  const issues = sample.issues
    .flatMap((issue) =>
      issue.examples.map(
        (e) =>
          '<li><a href="' +
          address("trace-investigation", scope, {
            lease: e.leaseId,
            event: e.eventId,
          }) +
          '">' +
          esc(issue.kind) + (issue.errorCause ? " · " + esc(issue.errorCause.category) : "") +
          " · " +
          esc(e.spanId) +
          "</a></li>"
      )
    )
    .join("");
  return (
    "<h2>" +
    esc(definition.name) +
    "</h2><p>" +
    esc(scope.projectId) +
    " · " +
    esc(scope.agentId) +
    " · " +
    esc(sample.unit) +
    "</p><p>From " +
    worldTime(sample.startMs) +
    " to " +
    worldTime(sample.endMs) +
    '.</p><p class="pro">Receipt interval [' +
    sample.startMs +
    ", " +
    sample.endMs +
    "). Traffic " +
    esc(definition.traffic) +
    ".</p>" +
    traceTable("Metric measurements", "<table><caption>Metric measurements</caption><thead><tr><th>Group</th><th>State</th><th>Value</th><th>Spans</th><th>Measured</th><th>Unknown</th></tr></thead><tbody>" +
    rows +
    "</tbody></table>") +
    "<p>Unavailable receipts " +
    sample.unavailable +
    " · conflicting receipts " +
    sample.conflicts +
    " · excluded " +
    sample.excluded +
    ".</p>" +
    (issues ? "<h3>Affected examples</h3><ul>" + issues + "</ul>" : "") +
    "<p>Evidence digest <code>" +
    esc(sample.evidenceSha256) +
    "</code></p>" +
    '<nav class="row"><a href="' +
    address("api/v1/trace-projections/metric", scope, params) +
    '">Read this measurement as JSON</a> · <a href="' +
    address("trace-metrics", scope, { end: String(sample.endMs) }) +
    '">All metric revisions</a></nav>'
  );
}
