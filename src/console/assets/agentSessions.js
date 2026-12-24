// Agent sessions (UX-04, UX-05): every chat or run of the native agent, from the terminal or this console, with each
// action it took and who approved it, and an "Export for auditor" button any signed-in reader may press. The export is
// the signed record (no message text); an auditor checks it with amc-verify or amc session verify-export.
import { stamp } from "./home/facts.js";
import { apiDownload, apiGet, applyRoleGates, getCurrentUser, withBase } from "./api.js";
import { esc, moreInfo } from "./pageKit.js";
import { count as many, el, readApi, visible, words } from "./hpKit.js";

const OUTCOMES = { "no result recorded": "not finished, or no result recorded yet", OK: "ran", DENIED: "refused, did not run", ERROR: "failed", CANCELLED: "cancelled", TOOL_OUTCOME_UNKNOWN: "may have run (outcome unknown)" };
const ABOUT = "Every chat or run of the agent, from a terminal or this console. Each action is listed with its result and who approved it. \"Export for auditor\" saves the signed record of one session; an auditor can check it with amc-verify, without AMC.";
const EXPORT_ROLES = "Only an auditor or an owner can export a session: the signed record can include what the agent wrote and the arguments it used.";

const HOOK_DECISIONS = { deny: "refused", abstain: "let it go on", ask: "asked for a person's decision", "not-run": "did not run" };
const HOOK_CODES = { HOOKS_UNTRUSTED: "the hooks file is not trusted on this machine, or a file it runs changed", HOOKS_INVALID: "the hooks file is not valid",
  INPUT_TOO_LARGE: "the call's arguments were too large for the hook" };

