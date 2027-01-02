// The name of an agent, and how long its notes last. An owner changes both here; they stand in the signed file of the agent.
import { owner } from "../home/facts.js";
import { refresh } from "../home/read.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { change, get, problem } from "../mine/common.js";
import { selected } from "./facts.js";

const address = id => `agents/${encodeURIComponent(id)}/details`;

/** An agent that came from a plan has the name of its plan. Of that one only the days can change. */
export const details = (s, a) => owner(s.me) && a.registered && !a.watched && !s.offline && html`<section id="agentDetails"${a.project && html` class="pro"`}>
  <h2>${a.project ? "Its notes" : "Its name"}</h2><p>${a.project ? "The name comes from its plan." : html`People see it as <bdi>${a.name}</bdi>. Old records stay with the agent when it gets another name.`}</p>
  <div class="actions">${btn(a.project ? "Change how long notes last" : "Change its name", { act: "detailsOpen" })}</div></section>`;

const days = (id, label, value) => html`<label for="${id}">${label}</label><input id="${id}" name="${id}" type="number" inputmode="numeric" min="1" max="3650" step="1" value="${value}">`;
const form = (a, data) => html`<form data-act="detailsSave" id="detailsForm">
  ${a.project ? html`<input type="hidden" name="agentName" value="${data.name}">` : html`<label for="agentName">Name</label>
    <input id="agentName" name="agentName" value="${data.name}" autocomplete="off" spellcheck="false" aria-describedby="detailsProblem">`}
  <div class="pro">${days("notesEnd", "Notes end after days", data.endDays)}${days("notesReview", "A person looks again after days", data.reviewDays)}
    <p class="tiny">Notes are the lessons that AMC keeps from its runs. The numbers count for new notes only.</p></div>
  <p id="detailsProblem" role="alert"></p><button class="btn go" type="submit">Save</button></form>`;

let seen = null; // what the open form was made from
export const detailsActs = {
  async detailsOpen(_, __, api) {
    const id = api.state.id, a = selected(api.state);
    try { seen = { id, ...await get(address(id)) }; } catch (error) { api.draw({ message: problem(error) }); return; }
    if (api.state.id === id) api.ask(a.project ? `The notes of ${a.name}` : "Another name for this agent", a.project ? "How long do its notes last?" : "People see this name on every page. Its records keep the inner name.", form(a, seen));
  },
  async detailsSave(_, sent, api) {
    const data = new FormData(sent), id = api.state.id, button = sent.querySelector("[type=submit]"), number = key => data.get(key) === "" ? 0 : Number(data.get(key));
    if (!seen || seen.id !== id || button.disabled) return;
    button.disabled = true;
    try { await change(api, address(id), { name: data.get("agentName"), endDays: number("notesEnd"), reviewDays: number("notesReview"), seen: seen.seen }); } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      fill(document.getElementById("detailsProblem"), html`${problem(error)}`);
      return;
    }
    api.shut();
    api.draw({ message: "Saved. AMC signed the change." });
    await refresh(api, ["inventory", "config"]);
  }
};
