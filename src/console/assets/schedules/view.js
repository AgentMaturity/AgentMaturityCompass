import { moment } from "../chat/turns.js";
import { keyOffer } from "../folders/key.js";
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { back, facts, group, lede } from "../look/parts/facts.js";
import { notice, unavailable } from "../mine/common.js";
import { known } from "../chat/ais.js";
import { agentName } from "../chat/taskAddress.js";
import { allView } from "./all.js";
import { aiName, costWords, dayWords, every, filesWords, HOURS, KINDS, WEEKDAYS, whenWords } from "./facts.js";

const STATES = { on: "On", paused: "Paused", asking: "Asking now", over: "Finished", failed: "Stopped", look: "Look at it" };
/** Before the first plan of a folder: what is needed, in order. The question of the person waits on the same page. */
const firstSteps = ({ form: { fields } }) => html`${lede("Three steps to the first plan.", "Later plans need only the last.", "Nobody is there when a plan asks. So AMC checks the record of each answer with a key that you confirmed.")}
  <section class="pane p-off"><ol class="p-steps"><li><strong>Confirm the key of this folder.</strong> It takes your password.${keyOffer({ go: true })}</li>
    <li><strong>Copy one file to a safe place.</strong> AMC shows where it is. You need it again in a year.</li>
    <li><strong>Choose the times and sign.</strong> The form opens here by itself.</li></ol></section>
  ${fields.question && html`<section class="p-know"><h2>Your question waits here</h2><p>${fields.question}</p></section>`}`;
/** The agent that a plan asks, where it is not AMC's own. */
const asks = (s, id) => id !== "default" && agentName(id, s.agents);

const RESULTS = { asking: "It answers now", answered: "Answered", stopped: "Stopped", failed: "No answer" };
const write = "./schedules?new=1";

const KEY = / In a terminal in this folder, type amc trust pin-monitor\.$/; // the end of the sentence in src/studio/planAdmission.ts
/** A reason of AMC, and its command as something to copy when it names one. The page does the step itself where it can. */
function reason(words) {
  if (KEY.test(words)) return html`<p class="p-why">${words.replace(KEY, "")}</p>${keyOffer({ go: true })}`;
  const [, command] = /type (amc [a-z -]+)\.$/.exec(words) ?? [];
  return html`<p class="p-why">${words}</p>${command && cmd(command, null)}`;
}

function closed(s) {
  if (s.denied) return html`${lede("Schedules", "An owner with an account sets this up.", "AMC then asks an AI at set times, and each answer becomes a chat.")}
    <div class="actions" data-lamp>${btn("Open Chat", { to: "./chat", go: true })}</div>`;
  return unavailable(s, "Schedules");
}

const chatOf = (plan, taskId) => "./chat?" + new URLSearchParams({ agent: plan.agentId, chat: taskId });
const runRow = plan => run => html`<li><span>${moment(run.at).replace(/^(?:at|on) /, "")}</span><span>${RESULTS[run.result]}</span>
  ${run.taskId ? html`<a class="link" href="${chatOf(plan, run.taskId)}">Open the chat<span class="sr"> from ${moment(run.at).replace(/^(?:at|on) /, "")}</span></a>` : html`<span class="soft">Another owner’s chat</span>`}</li>`;

function told(plan) {
  if (plan.state === "on" && !plan.why) return plan.next === null ? "No time is left before its last day." : `Next time: ${moment(plan.next).replace(/^at /, "today at ")}.`;
  if (plan.state === "asking") return "AMC asked, and the answer comes soon.";
  if (plan.state === "paused") return "It asks nothing until you press Go on. If a time passed meanwhile, it then asks once.";
  if (plan.state === "over") return plan.editable ? "It asked for the last time. Change it if you want it to go on." : "It asked for the last time.";
  if (plan.state === "failed") return "It got no answer three times in a row, so AMC stopped it. Open the last chat to see why, then press Try again.";
  return "";
}

function bounds({ runs, when, times, until, timeZone, state }) {
  const last = dayWords(until, timeZone ?? undefined);
  if (!runs) return "AMC could not read what this plan did so far.";
  if (when.kind === "once") return state === "over" ? "" : `If AMC does not run at that time, it asks later, until ${last}.`;
  return `Asked ${runs.length} of ${times} times. Last day: ${last}.`;
}

