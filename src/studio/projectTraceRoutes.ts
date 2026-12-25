import { traceHead, traceBody, traceEnd, traceTable, traceZone, dateField, exactTime, momentOf } from "./traceShell.js";
import type { HostedTraceIdentity } from "../identity/hostedTraceRead.js";
import { isHostedTraceRead, TRACE_RESEARCH } from "./projectTraceReadPaths.js";
import { projectResearchToolInput, runProjectTraceResearch } from "../observability/projectTraceResearch.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { retrievalRankTable } from "../watch/retrievalRanks.js";
import { readTraceInvestigation, investigationCells, investigationHeaders } from "../watch/traceInvestigation.js";
import { metricDashboard, metricIndex } from "./projectMetricPage.js";
import { metricScope, listProjectMetricRevisions, loadProjectMetric, sampleProjectMetric } from "../observability/projectTraceMetrics.js";
import { traceCaseDraftCommand } from "./traceCaseHandoff.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { openLedger } from "../ledger/ledger.js";
import { assertNativeBrowserAdmission, NativeAdmissionError } from "./nativeAdmission.js";
import { readBoundedBody } from "../gateway/requestBody.js";
import { changeProjectTraceGrant, hasProjectTraceGrant, TraceAccessDenied, TraceGrantInputError, traceMemberRoles } from "../watch/projectTraceGrants.js";
import { authenticate } from "./toolhubIntentAuthority.js";
import { projectionFilters, listProjectedSpans, resolveProjectedSpan, type ProjectionQuery, type ProjectionPage } from "../watch/traceProjection.js";

import { STAGE_EDITOR, StageVaultLocked, serveStageEditor } from "./promptStageEditor.js";
import { TRACE_PLAYGROUND, playgroundFields, serveTracePromptPlayground } from "./tracePromptPlayground.js";

const PAGE = "/trace-investigation";
const METRICS = "/trace-metrics";
const MEASUREMENT = "/api/v1/trace-projections/metric";
const LIST = "/api/v1/trace-projections/spans";
const DETAIL = "/api/v1/trace-projections/span";
const EXPORT = "/api/v1/trace-projections/export";
const GRANTS = "/api/v1/trace-projections/grants";
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const shell = (content: string, draftScript = false) => '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + traceHead + '<title>Project trace investigation · AMC</title>' + (draftScript ? '<script defer src="console/assets/traceDraftForm.js"></script>' : '') + traceBody + '<header class="lede"><h1>Project trace investigation</h1></header>' + content + traceEnd;
const researchingWorkspaces = new Set<string>();
const allowed = new Set(["agent", "project", "lease", "trace", "conversation", "kind", "status", "from", "until", "limit", "cursor", "event"]);
const pageFields = new Set([...allowed, "view", "sourceLease", "originEvent"]);
function query(url: URL, accepted = allowed) {
  const value: Record<string, string> = {};
  for (const [key, entry] of url.searchParams) {
    if (!accepted.has(key) || Object.hasOwn(value, key)) throw new Error("Invalid query.");
    value[key] = entry;
  }
  return value;
}
function pageLink(q: Record<string,string>, edit: Record<string, string | null>) {
  const to = new URLSearchParams(q);
  for (const [key, v] of Object.entries(edit)) { if (v === null) to.delete(key); else to.set(key, v); }
  return "?" + esc(to.toString());
}
/** What the kinds and the ends of a step are called here. The word of the record stands beside it where it says more. */
const KINDS = { "": "Any", AGENT: "Agent", CHAIN: "Several steps together (CHAIN)", LLM: "Question to an AI (LLM)", TOOL: "Tool", RETRIEVER: "Search in documents (RETRIEVER)",
  RERANKER: "Results put in order (RERANKER)", EMBEDDING: "Words turned into numbers (EMBEDDING)", GUARDRAIL: "Safety check (GUARDRAIL)", EVALUATOR: "Check of an answer (EVALUATOR)",
  PROMPT: "Instructions (PROMPT)", DECISION: "Decision", UNKNOWN: "Not known" };
const ENDS = { "": "Any", ok: "It worked", error: "It failed", unset: "Not reported" };
const picks = (names: Record<string, string>, now = "") => Object.entries(names)
  .map(([v, name]) => '<option value="' + v + '"' + (now === v ? " selected" : "") + '>' + name + '</option>').join("");
