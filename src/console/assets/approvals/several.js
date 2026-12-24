// Several questions, one press: a person opens and reads each one, ticks it, and one press answers all that are ticked. The
// page sends the same request as for one question, one after the other, each with the fingerprint that was shown.
import { apiPost } from "../api.js";
import { requestTitle } from "../chat/workFacts.js";
import { aiRequest } from "../home/facts.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { mustUncover } from "../look/coverRule.js";
import { stillHere, submission } from "./actions.js";
import { callFacts, callPaper } from "./call.js";
import { changed, closed, queue, remaining, rowFacts } from "./facts.js";
import { get, one, readQueue } from "./read.js";
import { message } from "./refusals.js";

const MOST = 10;
const TOO_MANY = "Choose at most 10.";
/** Each of these deserves a look of its own, so it never gets a tick. */
const ALONE = ["DEPLOY", "SECURITY", "FINANCIAL", "DATA_EXPORT", "IDENTITY"];
const together = q => q.kind === "call" && !aiRequest(q) && !q.needsSignature && !ALONE.includes(q.actionClass);
const calls = personal => personal.filter(q => q.kind === "call");

const ticked = several => several.rows.filter(row => row.picked);
const rowOf = (api, id) => api.state.several?.rows.find(row => row.q.id === id);
const change = (api, id, next, more = {}) => api.draw({ several: { ...api.state.several, ...more,
  rows: api.state.several.rows.map(row => row.q.id === id ? { ...row, ...next } : row) } });

/** The question as its own page would hold it, with the clock of now. */
const asked = ({ me, waiting, kill, plans, offset }, { q, record }) => ({ me, waiting, kill, plans, q, record, id: q.id, screen: "call", now: Date.now() + offset });
const mayTick = (facts, { q, record }) => facts.yes && !facts.signed && together({ ...q, actionClass: record.request.actionClass });

export const severalButton = ({ personal }) => calls(personal).filter(together).length > 1
  && html`<div>${btn("Answer several at once", { act: "several" })}</div>`;

function rowView(s, row) {
  const { q, record, open, picked, said, failed } = row, facts = record && callFacts(asked(s, row));
  const { title, to, left } = rowFacts(q, s.now, s.plans, s.me.username), alone = !together(q) || (facts && !mayTick(facts, row));
  return html`<li class="d-row d-one" data-appr="${q.id}"><div class="d-qt"><strong id="several-${q.id}">${record ? requestTitle(record.request.toolName, record.call) : title}</strong>${!said && html`<span class="soft">${left}</span>`}
    ${said ? html`<p>${ico(failed ? "alert" : "check", 18)} ${said}</p>${failed && btn("Open it again", { to })}`
    : alone ? html`<p>Answer this one by itself.</p>${btn("Open", { to })}`
    : html`<div class="actions"><button type="button" class="btn" data-act="several-open" data-val="${q.id}" aria-expanded="${String(!!open)}" aria-describedby="several-${q.id}">${
        open ? "Close" : "Open"}</button>
      ${facts && html`<button type="button" class="btn quiet d-tick" role="checkbox" data-act="several-pick" data-val="${q.id}" aria-checked="${String(!!picked)}" aria-describedby="several-${q.id}">${
        picked && ico("check", 18)}<span>Answer it with the others</span></button>`}</div>
      ${row.error && html`<p role="alert">${row.error}</p>`}`}
    ${open && facts && !said && html`<div class="d-stack">${facts.warning && html`<p>${facts.warning}</p>`}
      <p>${remaining(facts)} ${facts.requirement} ${facts.after}</p>${callPaper(asked(s, row), facts, true)}</div>`}</div></li>`;
}

export function severalView(s) {
  const { several } = s, n = ticked(several).length, left = several.rows.some(row => !row.said && together(row.q));
  return html`<section class="d-stack" id="several"><h2>Answer several at once</h2>
    <p>Open a question and read it. Then tick it. One press answers all that you ticked, 10 at most. Each answer goes into the record by itself.</p>
    <ol class="d-queue">${several.rows.map(row => rowView(s, row))}</ol>
    ${several.told && html`<p data-result>${several.told}</p>`}
    ${several.refusal && html`<p role="alert">${several.refusal}</p>`}
    ${n > 0 && (several.no ? html`<form data-act="several-no" class="d-stack"><label>Why not, or what instead? The AI reads this.
        <textarea id="several-why" name="reason" rows="3" maxlength="1000"></textarea></label>
        <div class="actions"><button type="submit" class="btn go">Say no to ${n}</button>${btn("Go back", { act: "several-back", quiet: true })}</div></form>`
      : html`<div class="actions">${btn(`Yes to ${n}`, { act: "several-yes", go: true })}${btn(`No to ${n}, because …`, { act: "several-why" })}</div>`)}
    <div>${btn(left ? "Back to the list" : "Done", { act: "several-end", quiet: left })}</div></section>`;
}

