// "Everything AMC does by itself", for people who work in Pro: the plans of Studio, the tests by plan and the online tests.
import { lastWords, soon } from "../agentPage/nightTests.js";
import { moment } from "../chat/turns.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";

const STUDIO = {
  forecast: ["Forecasts", "Works out where the scores are heading."],
  prompt: ["Instructions of the agents", "Makes the signed instructions again from the newest scores and rules."],
  assurance: ["Attack tests of the workspace", "Tests the agents and signs a certificate."],
  audit: ["Papers for an audit", "Collects the signed papers again."],
  value: ["Value", "Adds up what the agents brought and what they cost."]
};
const STATES = { on: "On", paused: "Paused", over: "Finished", damaged: "Damaged" };
const RESULTS = { OK: "It worked.", ERROR: "It did not work", SKIPPED: "It was skipped" };

const row = (state, name, about, words, actions) => html`<li><div><strong>${name}</strong>${about && html` <span class="soft">${about}</span>`}${words.filter(Boolean).map(text => html`<p>${text}</p>`)}</div>
  <span class="p-state" data-state="${state === "damaged" ? "look" : state}">${STATES[state]}</span>${actions}</li>`;
const times = ({ last, next }, result) => [last && `Last time ${moment(last)}. ${result}`, next && `Next time ${soon(next)}.`];
const broken = "AMC cannot read this plan, or its signature does not fit. Type amc doctor in a terminal in this folder.";

function studioRow(free) {
  return ({ id, state, result, words, ...plan }) => {
    const [name, about] = STUDIO[id], named = verb => html`${verb}<span class="sr">: ${name}</span>`;
    return row(state, name, about, state === "damaged" ? [broken] : times(plan, result === "OK" || !RESULTS[result] ? RESULTS[result] ?? "" : `${RESULTS[result]}${words ? `: ${words}` : ""}.`),
      free && state !== "damaged" && btn(named(state === "on" ? "Pause" : "Go on"), { act: state === "on" ? "p-own-pause" : "p-own-go", val: id }));
  };
}

const testRow = free => ({ agentId, name = agentId, on, last, next, waits }) => row(on ? "on" : "paused", `Tests of ${name}`, "", [waits ?? (next && `Next time ${soon(next)}.`), last && lastWords(last)],
  html`<div class="actions">${free && on && btn(html`Pause<span class="sr">: tests of ${name}</span>`, { act: "p-tests-pause", val: agentId })}
    ${btn(html`Open<span class="sr"> the page of ${name}</span>`, { to: `./agent?agent=${encodeURIComponent(agentId)}#agentNight` })}</div>`);

export function allView(s) {
  const all = s.all;
  if (!all) return html`<section class="pro p-all"><h2>Everything AMC does by itself</h2><p>AMC could not read this list. Open the page again.</p></section>`;
  const free = !s.readOnly;
  return html`<section class="pro p-all"><h2>Everything AMC does by itself</h2><p>Beside the questions above. AMC looks at these plans once a minute while it runs.</p>
    <ul class="p-own">${all.tests.damaged && row("damaged", "Tests by plan", "", [broken], "")}${all.tests.plans.map(testRow(free))}${all.studio.map(studioRow(free))}
      ${all.online.map(({ id, state, words, ...plan }) => row(state, "Online tests", id.slice(0, 12), state === "damaged" ? [broken] : [...times(plan, ""), words], ""))}</ul>
    ${all.online.length > 0 && cmd("amc eval online schedule --help", "Online tests are changed in a terminal")}
    ${all.tests.plans.length === 0 && html`<p>AMC can also score and test an agent every night. Open its page and look for Tests by plan.</p>`}</section>`;
}
