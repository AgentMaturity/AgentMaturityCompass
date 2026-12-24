// Tests by plan: AMC scores and tests an agent by itself, every night or after a change. An owner signs the plan here.
import { moment } from "../chat/turns.js";
import { owner } from "../home/facts.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { change, get, problem } from "../mine/common.js";
import { scoreUrl, selected } from "./facts.js";

const address = id => `agents/${encodeURIComponent(id)}/tests-plan`;
const KINDS = { score: "Only the score", short: "The score and three attack tests", all: "The score and all attack tests" };
const RESULTS = { running: "The tests run now.", passed: "Passed.", failed: "Failed.", unfinished: "Did not end.", stopped: "Stopped." };
const zoneHere = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;
const sentence = words => words[0].toUpperCase() + words.slice(1);

/** A time that is still to come. */
export const soon = time => moment(time).replace(/^at /, "today at ");
/** What came out last, in one line. Also for the list of the page Schedules. */
export const lastWords = last => last.result === "running" ? RESULTS.running
  : `Last time, ${moment(last.at ?? last.startedTs)}: ${RESULTS[last.result]}${last.words ? ` ${last.words}` : ""}`;

export function planWords({ hour, afterChange, tests }) {
  const night = hour && `every day at ${hour.time}${hour.timeZone === zoneHere() ? "" : ` (${hour.timeZone})`}`;
  return `${sentence([night, afterChange && "after a change"].filter(Boolean).join(" and "))}. ${KINDS[tests]}.`;
}

function state({ damaged, plan, last, missing }) {
  if (damaged) return html`<p><strong>No tests start by plan.</strong> The signature on the file of these plans does not fit. Type <code>amc doctor</code> in a terminal in this folder.</p>`;
  if (!plan) return missing ? html`<p>${missing} Then AMC can do it for you.</p>` : html`<p>AMC can score and test this agent every night or after a change. A failure stands on Home.</p>`;
  return html`<p><strong>${plan.on ? "On" : "Paused"}</strong> · ${planWords(plan)}</p>
    ${plan.waits ? html`<p>${plan.waits}</p>` : plan.next && html`<p>Next time ${soon(plan.next)}.</p>`}
    ${last && html`<p>${lastWords(last)}</p>`}`;
}

export function nightTests(s, a) {
  if (!owner(s.me) || !a.registered || a.watched || s.offline) return "";
  const t = s.nightTests?.id === a.agentId ? s.nightTests : null, plan = t?.plan;
  return html`<section id="agentNight"><h2>Tests by plan</h2>${!t ? html`<p>One moment.</p>` : t.failure ? html`<p>${t.failure}</p>` : state(t)}
    ${t && !t.failure && !t.damaged && html`<div class="actions">
      ${t.missing ? btn("Open the score", { to: scoreUrl(a.agentId) }) : btn(plan ? "Change the plan" : "Let AMC test it", { act: "nightOpen" })}
      ${plan?.on && btn("Pause the tests", { act: "nightPause" })}</div>`}</section>`;
}

/** Reads the plan once for each agent, after the page stands. */
export async function loadNightTests(api) {
  const { id, me, nightTests: had, offline } = api.state, a = selected(api.state);
  if (had?.id === id || offline || !owner(me ?? api.me) || !a?.registered || a.watched) return;
  api.set({ nightTests: { id, failure: "One moment." } });
  let data;
  try { data = await get(address(id)); } catch (error) {
    if (error.status === 401) throw error;
    data = { failure: problem(error) };
  }
  if (api.state.id === id) api.draw({ nightTests: { ...data, id } });
}

const tick = (name, words, on, help) => html`<label class="a-tick"><input type="checkbox" name="${name}"${on && html` checked`}><span>${words}${help && html`<small>${help}</small>`}</span></label>`;

