// The request on this turn is a pointer. The same reader, paper, eligibility checks and signed decision as Approvals
// own the action. Keep the exact reading behind the button until a person decides.
import { decisionActs, message } from "../approvals/actions.js";
import { callPaper } from "../approvals/call.js";
import { choices, factsFor } from "../approvals/decision.js";
import { changed, digest, outcome, when } from "../approvals/facts.js";
import { loadScreen } from "../approvals/page.js";
import { html } from "../look/html.js";
import { workspaceName } from "../look/places.js";
import { owner } from "../self/facts.js";
import { actions } from "../self/policy.js";
import { requestTitle } from "./workFacts.js";

export function permission(s, pointer, agent) {
  const r = s?.record, request = r?.request;
  if (!request || request.agentId !== agent || request.approvalRequestId !== pointer.approvalRequestId
    || !digest(pointer.requestDigestSha256) || r.requestDigestSha256 !== pointer.requestDigestSha256
    || request.toolName !== pointer.toolName || request.expiresTs !== pointer.expiresTs
    || r.quorum?.required !== pointer.required) return { reason: changed };
  const facts = factsFor(s);
  const multi = facts.required > 1;
  const needs = facts.signed || request.esignRequirement?.decisions?.includes("DENY");
  const allowed = choices(s, facts);
  const reason = multi ? `This needs ${facts.required} people.` : needs ? "This needs a signature and your password."
    : request.reasonRequired || s.q?.needsReason ? "This needs a written reason."
    : request.passwordRequired || s.q?.needsPassword ? "Enter your password in Approvals."
    : facts.warning || (!allowed.includes("yes") || !allowed.includes("no") ? "Open Approvals to review this request." : "");
  return { facts, reason };
}

const link = (agent, id) => html`<a class="c-act" href="./approvals?agent=${encodeURIComponent(agent)}&amp;approval=${encodeURIComponent(id)}"
  target="_blank" rel="noopener">Open Approvals in a new tab</a> Close that tab to return here.`;

// Only the folder label changes. Keep the original lines, request and binding for the decision.
function namedCall(call) {
  if (!call || call.withheld || call.unavailable) return call;
  const name = folder => folder === "." ? workspaceName(globalThis.location?.pathname ?? "") : folder;
  const label = paper => paper?.kind === "command" ? { ...paper, folder: name(paper.folder) } : paper;
  return { ...call, folder: name(call.folder), paper: Array.isArray(call.paper) ? call.paper.map(label) : label(call.paper) };
}

const deadline = (p, stop) => Number.isFinite(stop) && stop < p.expiresTs ? stop : p.expiresTs;

function waiting(p, stop, now) {
  const end = deadline(p, stop);
  const roles = p.rolesAllowed?.map(role => role.toLowerCase()).join(" or ");
  return html`<p>${p.received} of ${p.required} ${p.required === 1 ? "approval" : "approvals"}${roles && " · " + roles}
    · ${end < p.expiresTs ? "Chat stops and withdraws the request at" : "Until"} ${when(end, now)}</p>`;
}

function afterYes({ record: r, q, me }, facts, ended) {
  const sentence = outcome({ sentence: r.sentence || q?.sentence, afterYes: r.afterYes || q?.afterYes });
  const count = Array.isArray(q?.canDecide) ? q.canDecide.length : q?.canDecide;
  const explained = sentence.includes("Too few people here may say yes");
  const short = explained ||
    (r.request.requireDistinctUsers !== false && Number.isInteger(count) && count >= 0 && count < facts.required - facts.received);
  if (!short || ended || r.status !== "PENDING" || !q || ["unknown", "blocked"].includes(q.you)) return html`<p>${sentence}</p>`;
  const rule = Object.hasOwn(actions, r.request.actionClass) && actions[r.request.actionClass];
  const change = rule && facts.required > 1;
  return html`<p>${sentence.replace(" Invite someone.", "")}</p>
    ${!owner(me) ? html`<p>Ask an owner to invite someone or review the approval rule.</p>` : html`
      ${!explained && html`<p>There are too few people to approve this.</p>`}
      <div class="actions"><a class="btn" href="./users" target="_blank" rel="noopener">Invite someone</a>
      ${change && html`<a class="btn" href="./house-rules#:~:text=${encodeURIComponent(rule)}"
        target="_blank" rel="noopener">Let one yes be enough here</a>`}</div>
      ${change && html`<p>In House rules, open “${rule}” under “Who must say yes”. Set the number to one and review the change before saving.
        ${facts.yes ? "Then your own yes is enough for this kind of action." : "Then one eligible person can approve this kind of action."}</p>`}`}`;
}

