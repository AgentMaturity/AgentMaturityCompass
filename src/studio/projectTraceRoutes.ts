import { traceCaseDraftCommand } from "./traceCaseHandoff.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { openLedger } from "../ledger/ledger.js";
import { assertNativeBrowserAdmission, NativeAdmissionError } from "./nativeAdmission.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import { changeProjectTraceGrant, hasProjectTraceGrant, TraceAccessDenied, TraceGrantInputError, traceMemberRoles } from "../watch/projectTraceGrants.js";
import { authenticate } from "./toolhubIntentAuthority.js";
import { projectionFilters, listProjectedSpans, resolveProjectedSpan, type ProjectionQuery, type ProjectionPage } from "../watch/traceProjection.js";

const PAGE = "/trace-investigation";
const LIST = "/api/v1/trace-projections/spans";
const DETAIL = "/api/v1/trace-projections/span";
const EXPORT = "/api/v1/trace-projections/export";
const GRANTS = "/api/v1/trace-projections/grants";
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const shell = (content: string) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="console/assets/projectTracePage.css"><title>Project trace investigation · AMC</title></head><body><main><h1>Project trace investigation</h1>' + content + '</main></body></html>';
const allowed = new Set(["agent", "project", "lease", "trace", "kind", "status", "from", "until", "limit", "cursor", "event"]);
function query(url: URL) {
  const value: Record<string, string> = {};
  for (const [key, entry] of url.searchParams) {
    if (!allowed.has(key) || Object.hasOwn(value, key)) throw new Error("Invalid query.");
    value[key] = entry;
  }
  return value;
}
function pageLink(q: Record<string,string>, edit: Record<string, string | null>) {
  const to = new URLSearchParams(q);
  for (const [key, v] of Object.entries(edit)) { if (v === null) to.delete(key); else to.set(key, v); }
  return "?" + esc(to.toString());
}
function form(q: Record<string,string>) {
  return '<form method="get"><p><label>Agent <input required name="agent" maxlength="255" value="' + esc(q.agent ?? "") + '"></label> '
    + '<label>Project <input required name="project" maxlength="63" value="' + esc(q.project ?? "") + '"></label> '
    + '<label>Execution status <select name="status">' + ["", "ok", "error", "unset"].map(v => '<option value="' + v + '"' + (q.status === v ? " selected" : "") + '>' + (v || "Any") + '</option>').join("")
    + '</select></label> <label>Trace ID <input name="trace" maxlength="32" value="' + esc(q.trace ?? "") + '"></label> '
    + '<label>Semantic kind <select name="kind">' + ["", "AGENT","CHAIN","LLM","TOOL","RETRIEVER","RERANKER","EMBEDDING","GUARDRAIL","EVALUATOR","PROMPT","DECISION","UNKNOWN"]
      .map(v => '<option value="' + v + '"' + (q.kind === v ? " selected" : "") + '>' + (v || "Any") + '</option>').join("") + '</select></label> '
    + '<button type="submit">Find spans</button></p></form>';
}

