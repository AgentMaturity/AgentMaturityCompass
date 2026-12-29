// The helpers of the last answer: who works, at what, and since when. One can be opened and stopped while the others go on.
// Name, task and steps are words of an AI. They stand here as text and change nothing.
import { apiNativeRequest } from "../api.js";
import { bookmark } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { now } from "./flow.js";
import { act } from "./server.js";
import { agent } from "./taskAddress.js";
import { sentHelpers, turnsOf } from "./turns.js";
import { stepLine } from "./workFacts.js";
import { steps } from "./workView.js";

const LOOK_AGAIN = 4000; // milliseconds; AMC checks the whole record each time, so a slow look also waits longer
const nothing = of => ({ of, list: null, open: false, done: false, steps: new Map(), drawn: "" });
let last = nothing(""), timer = 0, asking = false;

// A finished helper can name a folder only while the current rules keep it open.
const keyOf = (task, can) => `${task.taskId} ${task.revision} ${can?.scope?.digest} ${can?.scope?.ready}`;

const minutes = ({ startedAt, endedAt }) => {
  const n = Math.floor(((endedAt ?? Date.now()) - startedAt) / 60_000);
  return n < 1 ? "under a minute" : n === 1 ? "1 minute" : `${n} minutes`;
};
export function headline(list) {
  const working = list.filter(({ state }) => state === "working").length, n = working || list.length;
  return `${working && working < list.length ? `${working} of ${list.length}` : n} ${n === 1 && list.length === 1 ? "helper" : "helpers"} ${
    working ? working === 1 ? "works" : "work" : list.some(({ note }) => note) ? "ended" : "finished"}`;
}
const stateOf = ({ state, note }) => note?.replace(/\.$/, "") ?? (state === "working" ? "Works now" : "Finished");

function one(helper, opened, canStop) {
  const { id, name, task, lastStep, tokens, thinks, unchecked, state } = helper;
  return html`<li><p><strong><bdi>${name}</bdi></strong> · ${stateOf(helper)} · ${minutes(helper)}</p>
    ${unchecked ? html`<p role="note">${unchecked}</p>` : html`${task && html`<p class="soft"><bdi>${task}</bdi></p>`}
      ${lastStep && html`<p>Last step: <bdi${lastStep.readFolder && html` data-named`}>${stepLine(lastStep)}</bdi></p>`}`}
    <p class="pro">Record ${id}${tokens !== null && ` · ${tokens} tokens`}${thinks && ` · How hard it thinks: ${thinks.toLowerCase()}`}</p>
    <div class="actions">${!unchecked && html`<button type="button" class="c-act" id="open-${id}" data-act="helper-open" data-val="${id}"
      aria-expanded="${String(Boolean(opened))}">${opened ? "Close" : "Open"}<span class="sr"> ${name}</span></button>`}
    ${canStop && state === "working" && html`<button type="button" class="c-act" id="stop-${id}" data-act="helper-stop" data-val="${id}">Stop<span class="sr"> ${name}</span></button>`}</div>
    ${opened && (opened.length ? steps(opened, false, `step-${id}`) : html`<p>${state === "working" ? "No step yet." : "It took no step."}</p>`)}</li>`;
}

const content = canStop => last.list?.length ? html`<details class="c-work"${last.open && html` open`}><summary id="c-helpers-line">${headline(last.list)}</summary>
  <ul>${last.list.map(helper => one(helper, last.steps.get(helper.id), canStop))}</ul></details>` : html``;

/** Stands under the last answer, also while it is written. */
export const helpers = ({ task, readOnly, can }, turn) => task && !task.helperId && !task.terminal && sentHelpers(turn) && html`<div id="c-helpers">${
  last.of === keyOf(task, can) && content(!readOnly)}</div>`;

/** What people write when they want a helper of the AI: a request to use one, or the word of programmers. Helpers of a summer party are
 *  something else, and so is "a helper function". */