function card(s, plan) {
  const { id, state, runs } = plan, named = words => html`${words}<span class="sr">: ${plan.question.slice(0, 80)}</span>`, free = !s.readOnly && !s.off, ai = known(plan);
  return html`<li class="pane p-plan" id="plan-${id}"><div class="p-top"><h2>${plan.question}</h2><span class="p-state" data-state="${state}">${STATES[state]}</span></div>
    <p class="p-when"><strong>${whenWords(plan)}</strong> <span>${[asks(s, plan.agentId), aiName(ai)].filter(Boolean).join(" · ")}</span></p>
    ${plan.why ? !s.off && reason(plan.why) : html`<p>${told(plan)}</p>`}
    <p class="soft">${bounds(plan)}${plan.reads && " It may read the files of this folder."}</p>
    ${runs?.length > 0 && html`<ul class="p-runs">${runs.slice(0, 3).map(runRow(plan))}</ul>
      ${runs.length > 3 && group(`runs-${id}`, `${runs.length - 3} more`, html`<ul class="p-runs">${runs.slice(3).map(runRow(plan))}</ul>`)}`}
    ${!s.readOnly && html`<div class="actions">
      ${(state === "on" || state === "asking") && btn(named("Pause"), { act: "p-pause", val: id })}
      ${free && state === "paused" && btn(named("Go on"), { act: "p-go", val: id })}
      ${free && state === "on" && btn(named("Start now"), { act: "p-start", val: id })}
      ${free && state === "failed" && btn(named("Try again"), { act: "p-start", val: id })}
      ${free && state !== "asking" && plan.editable && btn(named(state === "look" ? "Look at its times" : "Change"), { to: `./schedules?change=${encodeURIComponent(id)}` })}
      ${state !== "asking" && btn(named("Remove"), { act: "p-out", val: id, quiet: true })}</div>`}
    ${!plan.editable && html`<p class="soft">This plan was made in a terminal. Change it there.</p>`}
    <div class="pro">${facts([["Agent", plan.agentId], ["Clock of", plan.timeZone ?? "No clock, it counts the hours"], ["Longest answer", `${plan.maxTokens} tokens`], ...plan.reads ? [["Steps for one answer", `${plan.reads.maxSteps} at most`]] : [], ["Fingerprint", html`<code>${plan.fingerprint}</code>`]])}
      ${group(`signed-${id}`, "The signed text", html`<pre tabindex="0" aria-label="The signed text"><code>${plan.signed}</code></pre>`)}</div></li>`;
}

export function listView(s) {
  const shut = closed(s);
  if (shut) return shut;
  const some = s.plans.length > 0, able = !s.readOnly && !s.off;
  return html`${back("./settings#helpers", "Helpers and schedules")}${notice(s)}
    ${lede("Schedules", some ? "What AMC asks by itself." : "Let AMC ask an AI every morning.", "You write a question and choose the times. Each answer waits for you as a chat.")}
    ${s.off && html`<section class="pane p-off" role="status"><h2>No plan runs here now.</h2>${reason(s.off)}</section>`}
    ${able && html`<div class="actions" data-lamp>${btn("Plan a question", { to: write, go: true, icon: "plus" })}</div>`}
    ${some && html`<ul class="p-plans">${[...s.plans].sort((a, b) => Number(a.state === "over") - Number(b.state === "over")).map(plan => card(s, plan))}</ul>`}
    <section class="p-know"><h2>Good to know</h2><ul class="points">
      <li>AMC must be running at that time. If it was not, it asks once, as soon as it runs again. More missed times are skipped.</li>
      <li>Each run sends the question to the company of the AI and can cost money. An AI on this computer costs nothing.</li>
      <li>Each result is a chat and stays as long as your other chats.</li>
      <li>A plan opens files of this folder only when you allow it. It never changes one, runs no commands and uses no web.</li></ul>
      ${cmd("amc native-schedule list", "The same plans in the terminal")}</section>
    ${allView(s)}`;
}

/* ---- the form ---- */

const field = (id, label, control, help) => html`<div class="p-field"><label for="${id}">${label}</label>${control}${help && html`<small id="${id}-help">${help}</small>`}</div>`;
const option = chosen => ([value, words]) => html`<option value="${value}"${String(value) === String(chosen) && html` selected`}>${words}</option>`;

export const aiOptions = ais => ais.map((ai, at) => option(0)([at, aiName(ai)]));