function renderPage(q: Record<string,string>, page: ProjectionPage) {
  const rows = page.spans.map(s => {
    const detail = pageLink({agent: s.agentId, project: s.projectId}, {lease: s.leaseId, event: s.eventId});
    const parent = s.displayParentEventId ? '<a href="' + pageLink({agent: s.agentId, project: s.projectId}, {lease: s.leaseId, event: s.displayParentEventId})
      + '">' + esc(s.displayParentSpanId) + '</a>' : esc(s.parentState);
    return '<tr><th scope="row"><a href="' + detail + '">' + esc(s.spanId) + '</a></th><td>' + esc(s.traceId)
      + '</td><td>' + esc(s.kind) + '</td><td>' + esc(s.status) + '</td><td>' + (s.observedMs === null ? "Unavailable" : esc(new Date(s.observedMs).toISOString()))
      + '</td><td>' + parent + '</td></tr>';
  }).join("");
  const link = (cursor: string | null, text: string) => cursor ? '<a href="' + pageLink(q, {cursor}) + '">' + text + '</a>' : "";
  const download = 'api/v1/trace-projections/export' + pageLink(q, {});
  return shell(form(q) + '<p><a href="' + download + '">Download this page as JSON</a></p>' + '<p>Self-reported observations for ' + esc(q.project) + ' and ' + esc(q.agent) + '.</p>' + (rows ? '<table><caption>Spans in arrival order</caption><thead><tr><th scope="col">Span evidence</th><th scope="col">Trace</th><th scope="col">Kind</th><th scope="col">Execution status</th><th scope="col">Reported start (UTC)</th><th scope="col">Parent</th></tr></thead><tbody>'
    + rows + '</tbody></table>' : '<p role="status">No matching spans on this page.</p>') + '<nav aria-label="Results">' + link(page.previousCursor, "Previous page") + ' ' + link(page.nextCursor, "Next page") + '</nav>');
}
function trackedHuman(req: IncomingMessage, workspace: string, adminToken: string) {
  const current = authenticate(req, workspace, adminToken);
  if (!current || current.isAdmin || current.agentId !== null || current.sessionAuthSource !== "LOCAL_USER"
      || !current.userId || current.userId === "local-demo" || current.roles.has("AGENT")) throw new TraceAccessDenied();
  return { ...current, userId: current.userId };
}