function form(q: Record<string,string>) {
  const more = q.trace || q.lease || (q.limit && q.limit !== "25");
  return '<p class="sub">Programs that work with AMC can report their steps. Choose an agent and the name of its project to read them.</p>'
    + '<form method="get" class="card glass"><p class="row"><label>Agent <input required name="agent" maxlength="255" value="' + esc(q.agent ?? "") + '"></label>'
    + '<label>Project <input required name="project" maxlength="63" value="' + esc(q.project ?? "") + '"></label>'
    + '<label>How it ended <select name="status">' + picks(ENDS, q.status) + '</select></label>'
    + '<label>Kind of step <select name="kind">' + picks(KINDS, q.kind) + '</select></label></p>'
    + (q.conversation ? '<p><input type="hidden" name="conversation" value="' + esc(q.conversation)
      + '"><strong>One reported conversation</strong> · <a href="' + pageLink(q, {conversation:null, cursor:null}) + '">Remove filter</a></p>' : '')
    + '<p class="row">' + dateField("From", "from", q.from) + dateField("Until", "until", q.until) + '</p><p class="muted">' + traceZone() + '</p>'
    + '<details class="group"' + (more ? " open" : "") + '><summary>More filters</summary><p class="row"><label>Trace ID <input name="trace" maxlength="32" value="' + esc(q.trace ?? "") + '"></label>'
    + '<label>Lease ID <input name="lease" value="' + esc(q.lease ?? "") + '"></label>'
    + '<label>Steps on one page <input type="number" min="1" max="100" name="limit" value="' + esc(q.limit ?? 25) + '"></label></p></details>'
    + '<button class="btn go" type="submit">Find steps</button></form>';
}

function researchForm(agent: string, project: string) {
  const end = Math.ceil(Date.now() / 60_000) * 60_000;
  return '<details class="group"><summary>Run trace research</summary><form method="get" action="api/v1/trace-projections/research">'
    + '<input type="hidden" name="agent" value="' + esc(agent) + '"><input type="hidden" name="project" value="' + esc(project) + '">'
    + '<p class="row"><label>What to look for <select name="job"><option value="coverage">Kinds of steps that are missing</option><option value="triage">Mistakes that come back</option></select></label>'
    + '<label>Kinds that should be there <input name="expectedKinds" value="TOOL,LLM"></label>'
    + '<label>Traffic <select name="traffic"><option value="unclassified">Unclassified</option><option value="synthetic_example">Synthetic examples</option></select></label></p>'
    + '<p class="row">' + dateField("From", "from", String(end - 86_400_000), true) + dateField("Until", "until", String(end), true)
    + '<label>Records to read at most <input required type="number" name="maxReceipts" min="0" max="256" value="64"></label></p>'
    + '<p class="muted">Seven days at most. ' + traceZone() + '</p><button class="btn">Open JSON report</button></form></details>';
}