export function formView(s) {
  const shut = closed(s);
  if (shut) return shut;
  const { files } = s, { fields: f, ais } = s.form, here = back(s.form.from ?? "./schedules", s.form.from ? "Back to the chat" : "Schedules");
  if (!s.readOnly && s.off && KEY.test(s.off)) return html`${here}${firstSteps(s)}`;
  if (s.readOnly || s.off) return html`${here}${lede("Schedules", "No plan can be signed here now.")}${s.off ? reason(s.off) : notice(s)}`;
  if (ais.length === 0) return html`${here}${lede("First choose an AI.", "It has to answer while nobody is here.", "That works with a key of a company, or with an AI that runs on this computer.")}
    <div class="actions" data-lamp>${btn("Choose an AI", { act: "p-other", go: true })}</div><p id="p-problem" role="alert"></p>`;
  return html`${here}${lede(f.id ? "Change this plan." : "Plan a question.", "AMC asks it at the times you choose.")}
    <form class="pane p-form" data-act="p-save" data-lamp autocomplete="off">
      ${s.form.missing && html`<p>AMC could not open that question. Write it here.</p>`}
      ${asks(s, f.agentId) && html`<p>This plan asks your agent <strong>${asks(s, f.agentId)}</strong>.</p>`}
      ${field("p-question", "What should AMC ask?", html`<textarea id="p-question" name="question" rows="4" required aria-describedby="p-question-help" placeholder="For example: Give me three ideas for a quick lunch.">${f.question}</textarea>`,
        "The AI sees these words and not your other chats. It opens files only when you allow it here.")}
      ${field("p-ai", "Which AI answers?", html`<select id="p-ai" name="ai" aria-describedby="p-cost">${aiOptions(ais)}</select>`)}
      <p id="p-cost" role="status">${costWords(ais[0])}</p>
      ${btn("Choose another AI", { act: "p-other", icon: "plus" })}
      ${files.why ? html`<p class="soft">${files.why}</p>` : html`<label class="p-tick"><input id="p-folder" name="folder" type="checkbox" value="1"${f.folder && html` checked`} aria-describedby="p-folder-help"><span>May read the files of this folder</span></label>
      <p id="p-folder-help">${filesWords(files.folder, f.maxSteps ?? files.usualSteps)}</p>`}
      <fieldset class="p-kinds"><legend>When?</legend>${[...KINDS, ...(f.kind === "own" ? [["own", whenWords({ when: { kind: "days", days: f.days, hour: 0, minute: 0 }, timeZone: null }).replace(/ at .*/, "")]] : [])].map(([value, words]) =>
        html`<label class="pill"><input type="radio" name="kind" value="${value}"${value === f.kind && html` checked`}><span>${words}</span></label>`)}</fieldset>
      <div class="p-row">
        <fieldset data-for="once">${field("p-day", "Day", html`<input id="p-day" name="day" type="date" value="${f.day}" required>`)}</fieldset>
        <fieldset data-for="week">${field("p-weekday", "Day of the week", html`<select id="p-weekday" name="weekday">${WEEKDAYS.map(option(f.weekday))}</select>`)}</fieldset>
        <fieldset data-for="hours">${field("p-hours", "How often", html`<select id="p-hours" name="hours">${[...new Set([...HOURS, f.hours])].sort((a, b) => a - b).map(n => option(f.hours)([n, every(n, "hour")]))}</select>`, "The first question goes out right away.")}</fieldset>
        <fieldset data-for="once every-day working week own">${field("p-time", "Time", html`<input id="p-time" name="time" type="time" value="${f.time}" required>`)}</fieldset></div>
      <div class="p-row"><fieldset data-for="every-day working week hours own">
        ${field("p-until", "Last day", html`<input id="p-until" name="until" type="date" value="${f.until}" required>`)}
        ${field("p-times", "How many times at most", html`<input id="p-times" name="times" type="number" min="1" max="${s.mostTimes}" value="${f.times}" required aria-describedby="p-times-help">`, `${s.mostTimes} is the most. Then AMC asks you whether to go on.`)}</fieldset></div>
      <div class="pro p-row"><fieldset>
        ${field("p-length", "Longest answer, in tokens", html`<input id="p-length" name="maxTokens" type="number" min="1" max="${s.mostTokens}" value="${f.maxTokens ?? ""}" aria-describedby="p-length-help">`, "Empty: as long as in a chat.")}
        ${!files.why && field("p-steps", "Steps for one answer that reads files", html`<input id="p-steps" name="maxSteps" type="number" min="2" max="${files.mostSteps}" value="${f.maxSteps ?? ""}" aria-describedby="p-steps-help">`, `One step is one request to the AI. Empty: ${files.usualSteps}.`)}
        ${field("p-zone", "Clock of this place", html`<input id="p-zone" name="timeZone" value="${f.timeZone}" required spellcheck="false" aria-describedby="p-zone-help">`, "Written like Europe/Berlin.")}
        ${field("p-agent", "Agent", html`<input id="p-agent" name="agentId" value="${f.agentId}" required spellcheck="false" aria-describedby="p-agent-help">`, "Its limits count for this plan.")}</fieldset></div>
      ${f.id && html`<p>A changed plan begins a new list of answers. The chats that it made stay.</p>`}
      <p id="p-sum" role="status"></p><p id="p-problem" role="alert"></p>
      <div class="actions"><button type="submit" class="btn go">Look at it and sign</button>${btn("Not now", { to: s.form.from ?? "./schedules", quiet: true })}</div></form>`;
}

export function password(title, words, what, label) {
  return html`<h2 tabindex="-1">${title}</h2>${words.map(text => html`<p>${text}</p>`)}
    <form class="p-sign" data-act="p-sign" data-val="${what}"><label for="p-word">Your password</label>
      <input id="p-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
      <p id="p-wrong" role="alert"></p>
      <div class="actions"><button type="submit" class="btn go">${label}</button>${btn("Not now", { act: "amc-shut" })}</div></form>`;
}
