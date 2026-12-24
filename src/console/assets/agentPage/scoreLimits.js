// Watch the score: three numbers say which drop of a score counts. An owner looks at them first and then signs them.
import { owner } from "../home/facts.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { change, get, problem } from "../mine/common.js";
import { selected } from "./facts.js";

const address = id => `agents/${encodeURIComponent(id)}/score-limits`;

function sentences({ overall, area, evidence }) {
  return html`<ul>${overall !== null && html`<li>The score falls by <strong>${overall}</strong> or more. It goes from 0 to 5.</li>`}
    ${area !== null && html`<li>One area of the score falls by <strong>${area}</strong> or more.</li>`}
    ${evidence !== null && html`<li>The evidence behind it falls by <strong>${evidence}</strong> points of 100 or more.</li>`}</ul>`;
}
const earlier = n => n < 5 && html`<p>AMC has ${n} earlier ${n === 1 ? "score" : "scores"}. With fewer than five it calls a drop unconfirmed.</p>`;

function state(t) {
  if (t.damaged) return html`<p><strong>AMC compares no scores.</strong> The signed drift rules do not verify. Restore <code>.amc/alerts.yaml</code> and its <code>.sig</code> from a backup.</p>`;
  if (!t.limits) return html`<p>AMC can warn you when a new score is worse than the ones before.</p>`;
  return html`<p>AMC compares every new score of your agents. It warns when:</p>${sentences(t.limits)}
    ${t.warning ? html`<p><strong>${t.warning}</strong></p>` : html`<p>No warning is open for this agent.</p>`}`;
}

export function scoreLimits(s, a) {
  if (!owner(s.me) || !a.registered || a.watched || s.offline) return "";
  const t = s.scoreLimits?.id === a.agentId ? s.scoreLimits : null;
  return html`<section id="agentLimits"><h2>Watch the score</h2>${!t ? html`<p>One moment.</p>` : t.failure ? html`<p>${t.failure}</p>` : state(t)}
    ${t && !t.failure && !t.damaged && html`<div class="actions">${btn(t.limits ? "Change the limits" : "Warn me", { act: "limitsOpen" })}
      ${t.limits && btn("Stop watching", { act: "limitsStop" })}</div>`}</section>`;
}

/** Reads the limits once for each agent, after the page stands. */
export async function loadScoreLimits(api) {
  const { id, me, scoreLimits: had, offline } = api.state, a = selected(api.state);
  if (had?.id === id || offline || !owner(me ?? api.me) || !a?.registered || a.watched) return;
  api.set({ scoreLimits: { id, failure: "One moment." } });
  let data;
  try { data = await get(address(id)); } catch (error) {
    if (error.status === 401) throw error;
    data = { failure: problem(error) };
  }
  if (api.state.id === id) api.draw({ scoreLimits: { ...data, id } });
}

const number = (id, label, value, most, step, help) => html`<label for="${id}">${label}</label><input id="${id}" name="${id}" type="number" inputmode="decimal" min="${step}" max="${most}" step="${step}" value="${value ?? ""}" aria-describedby="${id}-help"><small id="${id}-help">${help}</small>`;

function form({ limits, usual, tell, places, others, scores }) {
  const now = limits ?? usual;
  return html`<form data-act="limitsLook" id="limitsForm" autocomplete="off">
    ${number("fallAll", "The score falls by", now.overall, 5, 0.1, "The score goes from 0 to 5.")}
    ${number("fallArea", "One area falls by", now.area, 5, 0.1, "Each area also goes from 0 to 5.")}
    ${number("fallEvidence", "The evidence falls by", now.evidence, 100, 1, "In points of 100.")}
    <p>Leave a field empty when it does not count.</p>
    <label for="limitsTell">Tell me</label><select id="limitsTell" name="tell"><option value="">On Home</option>
      ${places.length > 0 && html`<option value="yes"${tell && html` selected`}>On Home and through ${places.join(", ")}</option>`}</select>
    ${places.length === 0 && html`<p>No message place is set up. The warning stays on Home.</p>`}
    ${others > 0 && html`<p>This workspace has ${others} other signed ${others === 1 ? "rule" : "rules"} for scores. They stay.</p>`}
    ${earlier(scores)}
    <p id="limitsProblem" role="alert"></p><button class="btn go" type="submit">Look at the limits</button></form>`;
}

let looked = null; // what the person looks at now, exactly as it is sent again to sign
const say = error => { if (error.status === 401) throw error; fill(document.getElementById("limitsProblem"), html`${problem(error)}`); };
const read = value => value === "" ? null : Number(value);

export const limitsActs = {
  async limitsOpen(_, __, api) {
    const id = api.state.id;
    let data;
    try { data = await get(address(id)); } catch (error) { api.draw({ message: problem(error) }); return; }
    if (api.state.id !== id) return;
    api.set({ scoreLimits: { ...data, id } });
    api.ask("When should AMC warn you?", "The limits hold for all agents of this workspace. AMC compares each new score with the ones before.", form(data));
  },
  async limitsLook(_, sent, api) {
    const data = new FormData(sent), id = api.state.id, button = sent.querySelector("[type=submit]");
    if (button.disabled) return;
    button.disabled = true;
    const limits = { overall: read(data.get("fallAll")), area: read(data.get("fallArea")), evidence: read(data.get("fallEvidence")) }, body = { limits, tell: data.get("tell") === "yes", seen: api.state.scoreLimits.seen };
    let look;
    try { look = await change(api, address(id), body); } catch (error) { button.disabled = false; say(error); return; }
    looked = { id, body: { ...body, approve: look.fingerprint } };
    api.ask("Is this right?", "AMC warns when one of these is true:", html`${sentences(limits)}
      <p>A warning stands on Home${body.tell ? ` and goes to ${api.state.scoreLimits.places.join(", ")}. The message holds the name of the agent, both scores and the time` : ""}. It pauses nothing.</p>
      <details class="pro" id="limitsLooked"><summary>The text that you sign</summary><pre>${look.text}</pre><p class="tiny">Fingerprint ${look.fingerprint}</p></details>
      <p id="limitsProblem" role="alert"></p><div class="actions">${btn("Sign the limits", { act: "limitsSign", go: true })}${btn("Go back", { act: "limitsOpen" })}</div>`);
  },
  async limitsSign(_, button, api) {
    if (!looked || looked.id !== api.state.id || button.disabled) return;
    button.disabled = true;
    let now;
    try { now = await change(api, address(looked.id), looked.body); } catch (error) { button.disabled = false; say(error); return; }
    api.shut();
    api.draw({ scoreLimits: { ...now, id: looked.id }, message: "AMC signed the limits. It compares the next score with them." });
  },
  async limitsStop(_, __, api) {
    const id = api.state.id, body = { limits: null, tell: false, seen: api.state.scoreLimits.seen };
    try {
      const { fingerprint } = await change(api, address(id), body);
      api.draw({ scoreLimits: { ...await change(api, address(id), { ...body, approve: fingerprint }), id }, message: "AMC does not compare new scores with your limits any more." });
    } catch (error) {
      if (error.status === 401) throw error;
      api.draw({ message: problem(error), scoreLimits: null });
    }
  }
};