/** HP-28: the session's hook runs, built as text nodes; refusals of a permission request are said first, outside the fold. */
function hooksNode(session) {
  const hooks = Array.isArray(session.hooks) ? session.hooks : [];
  const refusals = hooks.filter((run) => run.event === "PermissionRequest" && run.decision === "deny").length;
  const items = hooks.map((run) => el("li", { text: visible(`${words(run.event)} hook${run.toolName ? ` for ${run.toolName}` : ""}${run.preApproval ? " (before the approval question)" : ""} `
    + `${HOOK_DECISIONS[run.decision] ?? words(run.decision).toLowerCase()}${run.code ? ` (${HOOK_CODES[run.code] ?? words(run.code).toLowerCase()})` : ""}`
    + `${run.ignored?.length ? `; its "${run.ignored.join("\", \"")}" answer was ignored, because a hook cannot allow anything` : ""}${run.durationMs === null ? "" : `, ${run.durationMs} ms`}.`) }));
  return el("div", { class: "agent-session-hooks" },
    refusals ? el("p", { class: "status-bad", text: `Hooks refused ${many(refusals, "permission request")} in this session.` }) : null,
    el("details", { class: "more-info" }, el("summary", { text: `Hooks that ran (${hooks.length}${session.moreHooks ? "+" : ""})` }),
      el("div", { class: "more-info-body" }, el("ul", {}, items), session.moreHooks ? el("p", { class: "muted", text: `${many(session.moreHooks, "earlier hook run is", "earlier hook runs are")} in the export.` }) : null)));
}

function when(ts) {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? "" : stamp(date.getTime());
}

function actionLine(action) {
  const outcome = action.simulated === true ? "simulated (did not execute)" : OUTCOMES[action.outcome] || "no result recorded";
  const approved = action.approvedBy ? `, approved by ${esc(action.approvedBy)}` : "";
  return `<li><strong>${esc(action.tool)}</strong> ${esc(outcome)}${approved} <span class="muted">${esc(when(action.at))}</span></li>`;
}

/** A session whose own record cannot be read: its id and the server's words, a stop dot, no actions, no export. */
function unreadableHtml(session) {
  const id = esc(session.sessionId);
  return `<li class="run-card agent-session is-stop" data-session="${id}">
    <div class="run-card-head"><span class="state-dot" aria-hidden="true"></span><strong>Session ${id}</strong>
      <span class="run-card-state">Cannot be read</span></div>
    <p class="status-bad">${esc(session.unreadable.reason)}</p>
  </li>`;
}

function sessionHtml(session) {
  if (session.unreadable) return unreadableHtml(session);
  const id = esc(session.sessionId);
  const state = session.sealed ? "Sealed: closed and signed at its end." : "Not sealed: left open so it can be continued. An export says so.";
  const count = session.actions.length;
  const actions = count === 0 ? `<p class="muted">No tool actions in this session.</p>`
    : `<ul class="agent-session-actions">${session.actions.map(actionLine).join("")}</ul>${session.moreActions ? `<p class="muted">${many(session.moreActions, "earlier action is", "earlier actions are")} in the export.</p>` : ""}`;
  // A sealed session is recorded and closed (done); an open one can still go on (a ring, never a finished mark).
  return `<li class="run-card agent-session ${session.sealed ? "is-done" : "is-now"}" data-session="${id}">
    <div class="run-card-head"><span class="state-dot" aria-hidden="true"></span><strong>${esc(when(session.startedAt))}</strong>
      <span class="run-card-state">${session.sealed ? "Sealed" : "Open"}</span></div>
    <p class="muted">Agent ${esc(session.agentId || "unknown")}, ${many(Number(session.turns) || 0, "turn")}, ${session.moreActions ? `more than ${many(count, "action")}` : many(count, "action")}.</p>
    ${moreInfo(count ? "What it did" : "Details", `<p class="muted">Session ${id}. ${esc(state)}</p>${actions}`)}
    <div class="row wrap agent-session-buttons">
      <button type="button" class="secondary" data-export="json" data-roles="AUDITOR,OWNER" data-session="${id}">Export for auditor</button>
      <button type="button" class="secondary" data-export="html" data-roles="AUDITOR,OWNER" data-session="${id}">Readable page</button>
      <button type="button" class="secondary" data-reached data-session="${id}">Show web sites</button>
    </div>
    <p class="muted agent-session-result" role="status"></p>
  </li>`;
}

/** Which web sites the commands and web tools of one chat reached (src/sandbox/egress/reachedList.ts), as text nodes. */
async function showReached(button) {
  const result = button.closest(".agent-session").querySelector(".agent-session-result");
  button.disabled = true;
  try {
    const { sentence, gaps, sites, more } = await readApi(`/api/v1/fence/reached?session=${encodeURIComponent(button.dataset.session)}`);
    result.textContent = visible([sentence, ...gaps, ...sites.map((one) => `${one.site}${one.port === 443 ? "" : `:${one.port}`}: ${one.what}`), more > 0 ? `There were ${more} more.` : ""].filter(Boolean).join(" "));
  } catch (error) { result.textContent = error.message; }
  finally { button.disabled = false; }
}

/** The server refuses an export to any other role (src/api/accessPolicy.ts); an admin-token session is decided there. */
function mayExport() {
  const roles = getCurrentUser()?.roles;
  return !Array.isArray(roles) || roles.includes("AUDITOR") || roles.includes("OWNER");
}

function savedText(name, format) {
  return format === "json"
    ? `Saved ${name}. To check it without AMC: amc-verify verify ${name} --trust-list <your trust list> --trust-root <root key id>. With AMC: amc session verify-export ${name} --expect-monitor <monitor key fingerprint>.`
    : `Saved ${name}. Open it in a browser to read what happened; check the matching .json export with amc-verify.`;
}

/**
 * Fills a card with the newest sessions (`limit` of them), placed after `after` (a selector inside `root`; else after
 * root's first section). `quietWhenEmpty` leaves no card when there is nothing to show (Home).
 */
export async function renderAgentSessionsInto(root, agentId, limit = 10, { after = "", quietWhenEmpty = false } = {}) {
  const section = document.createElement("section");
  section.className = "card agent-sessions";
  section.innerHTML = `<h2>Agent sessions</h2><p class="muted">Loading the agent's chats and runs…</p>`;
  if (quietWhenEmpty) section.hidden = true;
  ((after && root.querySelector(after)) || root.firstElementChild || root).after(section);
  root.querySelector(".trace-review-entry")?.remove();
  const signedIn = getCurrentUser();
  if (signedIn?.userId && signedIn.userId !== "local-demo" && !signedIn.roles?.includes("AGENT")) {
    const reviews = document.createElement("a");
    reviews.className = "trace-review-entry";
    reviews.href = withBase("/trace-reviews");
    reviews.textContent = "My review assignments";
    section.before(reviews);
  }
  root.querySelector(".project-trace-entry")?.remove();
  if (getCurrentUser()?.roles?.includes("OWNER")) {
    const link = document.createElement("a");
    link.className = "project-trace-entry";
    link.href = withBase("/trace-investigation?agent=" + encodeURIComponent(agentId));
    link.textContent = "Investigate project traces";
    section.before(link);
  }
  let data;
  try {
    const envelope = await apiGet(`/api/v1/evidence/sessions?agentId=${encodeURIComponent(agentId)}&limit=${encodeURIComponent(String(limit))}`);
    data = envelope && envelope.data ? envelope.data : envelope;
  } catch (error) {
    section.hidden = false;
    section.innerHTML = `<h2>Agent sessions</h2><p class="status-bad">The agent's sessions could not be read: ${esc(error && error.message ? error.message : error)}</p>`;
    return;
  }
  const sessions = Array.isArray(data && data.sessions) ? data.sessions.slice(0, limit) : [];
  if (sessions.length === 0 && quietWhenEmpty) {
    section.remove();
    return;
  }
  section.hidden = false;
  section.innerHTML = `<h2>Agent sessions</h2>
    ${sessions.length === 0 ? `<p>No agent sessions yet. They appear here after a chat or a task with an agent.<span class="pro"> In the terminal: amc agent-loop chat</span></p>` : `<ul class="run-cards">${sessions.map(sessionHtml).join("")}</ul>`}
    ${data && data.total > sessions.length ? `<p class="muted">${many(data.total - sessions.length, "older session is", "older sessions are")} not shown.</p>` : ""}
    ${mayExport() ? "" : `<p class="muted">${EXPORT_ROLES}</p>`}
    ${moreInfo("What is a session?", `<p>${esc(ABOUT)}</p>`)}`;
  for (const session of sessions) {
    if (!session.hooks?.length) continue;
    const item = [...section.querySelectorAll("li.agent-session")].find((li) => li.dataset.session === session.sessionId);
    item?.querySelector(".agent-session-buttons")?.before(hooksNode(session));
  }
  applyRoleGates(section);
  section.addEventListener("click", async (event) => {
    const asked = event.target.closest("button[data-reached]");
    if (asked) return void showReached(asked);
    const button = event.target.closest("button[data-export]");
    if (!button) return;
    const format = button.dataset.export;
    const result = button.closest(".agent-session").querySelector(".agent-session-result");
    button.disabled = true;
    try {
      const name = await apiDownload(`/api/v1/evidence/sessions/${encodeURIComponent(button.dataset.session)}/export?format=${format}`);
      result.textContent = savedText(name, format);
    } catch (error) {
      result.textContent = `The export did not work: ${error && error.message ? error.message : error}`;
    } finally {
      button.disabled = false;
    }
  });
}
