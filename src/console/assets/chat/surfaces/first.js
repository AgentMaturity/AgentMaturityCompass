// The first screen of the pages Assurance and Passport: the question, the answer and the next step of the card beside the
// chat (src/surfaces/read). Everything else of the page stands below it.
import { apiGet, applyRoleGates } from "../../api.js";
import { fill, html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { failed, runStep, RUNS } from "./runs.js";
import { surfaceOf } from "./words.js";

/** Gives the card back, or null. `to`: where a step leads that would lead to this same page. `after`: draws the rest of the page again. */
export async function firstScreen(place, surface, agent, { to = {}, after }) {
  let card, note = "", busy = false;
  const read = async () => { ({ data: { card } } = await apiGet(`/api/v1/surfaces/${surface}?agentId=${encodeURIComponent(agent)}`)); };
  const link = ({ label, page }) => Object.hasOwn(to, label) ? to[label] : page;
  const draw = () => {
    fill(place, html`<section class="card s-first"><p class="s-asks">${surfaceOf(surface).asks}</p><h2 class="s-says is-${card.state}">${card.says}</h2>
      ${card.facts.length > 0 && html`<dl class="s-facts">${card.facts.map(({ label, value }) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`}
      <div class="actions">${card.steps.map((step, at) => step.run ? html`<button type="button" class="btn ${at === 0 ? "go" : ""}" data-first="${step.run}" data-roles="${RUNS[step.run].who.join(",")}" ${busy ? "disabled" : ""}>${step.label}</button>`
        : link(step) && btn(step.label, { to: link(step), go: at === 0 }))}</div>
      <p class="s-note" role="status">${busy ? RUNS[busy].doing : note}</p></section>`);
    for (const button of place.querySelectorAll("[data-first]")) button.addEventListener("click", () => run(button.dataset.first));
    applyRoleGates(place);
  };
  async function run(what) {
    if (busy) return;
    busy = what;
    draw();
    const step = card.steps.find((one) => one.run === what);
    try { note = (await runStep(what, agent, step))?.saved ?? ""; } catch (error) { note = failed(error, what); }
    busy = false;
    await read().catch(() => undefined);
    if (!place.isConnected) return;
    if (note) draw(); else await after();
  }
  try { await read(); } catch { return null; } // the rest of the page says what it knows
  draw();
  return card;
}