function card(task, p, slot) {
  const id = p.approvalRequestId, s = slot?.screen, r = s?.record;
  const { facts, reason } = s ? permission(s, p, task.agentId) : {};
  const now = Date.now() + (s?.offset || 0), ended = deadline(p, task.runtimeStopsAt) <= now;
  const call = facts && namedCall(r.call);
  const why = slot?.error || (ended ? "Time is up. Check the record in Approvals." : reason);
  return html`<article class="c-work c-request native-task-approval" aria-label="Request for permission" tabindex="0" id="c-request-${id}">
    <strong>${requestTitle(p.toolName, call)}</strong>
    ${waiting(p, task.runtimeStopsAt, now)}
    ${facts && html`${callPaper({ ...s, record: { ...r, call } }, facts)}
      ${facts.requirement && html`<p>${facts.requirement}</p>`}
      ${afterYes(s, facts, ended)}`}
    <p class="pro">${id} · ${p.actionClass} · ${p.riskTier} · ${p.requestDigestSha256}</p>
    ${why ? html`<p role="status">${why}</p>` : !facts ? html`<p>Reading the request…</p>` : slot.sending
      ? html`<p role="status">Recording your answer…</p>`
      : html`<div class="actions">${["yes", "no"].map(step => html`<button type="button" class="btn"
        data-act="decide" data-val="${step}" data-request="${id}" data-binding="${r.requestBindingDigestSha256}">${
        step === "yes" ? "Yes, once" : "No"}</button>`)}</div>`}
    <p>${link(task.agentId, id)}</p></article>`;
}

export function requests({ task, decisions = {}, stale }) {
  if (!task || task.trial) return "";
  const entries = Object.values(decisions).filter(d => d.taskId === task.taskId && d.revision === task.revision);
  return html`${entries.filter(d => d.result || d.sending && !task.approvals?.some(p => p.approvalRequestId === d.id))
    .map(d => html`<article role="status" class="c-work"><strong>${d.result?.title || "Recording your answer…"}</strong>
      <p>${d.result?.detail}</p>${link(task.agentId, d.id)}</article>`)}
    ${task.approvalError || stale ? html`<p>AMC could not confirm pending requests. <a href="./approvals">Open Approvals</a></p>` :
    task.approvals?.map(p => {
      const d = entries.find(entry => entry.id === p.approvalRequestId);
      return !d?.result && card(task, p, d);
    })}`;
}

const current = (api, slot) => !api.state.signedOut && api.state.open === slot.taskId
  && api.state.chat?.task.revision === slot.revision && api.state.decisions?.[slot.id] === slot;

function update(api, slot, patch) {
  if (!current(api, slot)) return;
  api.draw({ decisions: { ...api.state.decisions, [slot.id]: { ...slot, ...patch } } });
  // The frame restores the previous scroll position. Reveal a new question once, without taking keyboard focus.
  if (patch.screen) {
    const card = document.getElementById("c-request-" + slot.id);
    const area = card?.closest(".c-scroll");
    if (area) {
      const fits = card.offsetHeight + 24 <= area.clientHeight;
      const target = fits ? card : card.querySelector(".paper") ?? card;
      target.scrollIntoView({ block: target.offsetHeight > area.clientHeight ? "start" : "nearest" });
    }
  }
}

export function readRequests(api) {
  const { chat, stale } = api.state, task = chat?.task;
  if (!task || task.approvalError || stale || task.trial || document.hidden) return;
  for (const p of task.approvals ?? []) {
    const id = p.approvalRequestId, old = api.state.decisions?.[id];
    if (old?.revision === task.revision && (old.sending || old.result || old.key === JSON.stringify(p))) continue;
    const slot = { id, taskId: task.taskId, revision: task.revision, key: JSON.stringify(p) };
    api.set({ decisions: { ...api.state.decisions, [id]: slot } });
    void loadScreen(api.me, { screen: "call", id }).then(screen => {
      const { facts } = permission(screen, p, task.agentId);
      update(api, slot, facts ? { screen } : { error: changed });
    }).catch(error => update(api, slot, { error: message(error) }));
  }
}

export async function decide(step, button, api) {
  const { request: id, binding } = button.dataset;
  const slot = api.state.decisions?.[id], task = api.state.chat?.task;
  const p = task?.approvals?.find(a => a.approvalRequestId === id);
  if (!p || deadline(p, task.runtimeStopsAt) <= Date.now() + (slot?.screen?.offset || 0) || !slot?.screen || !current(api, slot) || slot.sending || slot.result || slot.error || task.trial
    || api.state.stale || task.approvalError || !button.isConnected || !["yes", "no"].includes(step)
    || binding !== slot.screen.record.requestBindingDigestSha256 || permission(slot.screen, p, task.agentId).reason) return;
  // Keep Approvals' transient form and queue updates separate from the conversation and the person's draft.
  const pane = { me: api.me, state: { ...slot.screen, step },
    set(patch) { this.state = { ...this.state, ...patch }; },
    draw(patch) { this.set(patch); } };
  api.set({ decisions: { ...api.state.decisions, [id]: { ...slot, sending: true } } });
  const pending = api.state.decisions[id];
  const form = { isConnected: button.isConnected, elements: {} };
  api.draw({});
  try {
    await decisionActs.save("", form, pane);
    const { result, refusal, error } = pane.state;
    update(api, pending, result ? { result, sending: false } :
      { error: error || refusal || "Check the record in Approvals before trying again.", sending: false });
  } catch (error) {
    update(api, pending, { error: message(error), sending: false });
  }
}