/** One answer. `ends`: the next ones would go wrong in the same way, or nobody knows whether this one arrived. */
async function answer(api, row, step, reason) {
  try {
    const { path, body } = submission({ ...asked(api.state, row), step }, reason);
    const out = await apiPost(path, body);
    if (out?.approval?.approvalRequestId !== row.q.id || !out.approval.status) throw new Error();
    return { said: ["Recorded.", out.approval.status === "PENDING" && out.approval.quorum ? remaining(out.approval.quorum) : out.sentence].filter(Boolean).join(" ") };
  } catch (error) {
    if (["REASON_LOOKS_SECRET", "REASON_TOO_LONG"].includes(error?.code)) return { refusal: message(error) };
    if (error?.code === "APPROVAL_NOT_PENDING") return { failed: true, said: /EXPIRED/.test(error.message) ? closed.EXPIRED : "Somebody was faster." };
    if (error?.message === changed || error?.code === "APPROVAL_CHANGED") return { failed: true, said: "It changed. Open it again." };
    return { failed: true, said: message(error), ends: !(error?.status < 500) || [401, 423, 429].includes(error.status) };
  }
}

async function send(api, step, reason) {
  if (api.state.busy || !stillHere(api)) return;
  const rows = ticked(api.state.several);
  if (!rows.length || rows.length > MOST || mustUncover()) return;
  api.set({ busy: true });
  let recorded = 0;
  try {
    for (const row of rows) {
      const { refusal, ends, ...end } = await answer(api, row, step, reason);
      if (!stillHere(api) || !api.state.several) return;
      if (refusal) return api.draw({ several: { ...api.state.several, refusal } });
      if (!end.failed) recorded += 1;
      change(api, row.q.id, { ...end, picked: false, open: false }, { refusal: "" });
      if (ends) break;
    }
    window.dispatchEvent(new Event("amc-requests-changed"));
    api.draw({ several: { ...api.state.several, no: false, told: `${recorded} of ${rows.length} ${rows.length === 1 ? "answer" : "answers"} recorded.` } });
  } finally { api.set({ busy: false }); }
}

export const severalActs = {
  several: (_, __, api) => api.draw({ several: { rows: calls(queue(api.state).personal).map(q => ({ q })) } }),
  async "several-open"(id, _, api) {
    const row = rowOf(api, id);
    if (!row || api.state.busy) return;
    if (row.record) return change(api, id, { open: !row.open });
    try {
      const record = await get(one(id));
      if (record?.request?.approvalRequestId !== id || record.request.agentId !== row.q.agentId || !Array.isArray(record.decisions)) throw new Error();
      if (stillHere(api) && rowOf(api, id)) change(api, id, { record, open: true, error: "" });
    } catch (error) { if (stillHere(api) && rowOf(api, id)) change(api, id, { error: message(error) }); }
  },
  "several-pick"(id, _, api) {
    const row = rowOf(api, id);
    if (!row?.record || api.state.busy || !mayTick(callFacts(asked(api.state, row)), row)) return;
    const full = !row.picked && ticked(api.state.several).length >= MOST;
    change(api, id, { picked: !row.picked && !full }, { refusal: full ? TOO_MANY : "", told: "" });
  },
  "several-yes": (_, __, api) => send(api, "yes", ""),
  "several-why"(_, __, api) {
    if (api.state.busy) return;
    api.draw({ several: { ...api.state.several, no: true } });
    document.getElementById("several-why")?.focus();
  },
  "several-back": (_, __, api) => { if (!api.state.busy) api.draw({ several: { ...api.state.several, no: false, refusal: "" } }); },
  "several-no": (_, form, api) => send(api, "no", form.elements.reason.value.trim()),
  async "several-end"(_, __, api) {
    if (api.state.busy) return;
    const next = await readQueue(api.me, api.state.tab, api.state.agent);
    if (stillHere(api)) api.draw({ ...next, several: null, preview: null });
  }
};