/** eventHash becomes "Event hash", receivedMs becomes "Received". The value of a moment is written out in world time. */
function fieldName(key: string): string {
  const words = key.replace(/Sha256$/, "Fingerprint").replace(/Ms$/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function selectionContext(q: Record<string, string>): Record<string, string> {
  const context = {...q};
  delete context.event;
  delete context.sourceLease;
  delete context.originEvent;
  return context;
}
function renderPage(q: Record<string, string>, filters: Record<string, string>, page: ProjectionPage, name?: string, columns: NonNullable<ReturnType<typeof readTraceInvestigation>["columns"]> = ["trace","kind","status","start","parent"]) {
  const rows = page.spans.map(s => {
    const detail = pageLink(q,{sourceLease:s.leaseId,event:s.eventId});
    const parent = s.displayParentEventId ? '<a href="' + pageLink(q,{sourceLease:s.leaseId,event:s.displayParentEventId,originEvent:s.eventId})
      + '">' + esc(s.displayParentSpanId) + '</a>' : esc(s.parentState);
    return '<tr><th scope="row"><a id="span-' + esc(s.eventId) + '" href="' + detail + '">' + esc(s.spanId) + '</a></th>' + investigationCells(columns, s, parent) + '</tr>';
  }).join("");
  const link = (cursor: string | null, text: string) => cursor ? '<a href="' + pageLink(q, {cursor}) + '">' + text + '</a>' : "";
  const download = 'api/v1/trace-projections/export' + pageLink(filters, {});
  const saved = name === undefined ? "" : '<p>Saved investigation <strong>' + esc(name) + '</strong> · <a href="' + pageLink(q,{cursor:null}) + '">Open saved view from start</a></p>';
  return shell(saved + form(filters) + researchForm(q.agent!, q.project!) + '<p class="row"><a href="trace-metrics' + pageLink({agent:q.agent!,project:q.project!},{}) + '">View project metrics</a><a href="' + download + '">Download this page as JSON</a></p>' + '<p>These steps of ' + esc(q.agent) + ' in the project ' + esc(q.project) + ' are self-reported: the program itself told AMC about them.</p>' + (rows ? traceTable("Steps of this agent", '<table><caption>Spans in arrival order</caption><thead><tr><th scope="col">Span evidence</th>' + investigationHeaders(columns) + '</tr></thead><tbody>'
    + rows + '</tbody></table>') : '<p role="status" class="card empty-state">No step fits this search.</p>') + '<div class="row" role="navigation" aria-label="Results">' + link(page.previousCursor, "Previous page") + ' ' + link(page.nextCursor, "Next page") + '</div>');
}
function trackedHuman(req: IncomingMessage, workspace: string, adminToken: string, hostedIdentity?: HostedTraceIdentity) {
  const current = authenticate(req, workspace, adminToken);
  if (!current || current.isAdmin || current.agentId !== null
      || !current.userId || current.userId === "local-demo" || current.roles.has("AGENT")) throw new TraceAccessDenied();
  if (current.sessionAuthSource === "LOCAL_USER") return { ...current, hostAuthority: null, userId: current.userId };
  const authority = current.sessionAuthSource === "WORKSPACE_ROUTER" && current.username
    ? hostedIdentity?.(req.headers.cookie, current.userId, current.username) : null;
  if (!authority) throw new TraceAccessDenied();
  return { ...current, hostAuthority: authority, userId: current.userId };
}

/** Resolve the tracked session and exact scope again immediately before returning protected data. */
export async function handleProjectTraceRoute(req: IncomingMessage, res: ServerResponse, url: URL, workspace: string, adminToken: string,
  admission: { origins(): readonly string[]; readOnly(): boolean; hostedIdentity?: HostedTraceIdentity }): Promise<boolean> {
  if (![PAGE, LIST, DETAIL, EXPORT, TRACE_RESEARCH, GRANTS, METRICS, MEASUREMENT, TRACE_PLAYGROUND, STAGE_EDITOR].includes(url.pathname)) return false;
  const playground = url.pathname === TRACE_PLAYGROUND;
  const stageEditor = url.pathname === STAGE_EDITOR;
  const metricRoute = url.pathname === METRICS || url.pathname === MEASUREMENT;
  const html = url.pathname === PAGE || url.pathname === METRICS;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'self'; script-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader("Content-Type", html ? "text/html; charset=utf-8" : "application/json");
  const send = (n: number, data: unknown): true => { res.statusCode = n; res.end(html ? String(data) : JSON.stringify(data)); return true; };
  let restartPage = "";
  const problem = (n: number, message: string) => {
    const recovery = n === 400 && restartPage ? '<a href="' + restartPage + '">Restart this investigation</a>'
      : '<a href="trace-investigation">Start a new investigation</a>';
    return send(n, html ? shell('<p role="alert">' + esc(message) + '</p>' + recovery) : {error: message});
  };
  try {
    const principal = () => {
      const actor = trackedHuman(req, workspace, adminToken, isHostedTraceRead(url.pathname, req.method ?? "") ? admission.hostedIdentity : undefined);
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
    if (req.method !== "GET" && !((playground || stageEditor) && req.method === "POST")) { res.setHeader("Allow", playground || stageEditor ? "GET, POST" : "GET"); return problem(405, "Unsupported request method."); }
    const q = query(url, url.pathname === TRACE_RESEARCH ? new Set(["agent","project","job","from","until","traffic","maxReceipts","expectedKinds"]) : stageEditor ? new Set(["agent","project","stage"]) : playground ? playgroundFields : metricRoute ? new Set(["agent","project","revision","end",...(html ? ["after"] : [])]) : url.pathname === PAGE ? pageFields : allowed);
    if (url.pathname === PAGE || url.pathname === TRACE_RESEARCH) for (const key of ["from", "until"]) if (q[key]) q[key] = momentOf(q[key]);
    const readAllowed = () => {
      const current = principal();
      if (current.userId !== actor.userId || current.hostAuthority !== actor.hostAuthority) throw new TraceAccessDenied();
      if (current.hostAuthority) {
        if (!q.project || !q.agent || !hasProjectTraceGrant(workspace, { hostAuthority: current.hostAuthority,
          subjectUserId: current.userId, projectId: q.project, agentId: q.agent })) throw new TraceAccessDenied();
        return;
      }
      if (current.roles.has("OWNER")) return;
      if ((playground || stageEditor) && !current.roles.has("OPERATOR")) throw new TraceAccessDenied();
      if (!traceMemberRoles(current.roles) || !q.project || !q.agent ||
          !hasProjectTraceGrant(workspace, {subjectUserId: current.userId, projectId: q.project, agentId: q.agent})) throw new TraceAccessDenied();
    };
    readAllowed();
    if (stageEditor) {
      if (!q.project || !q.agent) return problem(400, "Select an agent and project.");
      return await serveStageEditor(req, res, workspace, { agent: q.agent, project: q.project, stage: q.stage ?? "canary" },
        actor.nativeCsrfToken ?? "", readAllowed, admission.readOnly);
    }
    if (url.pathname === PAGE && (q.view !== undefined || q.sourceLease !== undefined || q.originEvent !== undefined) && (!q.project || !q.agent)) return problem(400,"A saved investigation or span requires an agent and project.");
    if (url.pathname === PAGE && !q.event && (!q.agent || !q.project)) return send(200, shell(form(q)));
    const common = { agentId: q.agent, projectId: q.project };
    let data: unknown;
    // The public pilot caps the entire SQLite chain that the verifier may authenticate in one synchronous read.
    const ledger = openLedger(workspace, {readonly: true});
    try {
      if (ledger.db.prepare("SELECT 1 FROM evidence_events LIMIT 1 OFFSET 5000").get()) return problem(503, "Workspace exceeds the bounded Studio pilot. Use the local trace command.");
    } finally { ledger.close(); }
    if (playground) {
      if (!q.agent || !q.project || !q.lease || !q.event) return problem(400, "Select a span from its scoped investigation.");
      return await serveTracePromptPlayground(req, res, workspace, actor.nativeCsrfToken ?? "",
        () => resolveProjectedSpan(workspace, { agentId: q.agent!, projectId: q.project!, leaseId: q.lease!, eventId: q.event! }, 5000), readAllowed);
    }
    let saved: ReturnType<typeof readTraceInvestigation> | undefined;
    if (q.view !== undefined) {
      if (!/^[0-9a-f]{64}$/.test(q.view) || Object.keys(q).some(k => !["agent","project","view","cursor","event","sourceLease","originEvent"].includes(k)))
        return problem(400,"Use a saved investigation ID with its project and agent. Filter changes start a new investigation.");
      try { saved = readTraceInvestigation(workspace,metricScope.parse(common),q.view); } catch(error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return problem(404,"Saved investigation unavailable.");
        throw error;
      }
    }
    if (url.pathname === TRACE_RESEARCH) {
      const unsigned = (value: string | undefined) => value && /^\d+$/.test(value) ? Number(value) : NaN;
      const input = projectResearchToolInput.parse({ job: q.job, fromMs: unsigned(q.from), untilMs: unsigned(q.until),
        maxReceipts: unsigned(q.maxReceipts), traffic: q.traffic, expectedKinds: q.expectedKinds ? q.expectedKinds.split(",") : undefined });
      const scope = metricScope.parse(common), abort = new AbortController();
      const cancel = () => abort.abort();
      if (researchingWorkspaces.has(workspace)) return problem(429, "A research read is already running for this workspace.");
      researchingWorkspaces.add(workspace);
      res.once("close", cancel);
      try { data = await runProjectTraceResearch(workspace, { ...scope, ...input }, { signal: abort.signal, boundLedgerVerification: true }); }
      finally { res.removeListener("close", cancel); researchingWorkspaces.delete(workspace); }
    } else if (metricRoute) {
      const scope=metricScope.parse(common);
      const end=q.end === undefined && html ? Date.now() : Number(q.end);
      if (!Number.isSafeInteger(end) || end < 0 || (q.end !== undefined && !/^\d+$/.test(q.end))) return problem(400,"Provide a valid end time in Unix milliseconds.");
      if (q.revision === undefined && html) {
        if (q.after !== undefined && !/^[a-f0-9]{64}$/.test(q.after)) return problem(400,"Invalid revision cursor.");
        data=shell(metricIndex(scope,listProjectMetricRevisions(workspace,scope,"metrics",{after:q.after,limit:51}),end));
      } else {
        if (q.after !== undefined || !q.revision || !/^[a-f0-9]{64}$/.test(q.revision)) return problem(400,"Provide the metric revision.");
        let definition;
        try { definition=loadProjectMetric(workspace,scope,q.revision); } catch(error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return problem(404,"The metric revision is unavailable.");
          throw error;
        }
        if (end < definition.windowMs) return problem(400,"The end must include the complete window.");
        const sample=sampleProjectMetric(workspace,definition,end);
        data=html ? shell(metricDashboard(scope,q.revision,definition,sample)) : sample;
      }
    } else if (url.pathname === DETAIL || (html && q.event)) {
      const sourceLease = q.sourceLease ?? q.lease;
      if (!q.agent || !q.project || !sourceLease || !q.event || (!html && Object.keys(q).some(k => !["agent","project","lease","event"].includes(k))))
        return problem(400, "Provide agent, project, lease and event.");
      if (q.originEvent !== undefined && (!q.sourceLease || !/^otlp_proj_[0-9a-f]{64}_[0-9a-f]{64}_[0-9a-f]{64}$/.test(q.originEvent))) return problem(400, "Invalid selection.");
      const span = resolveProjectedSpan(workspace, {agentId: q.agent, projectId: q.project, leaseId: sourceLease, eventId: q.event}, 5000);
      if (!span) return problem(404, "Trace evidence unavailable.");
      const offerDraft = html && !actor.hostAuthority && !admission.readOnly() && (actor.roles.has("OWNER") || actor.roles.has("OPERATOR"));
      const handoff = offerDraft ? '<details class="group"><summary>Draft a regression case</summary>'
        + '<form id="trace-draft" method="post" action="trace-reviews/drafts" data-csrf="' + esc(actor.nativeCsrfToken)
        + '" data-agent="' + esc(span.agentId) + '" data-project="' + esc(span.projectId) + '" data-lease="' + esc(span.leaseId) + '" data-event="' + esc(span.eventId) + '">'
        + '<p class="row"><label>Dataset name <input required name="datasetName" maxlength="256"></label><label>Dataset revision <input required name="head" pattern="[a-f0-9]{64}" maxlength="64"></label></p>'
        + '<label>Redacted test question <textarea required name="prompt" rows="3" maxlength="8192"></textarea></label>'
        + '<fieldset><legend>Review rubric</legend><label>Answer type <select name="rubricType"><option value="reference">Reference text</option><option value="numeric">Numeric score</option><option value="categorical">Category</option></select></label>'
        + '<fieldset data-types="numeric categorical" hidden disabled><legend>Reviewer instructions</legend><label>Rubric instruction <textarea name="instruction" required maxlength="2048" rows="2"></textarea></label></fieldset>'
        + '<fieldset data-types="numeric" hidden disabled><legend>Score range</legend><p class="row"><label>Minimum score <input type="number" step="any" name="minimum" required></label>'
        + '<label>Maximum score <input type="number" step="any" name="maximum" required></label><label>Score direction <select name="direction"><option value="higher-is-better">Higher is better</option><option value="lower-is-better">Lower is better</option><option value="target-value">Target value</option></select></label></p></fieldset>'
        + '<fieldset data-types="categorical" hidden disabled><legend>Allowed categories</legend><div id="category-list"></div><button class="btn" type="button" id="add-category">Add category</button> <button class="btn" type="button" id="remove-category" disabled>Remove last category</button></fieldset></fieldset>'
        + '<p class="row"><label>First reviewer ID <input required name="first" maxlength="256"></label> <label>Second reviewer ID <input required name="second" maxlength="256"></label></p>'
        + '<button class="btn go" type="submit">Create draft and assign reviewers</button></form><p role="status" id="draft-status" tabindex="-1"></p>'
        + '<p>In this AMC workspace, set <code>DATASET</code> and its current <code>REVISION</code>, '
        + '<code>PROMPT_FILE</code> to a private file containing your redacted test question, '
        + '<code>FIRST_REVIEWER</code> and <code>SECOND_REVIEWER</code> to distinct user IDs, and <code>OPERATOR_SESSION</code> to your session file.</p>'
        + '<label for="draft-command">Draft command for this span</label><textarea id="draft-command" rows="10" cols="80" readonly spellcheck="false">'
        + esc(traceCaseDraftCommand(span)) + '</textarea><p>Run the command locally to create a draft for independent review.</p>'
        + '<a href="#source-evidence">Return to selected evidence</a></details>' : "";
      if (offerDraft) res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
      const editor = html && !actor.hostAuthority && (actor.roles.has("OWNER") || actor.roles.has("OPERATOR"))
        ? '<p><a href="trace-playground' + pageLink({ agent:span.agentId, project:span.projectId, lease:span.leaseId, event:span.eventId }, {}) + '">Open prompt playground</a></p>' : "";
      const back = q.sourceLease ? '<p><a href="' + pageLink(selectionContext(q),{}) + '#span-' + esc(q.originEvent ?? span.eventId) + '">Return to investigation results</a></p>' : '';
      const conversation = span.sourceSession ? ' · <a href="' +
        pageLink({ agent:span.agentId, project:span.projectId }, { conversation:span.sourceSession.digest }) +
        '">Show this conversation</a>' : "";
      const { retrieval, sourceSession, sessionId, errorCause, ...fields } = span;
      const details = {
        ...fields, "Receiver session": sessionId,
        ...(sourceSession ? { "Reported conversation digest": sourceSession.digest, "Conversation policy": sourceSession.policySha256 } : {}),
        ...(errorCause ? { "Error category": errorCause.category, "Error policy": errorCause.policySha256 } : {})
      };
      data = html ? shell(back + '<p><a href="' + pageLink({agent:q.agent, project:q.project}, {trace:span.traceId, lease:span.leaseId}) + '">Open this trace</a>' + conversation + '</p>' + editor + handoff + '<h2 id="source-evidence" tabindex="-1">Source evidence</h2><dl class="facts card glass">'
        + Object.entries(details).map(([key,v]) => '<div><dt>' + esc(fieldName(key)) + '</dt><dd><code>' + esc(typeof v === "number" && key.endsWith("Ms") ? exactTime(v) : v ?? "Unavailable") + '</code></dd></div>').join("") + '</dl>' + (retrieval ? retrievalRankTable(retrieval) : ''), offerDraft) : span;
    } else {
      if (q.event || q.sourceLease !== undefined || q.originEvent !== undefined) return problem(400, "Use the span detail route for an event.");
      // A native GET form submits empty strings for unfilled optional inputs.
      const optional = (value: string | undefined) => html && value === "" ? undefined : value;
      const from = optional(q.from), until = optional(q.until);
      const p: ProjectionQuery = saved ? { ...saved.filters, cursor: q.cursor } : projectionFilters.parse({
        ...common, traceId: q.trace || undefined, conversationDigest: q.conversation, leaseId: optional(q.lease), status: q.status || undefined,
        kind: q.kind || undefined, fromMs: from === undefined ? undefined : Number(from),
        untilMs: until === undefined ? undefined : Number(until), limit: q.limit === undefined ? 25 : Number(q.limit), cursor: q.cursor,
      });
      if (html && q.cursor) restartPage = pageLink(q, {cursor: null});
      const page = listProjectedSpans(workspace, p);
      if (html) {
        const fields = {
          agent: p.agentId, project: p.projectId, trace: p.traceId, lease: p.leaseId, conversation: p.conversationDigest,
          from: p.fromMs, until: p.untilMs, kind: p.kind, status: p.status, limit: p.limit, cursor: p.cursor,
        };
        const effective = Object.fromEntries(Object.entries(fields).filter(([,value]) => value !== undefined)
          .map(([key,value]) => [key, String(value)]));
        data = renderPage(saved ? q : effective, effective, page, saved?.name, saved?.columns);
      } else data = page;
    }
    readAllowed();
    if ([LIST, DETAIL, EXPORT].includes(url.pathname)) res.setHeader("X-AMC-Workspace-Id", workspaceIdFromDirectory(workspace));
    if (url.pathname === EXPORT) res.setHeader("Content-Disposition", 'attachment; filename="trace-page.json"');
    return send(200, data);
  } catch (error) {
    if (error instanceof StageVaultLocked) return problem(423, "Unlock the workspace vault before signing.");
    if (error instanceof TraceAccessDenied || error instanceof NativeAdmissionError) return problem(403, "A current authorized workspace session is required.");
    if (error instanceof TraceGrantInputError) return problem(400, error.message);
    if (error instanceof z.ZodError && url.pathname === GRANTS) return problem(400, "Invalid grant fields.");
    if (error instanceof z.ZodError || (error instanceof Error && ["Invalid query.", "Invalid projection time range.", "Invalid or expired projection cursor."].includes(error.message))) {
      return problem(400, "Invalid filters or expired page cursor. Start a new query.");
    }
    return problem(503, "Verified trace evidence is currently unavailable.");
  }
}