const NO_CODE = /(?! (?:function|method|class|module|file|script|library|component|type|text))/, MANY = "(?:(?:an?|one|two|three|four|five|some|several|your|\\d+) )?";
const WANTS = new RegExp([
  `(?:^|[.?!:;,\\n]\\s*|\\b(?:please|and|then|you|you to) )(?:use|start|send(?: out)?|ask|let|work with) ${MANY}(?:new )?helpers?\\b${NO_CODE.source}`,
  `\\b(?:use|start|send|ask|let|with|by)\\b[^.?!\\n]{0,30}\\bsub-?agents?\\b${NO_CODE.source}`
].join("|"), "i");
/** Under an answer to such words, when no helper worked because the AI may use none in this chat. */
export const noHelper = ({ task, readOnly }, turn) => turn.say && task && !readOnly && !task.helperId && !task.terminal && !task.trial && !task.queue && !sentHelpers(turn)
  && task.settings?.["chat.helpers"] !== true && WANTS.test(turn.you) && html`<p class="c-note">${ico("agents", 18)}<span>No helper worked on this. ${task.tools === "workspace"
    ? html`The AI may not use helpers in this chat. ${btn("Look at the switch", { act: "tune", quiet: true })}` : "Helpers need a chat with a folder."}</span></p>`;

/** Draws only this part, and only when something changed. Opened steps, their place and what the person holds stay as they are. */
function show(api) {
  const place = document.getElementById("c-helpers"), next = content(!api.state.readOnly);
  if (!place || last.drawn === String(next)) return;
  const held = place.contains(document.activeElement) && bookmark(document.activeElement);
  const opened = [...place.querySelectorAll("details[id][open]")].map(step => ({ id: step.id, at: step.querySelector("pre")?.scrollTop }));
  fill(place, next);
  last.drawn = String(next);
  for (const { id, at } of opened) {
    const step = document.getElementById(id), text = step?.querySelector("pre");
    step?.setAttribute("open", "");
    if (text && at) text.scrollTop = at;
  }
  if (held) (held() ?? document.getElementById("c-helpers-line"))?.focus({ preventScroll: true });
  watch(place);
}
const watch = place => place.querySelector("details")?.addEventListener("toggle", ({ target }) => { last.open = target.open; });
const address = (task, id = "") => `/api/v1/native-tasks/${task.taskId}/helpers${id && `/${id}`}?agentId=${encodeURIComponent(agent())}`;
const stepsIn = ({ events }) => turnsOf(events, {}).flatMap(turn => turn.steps);

async function look(api) {
  clearTimeout(timer);
  const { task, busy, can } = now(api.state), of = keyOf(task, can), start = performance.now();
  const again = wait => { timer = setTimeout(() => { if (last.of === of && now(api.state).task?.taskId === task.taskId) void look(api); }, wait); };
  if (asking || document.hidden) return again(1000);
  asking = true;
  try {
    const { helpers: list } = await apiNativeRequest(address(task), { signal: AbortSignal.timeout(15_000) });
    if (last.of !== of) return;
    const opened = await Promise.all([...last.steps.keys()].map(async id => [id, stepsIn(await apiNativeRequest(address(task, id), { signal: AbortSignal.timeout(15_000) }))]));
    if (last.of === of) {
      Object.assign(last, { list, done: !busy });
      for (const [id, found] of opened) if (last.steps.has(id)) last.steps.set(id, found); // opened or closed in the meantime
      show(api);
    }
  } catch { /* The record moves while helpers write. The next look has it. */ }
  finally { asking = false; }
  // The AI may send out more helpers later in the same answer. Then the page is drawn again, and that asks again.
  if (last.of === of && busy && (last.list === null || last.list.some(({ state }) => state === "working"))) again(Math.max(LOOK_AGAIN, 10 * (performance.now() - start)));
}

/** Called after every drawing: asks as long as a helper works, and once more when the answer is there. */
export function followHelpers(api) {
  const { task, turns } = now(api.state), place = document.getElementById("c-helpers");
  if (!place || api.me?.thisComputer) return;
  const of = keyOf(task, api.state.can);
  if (last.of !== of) { clearTimeout(timer); last = nothing(of); }
  last.drawn = ""; // the whole page was drawn
  watch(place);
  if (!last.done && turns.length) void look(api);
}

export const helperActs = {
  async "helper-open"(id, _, api) {
    const here = last;
    if (here.steps.has(id)) here.steps.delete(id);
    else here.steps.set(id, stepsIn(await apiNativeRequest(address(api.state.chat.task, id), { signal: AbortSignal.timeout(15_000) })));
    if (here === last) show(api);
  },
  async "helper-stop"(id, _, api) {
    const name = last.list?.find(helper => helper.id === id)?.name;
    await act(api.state.chat.task, `helpers/${id}/stop`);
    api.toast(`Stopped ${name}. The others and the answer go on.`);
    await look(api);
  }
};
