import { dial } from "../look/parts/dial.js";
import { html } from "../look/html.js";
import { keyOffer } from "../folders/key.js";
import { btn } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { clock, demo, planUrl, workspaceStop } from "./facts.js";
import { reportedLevel } from "../firstScore.js";

export function blocked(s, title) {
  const note = s.signedOut ? "You are signed out. Sign in to continue." : s.invalid ? "Open the agent from the list to use its exact name."
    : s.loading ? "One moment." : "";
  return note && html`<h1>${title}</h1><p role="status">${note}</p>${btn(s.signedOut ? "Sign in" : "All agents", { to: s.signedOut ? "./login" : "./fleet", go: true })}`;
}

export const demoRefused = s => demo(s.me) && s.projectsError === "DEMO_REFUSED";

export function notices(s) {
  const projects = { A4_INTEGRITY_FAILED: "AMC cannot check one of the projects, so it shows none.",
    NATIVE_HOST_DENIED: "AMC shows projects only under its own address.", NATIVE_ORIGIN_DENIED: "AMC shows projects only under its own address.",
    A4_PREVIEW_DISABLED: "Projects are switched off.", 403: "Your role cannot see these projects." };
  const lines = [
    s.offline && `As of ${clock(s.now)}. AMC does not answer.`, s.busy && "AMC is busy. These are the last results.",
    s.kill === null && "AMC could not check whether everything is stopped.",
    s.projects === null && !demoRefused(s) && (projects[s.projectsError] || "AMC could not read the projects."),
    s.inbox === null && s.projects && "AMC could not check the next steps.",
    s.inventory === null && "AMC could not read the agent list.",
    s.waiting === null && s.page !== "home" && "AMC could not check the requests."].filter(Boolean);
  return html`<div role="status" class="h-notes">${lines.map(t => html`<p>${t}</p>`)}</div>`;
}

export const update = s => html`<div class="actions h-update"><span class="soft">As of ${clock(s.now)}</span>
  <button id="lookAgain" class="btn quiet" type="button" data-act="again">Look again</button></div>`;

export function recordingKeyHelp(s) {
  if (s.assessment?.state !== "untrusted" || s.assessment.reason !== "MONITOR_UNPINNED") return "";
  if (!owner(s.me)) return html`<p>Ask an owner to confirm the recording key.</p>`;
  return html`<p>First confirm the key that AMC uses to record.</p>${keyOffer()}`;
}

export function summary(s, digits = 1) {
  const a = s.assessment;
  const row = a?.state === "reported" && a.latest;
  const level = row && a.confirmed !== false ? reportedLevel(row) : null;
  const labels = { setup: "No score yet. Set up the agent and record its work before running a full score.", empty: "No score yet. Record the agent’s work, then run the full score.",
    untrusted: "AMC could not check the records behind this score.", reported: "No level yet." };
  const text = a === undefined ? "Reading the score…" : labels[a?.state] || "AMC could not read the score.";
  const claim = row && a.confirmed !== false && (level !== null || row.statusDimensions?.result === "not_evaluated") && row.claimKind;
  return html`<div class="${level === null ? "score-note" : "agent-score"}">
    ${level === null ? html`<p>${text}</p>` : html`<p><strong class="dial-value">${level.toFixed(digits)}</strong> / 5</p>`}
    ${recordingKeyHelp(s)}
    ${a?.sealFailed && html`<p>This run’s record does not pass its seal check.</p>`}
    ${a?.state === "untrusted" && html`<p>No confirmed maturity level</p>`}
    ${row && html`<p>${a.confirmed === false ? "No confirmed maturity level" : row.label}</p>`}
    ${level !== null && s.page === "agent" && html`<details id="scoreDetail"><summary>About this score</summary>
      <p>Overall · ${level.toFixed(3)}</p>
      ${Number.isFinite(a.integrity) && html`<p>Integrity out of 1 · ${a.integrity.toFixed(3)}</p>`}
      ${a.layers?.map(r => html`<p>${r.name} · ${r.level.toFixed(3)}</p>`)}
      <p>${a.boundary}</p>${row.suggestions?.map(t => html`<p>${t}</p>`)}</details>`}
    <div id="claimStrip">${claim && html`<span class="claim-badge" data-claim-kind="${claim}">${row.claimLabel}</span>`}</div>
    <p id="ucBanner" class="pro tiny">Code: ${level !== null ? "ELIGIBLE" : row && row.evidenceStatus !== "READY" ? row.evidenceStatus : "NOT_CONFIRMED"}</p>
  </div>`;
}

/** Why the page has no rules to show. A plan that does not check out closes every tool of its agent. The sentence of AMC names the plan. */
export function noRules(s, otherwise) {
  const plan = s.rulesError === "PLAN_UNCHECKED" && s.planWords;
  return html`<p>${plan || otherwise}</p>${plan && btn("Open the plan", { to: planUrl({ projectId: /a4p_[0-9a-f]{32}/.exec(plan)?.[0] ?? "" }) })}`;
}

export function stopWords(s) {
  const k = workspaceStop(s.kill);
  if (!k) return "";
  if (k === true || !k.signature || k.signature === "unsigned") return "AMC found a stop order it cannot check. Ask an owner.";
  return `${k.issuedBy === s.me.username ? "You" : k.issuedBy} stopped ${k.mode === "stop_all" ? "work" : "changes"} through AMC at ${clock(k.issuedTs)}. ${k.reason} Programs AMC only watches can keep working.`;
}

export const jobDoor = (main = false) => html`<a class="w-stand" id="homeBuildTile" href="./a4?new=1">
      <span class="w-name"><strong${main && html` class="btn go"`}>Give an agent a job</strong><small>Start with the job and its limits</small></span>
      <span class="w-art" aria-hidden="true"><span class="w-dl">${dial({ id: "start", done: 0, size: 264 })}<i></i></span></span></a>`;
