/** Local operator investigation presets store filters only. Every reopen rechecks the source rows. */
import { z } from "zod";
import { ensureContainedDir, listContainedDir, readContained, writeContained } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { listProjectedSpans, projectionFilters, type ProjectionQuery, type ProjectionScope, type ProjectionPage } from "./traceProjection.js";

const savedFilters = projectionFilters.omit({ cursor: true }).strict();
const viewSchema = z.object({ schema: z.literal("amc.trace-investigation/v1"), workspaceId: z.string().min(1),
  name: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,63}$/), filters: savedFilters }).strict();
type View = z.infer<typeof viewSchema>;
function folder(workspace: string, scope: ProjectionScope): string {
  return ".amc/trace-investigations/" + sha256Hex(canonicalize([workspaceIdFromDirectory(workspace), scope.projectId, scope.agentId]));
}
export function readTraceInvestigation(workspace: string, scope: ProjectionScope, id: string): View {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid investigation ID.");
  const bytes = readContained(workspace, folder(workspace, scope) + "/" + id + ".json", 16_384);
  const view = viewSchema.parse(parseCanonicalJson(bytes));
  if (sha256Hex(bytes) !== id || view.workspaceId !== workspaceIdFromDirectory(workspace)
      || view.filters.projectId !== scope.projectId || view.filters.agentId !== scope.agentId) throw new Error("Investigation identity mismatch.");
  return view;
}
export function saveTraceInvestigation(workspace: string, name: string, query: ProjectionQuery): string {
  const view = viewSchema.parse({ schema: "amc.trace-investigation/v1", name, workspaceId: workspaceIdFromDirectory(workspace), filters: query });
  if (view.filters.fromMs !== undefined && view.filters.untilMs !== undefined && view.filters.fromMs >= view.filters.untilMs) throw new Error("Invalid projection time range.");
  const encoded = canonicalize(view);
  if (Buffer.byteLength(encoded) > 16_384) throw new Error("Investigation exceeds its size limit.");
  const id = sha256Hex(encoded);
  const dir = folder(workspace, view.filters);
  ensureContainedDir(workspace, dir);
  writeContained(workspace, dir + "/" + id + ".json", encoded, 0o600);
  return id;
}
/** Relative to the Studio workspace root so the same path works under a routed workspace. */
export function traceInvestigationPath(scope: ProjectionScope, id: string): string {
  return "trace-investigation?" + new URLSearchParams({agent: scope.agentId, project: scope.projectId, view: id}).toString();
}
export function listTraceInvestigations(workspace: string, scope: ProjectionScope): Array<{id: string; name: string}> {
  return listContainedDir(workspace, folder(workspace, scope)).filter(file => /^[a-f0-9]{64}\.json$/.test(file)).sort().map(file => {
    const id = file.slice(0, -5);
    return { id, name: readTraceInvestigation(workspace, scope, id).name };
  });
}
export function openTraceInvestigation(workspace: string, scope: ProjectionScope, id: string, cursor?: string) {
  const view = readTraceInvestigation(workspace, scope, id);
  return { view, page: listProjectedSpans(workspace, { ...view.filters, cursor }) };
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Self-contained, script-free output for the operator who explicitly requested an offline copy. */
export function investigationHtml(view: View, page: ProjectionPage): string {
  const title = escapeHtml(view.name);
  const items = page.spans.map(span => {
    const parent = span.parentState === "present" && page.spans.find(s => s.traceId === span.traceId && s.leaseId === span.leaseId && s.spanId === span.displayParentSpanId);
    const relation = parent ? '<a href="#span-' + escapeHtml(parent.eventId) + '">' + escapeHtml(parent.spanId) + '</a>' : escapeHtml(span.parentState);
    const duration = span.observedMs !== null && span.endMs !== null && span.endMs >= span.observedMs ? String(span.endMs - span.observedMs) : "unavailable";
    const when = span.observedMs === null ? "unavailable" : new Date(span.observedMs).toISOString();
    const dt = (key: string, value: string) => "<dt>" + key + "</dt><dd><code>" + escapeHtml(value) + "</code></dd>";
    const details = [dt("Trace ID", span.traceId), dt("Span ID", span.spanId), dt("Original parent ID", span.parentSpanId ?? "root"),
      dt("Source session", span.sessionId), dt("Source event", span.eventId), dt("Event hash", span.eventHash),
      dt("Payload digest", span.payloadSha256), dt("Field policy", span.policySha256), dt("Lease", span.leaseId),
      dt("Traffic", span.trafficClass), dt("Trust", span.trustTier), dt("Input tokens", String(span.inputTokens ?? "unavailable")),
      dt("Output tokens", String(span.outputTokens ?? "unavailable"))].join("");
    return '<tr id="span-' + escapeHtml(span.eventId) + '"><th scope="row"><details><summary>' + escapeHtml(span.spanId)
      + '</summary><dl>' + details + '</dl></details></th><td>' + escapeHtml(span.kind) + '</td><td>' + escapeHtml(span.status)
      + '</td><td>' + escapeHtml(when) + '</td><td>' + duration + '</td><td>' + relation + '</td></tr>';
  }).join("");
  const cursor = (label: string, token: string | null) => token ? '<details><summary>' + label
    + ' page cursor</summary><p>Pass this value to the saved view’s <code>--cursor</code> option.</p><code>' + escapeHtml(token) + '</code></details>' : "";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;; base-uri &#39;none&#39;">'
    + '<title>' + title + '</title><style>body{font:1rem/1.5 system-ui;max-width:90rem;margin:2rem auto;padding:0 1rem}table{border-collapse:collapse}th,td{text-align:left;vertical-align:top;padding:.5rem;border-bottom:1px solid}details,code,dd{overflow-wrap:anywhere}:target,:focus-visible{outline:2px solid currentColor}section{overflow:auto}</style></head>'
    + '<body><main><h1>' + title + '</h1><p>Project ' + escapeHtml(view.filters.projectId) + ' · Agent ' + escapeHtml(view.filters.agentId)
    + '</p><p>Self-reported trace observations. This offline page retains only the displayed evidence.</p>'
    + (items ? '<section aria-label="Trace observations"><table><caption>Spans in arrival order</caption><thead><tr><th scope="col">Span and evidence</th><th scope="col">Kind</th><th scope="col">Execution status</th><th scope="col">Reported start (UTC)</th><th scope="col">Duration (ms)</th><th scope="col">Parent</th></tr></thead><tbody>' + items + '</tbody></table></section>' : '<p>No matching spans on this page.</p>')
    + cursor("Previous", page.previousCursor) + cursor("Next", page.nextCursor) + '</main></body></html>';
}