function form({ plan }, model) {
  const hour = plan?.hour, tests = plan?.tests ?? "score";
  return html`<form data-act="nightSave" id="nightForm" autocomplete="off">
    ${tick("night", "Every day at", !plan || !!hour)}<input name="time" type="time" value="${hour?.time ?? "02:00"}" aria-label="At what time" required>
    ${tick("afterChange", "After a change", plan?.afterChange, "When its AI connection, its tools, its rules or its instructions changed.")}
    <label for="nightTests">Which tests</label><select id="nightTests" name="tests">${Object.entries(KINDS).map(([value, words]) => html`<option value="${value}"${value === tests && html` selected`}>${words}</option>`)}</select>
    <p id="nightCost" role="status"></p>
    <div data-ai><label for="nightModel">Name of the AI model</label><input id="nightModel" name="model" value="${plan?.model ?? model ?? ""}" spellcheck="false" maxlength="200" required aria-describedby="nightModelHelp">
      <small id="nightModelHelp">The one that this agent works with, for example gpt-5.4-mini.</small></div>
    <div class="pro"><label for="nightZone">Clock of this place</label><input id="nightZone" name="timeZone" value="${hour?.timeZone ?? zoneHere()}" required spellcheck="false"></div>
    <label for="nightWord">Your password</label><input id="nightWord" name="password" type="password" autocomplete="current-password" required maxlength="1024">
    <p id="nightProblem" role="alert"></p><button class="btn go" type="submit">Sign and switch on</button></form>`;
}

/** Only the fields that count can be filled in, and the cost stands there before anybody signs. */
function follow(sent) {
  const look = () => {
    const asks = sent.elements.tests.value !== "score", ai = sent.querySelector("[data-ai]");
    sent.elements.time.disabled = !sent.elements.night.checked;
    ai.hidden = sent.elements.model.disabled = !asks;
    fill(document.getElementById("nightCost"), asks ? html`<strong>Tests ask the AI and can cost money.</strong>${sent.elements.tests.value === "all" && html` All of them ask many questions and can take an hour.`}`
      : html`The score reads the records of this agent. It asks no AI.`);
  };
  look();
  sent.addEventListener("change", look);
}

const saved = (api, id, data, message) => api.draw({ nightTests: { ...data, id }, message });

export const nightActs = {
  async nightOpen(_, __, api) {
    const id = api.state.id, a = selected(api.state);
    let data;
    try { data = await get(address(id)); } catch (error) { api.draw({ message: problem(error) }); return; }
    if (api.state.id !== id) return;
    api.set({ nightTests: { ...data, id } });
    api.ask(`Test ${a.name} by plan`, "AMC has to run at that time. If it did not, it tests once when it runs again.", form(data, a.lastModel));
    follow(document.getElementById("nightForm"));
  },
  async nightSave(_, sent, api) {
    const data = new FormData(sent), id = api.state.id, button = sent.querySelector("[type=submit]"), { seen } = api.state.nightTests, tests = data.get("tests");
    if (button.disabled) return;
    button.disabled = true;
    const body = { what: "save", seen, time: data.has("night") ? data.get("time") : null, timeZone: data.get("timeZone").trim(), afterChange: data.has("afterChange"), tests,
      model: tests === "score" ? null : data.get("model"), password: data.get("password") };
    sent.elements.password.value = "";
    let now;
    try { now = await change(api, address(id), body); } catch (error) {
      button.disabled = false;
      if (error.status === 401) throw error;
      fill(document.getElementById("nightProblem"), html`${problem(error)}`);
      return;
    }
    api.shut();
    saved(api, id, now, "AMC signed the plan and switched it on.");
  },
  async nightPause(_, __, api) {
    const id = api.state.id;
    try { saved(api, id, await change(api, address(id), { what: "pause", seen: api.state.nightTests.seen }), "Paused. Tests that run now go on to their end."); } catch (error) {
      if (error.status === 401) throw error;
      api.draw({ message: problem(error), nightTests: null });
    }
  }
};