/** Resolve the tracked session and exact scope again immediately before returning protected data. */
export async function handleProjectTraceRoute(req: IncomingMessage, res: ServerResponse, url: URL, workspace: string, adminToken: string,
  admission: { origins(): readonly string[]; readOnly(): boolean }): Promise<boolean> {
  if (![PAGE, LIST, DETAIL, EXPORT, GRANTS].includes(url.pathname)) return false;
  const html = url.pathname === PAGE;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("Content-Type", html ? "text/html; charset=utf-8" : "application/json");
  const send = (n: number, data: unknown): true => { res.statusCode = n; res.end(html ? String(data) : JSON.stringify(data)); return true; };
  const problem = (n: number, message: string) => send(n, html ? shell('<p role="alert">' + esc(message) + '</p><a href="' + PAGE.split("/").at(-1) + '">Start a new investigation</a>') : {error: message});
  try {
    const principal = () => {
      const actor = trackedHuman(req, workspace, adminToken);
      assertNativeBrowserAdmission({req, actor, allowedOrigins: admission.origins()});
      return actor;
    };
    const actor = principal();
    if (url.pathname === GRANTS) {
      const currentOwner = () => {
        const current = principal();
        if (admission.readOnly() || !current.roles.has("OWNER") || current.userId !== actor.userId) throw new TraceAccessDenied();
        return current.userId;
      };
      currentOwner();
      if (req.method !== "POST") { res.setHeader("Allow", "POST"); return problem(405, "Use POST to manage trace grants."); }
      if (url.search) return problem(400, "Send grant fields in the JSON body.");
      if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") return problem(415, "JSON is required.");
      const bytes = await readBoundedBody(req, 4096);
      if (bytes === null) { res.setHeader("Connection", "close"); res.once("finish", () => req.destroy()); return problem(413, "Grant body exceeds 4096 bytes."); }
      let change: unknown;
      try { change = JSON.parse(bytes.toString("utf8")); } catch { return problem(400, "Invalid JSON."); }
      const result = await changeProjectTraceGrant(workspace, change, currentOwner);
      return send(200, result);
    }
    if (req.method !== "GET") { res.setHeader("Allow", "GET"); return problem(405, "This route accepts GET."); }
    const q = query(url);
    const readAllowed = () => {
      const current = principal();
      if (current.userId !== actor.userId) throw new TraceAccessDenied();
      if (current.roles.has("OWNER")) return;
      if (!traceMemberRoles(current.roles) || !q.project || !q.agent ||
          !hasProjectTraceGrant(workspace, {subjectUserId: current.userId, projectId: q.project, agentId: q.agent})) throw new TraceAccessDenied();
    };
    readAllowed();
    if (html && !q.event && (!q.agent || !q.project)) return send(200, shell(form(q)));
    const common = { agentId: q.agent, projectId: q.project };
    let data: unknown;
    // The public pilot caps the entire SQLite chain that the verifier may authenticate in one synchronous read.
    const ledger = openLedger(workspace, {readonly: true});
    try {
      if (ledger.db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET 5000").get()) return problem(503, "Workspace exceeds the bounded Studio pilot. Use the local trace command.");
    } finally { ledger.close(); }
    if (url.pathname === DETAIL || (html && q.event)) {
      if (!q.agent || !q.project || !q.lease || !q.event || Object.keys(q).some(k => !["agent","project","lease","event"].includes(k))) return problem(400, "Provide agent, project, lease and event.");
      const span = resolveProjectedSpan(workspace, {agentId: q.agent, projectId: q.project, leaseId: q.lease, eventId: q.event});
      if (!span) return problem(404, "Trace evidence unavailable.");
      const offerDraft = html && !admission.readOnly() && (actor.roles.has("OWNER") || actor.roles.has("OPERATOR"));
      const handoff = offerDraft ? '<details><summary>Draft a regression case</summary>'
        + '<p>In this AMC workspace, set <code>DATASET</code> and its current <code>REVISION</code>, '
        + '<code>PROMPT_FILE</code> to a private file containing your redacted test question, '
        + '<code>FIRST_REVIEWER</code> and <code>SECOND_REVIEWER</code> to distinct user IDs, and <code>OPERATOR_SESSION</code> to your session file.</p>'
        + '<label for="draft-command">Draft command for this span</label><textarea id="draft-command" rows="10" cols="80" readonly spellcheck="false">'
        + esc(traceCaseDraftCommand(span)) + '</textarea><p>Run the command locally to create a draft for independent review.</p>'
        + '<a href="#source-evidence">Return to selected evidence</a></details>' : "";
      data = html ? shell('<p><a href="' + pageLink({agent:q.agent, project:q.project}, {trace:span.traceId, lease:span.leaseId}) + '">Open this trace</a></p>' + handoff + '<h2 id="source-evidence" tabindex="-1">Source evidence</h2><dl>'
        + Object.entries(span).map(([key,v]) => '<dt>' + esc(key) + '</dt><dd><code>' + esc(v ?? "Unavailable") + '</code></dd>').join("") + '</dl>') : span;
    } else {
      if (q.event) return problem(400, "Use the span detail route for an event.");
      const p: ProjectionQuery = projectionFilters.parse({...common, traceId: q.trace || undefined, leaseId: q.lease, status: q.status || undefined,
        kind: q.kind || undefined, fromMs:q.from === undefined ? undefined : Number(q.from), untilMs:q.until === undefined ? undefined : Number(q.until),
        limit:q.limit === undefined ? 25 : Number(q.limit), cursor:q.cursor});
      const page = listProjectedSpans(workspace, p);
      data = html ? renderPage(q, page) : page;
    }
    readAllowed();
    if (url.pathname === EXPORT) res.setHeader("Content-Disposition", 'attachment; filename="trace-page.json"');
    return send(200, data);
  } catch (error) {
    if (error instanceof TraceAccessDenied || error instanceof NativeAdmissionError) return problem(403, "A current authorized local workspace session is required.");
    if (error instanceof TraceGrantInputError) return problem(400, error.message);
    if (error instanceof z.ZodError && url.pathname === GRANTS) return problem(400, "Invalid grant fields.");
    if (error instanceof z.ZodError || (error instanceof Error && ["Invalid query.", "Invalid projection time range.", "Invalid or expired projection cursor."].includes(error.message))) {
      return problem(400, "Invalid filters or expired page cursor. Start a new query.");
    }
    return problem(503, "Verified trace evidence is currently unavailable.");
  }
}
