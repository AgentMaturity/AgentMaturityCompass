// The commands of this chat that run on in the background, such as a test server: which one, since when, the end of what it
// printed, and a Stop of its own. The chat and its answer go on. Command and output are words of a program: text, never HTML.
import { apiNativeRequest } from "../api.js";
import { bookmark } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { now } from "./flow.js";
import { agent } from "./taskAddress.js";

const LOOK_AGAIN = 3000; // milliseconds
const nothing = (of) => ({ of, list: [], open: false, shown: new Set(), drawn: "", asking: false });
let last = nothing(""), timer = 0;

export function forgetBackground() { clearTimeout(timer); last = nothing(""); }

const OPEN = new Set(["idle", "running"]); // otherwise nothing of the chat runs
/** Only a chat whose AI started such a command asks for the list. */
const started = ({ turns }) => turns.some(({ steps }) => steps.some(({ text }) => text.split(" ")[0] === "job_start"));
export const backgroundPlace = (view) => view.task && !view.task.helperId && !view.task.terminal && OPEN.has(view.task.state) && started(view)
  && html`<div id="c-background">${last.of === view.task.taskId && content(!view.readOnly)}</div>`;

const minutes = ({ startedAt, endedAt }) => {
  const n = Math.floor(((endedAt ?? Date.now()) - startedAt) / 60_000);
  return n < 1 ? "under a minute" : n === 1 ? "1 minute" : `${n} minutes`;
};
const ENDED = { done: "Finished", failed: "Ended with an error", stopped: "Stopped" };
const stateOf = ({ state, ended }) => state === "asks" ? "Waits for your yes" : state === "runs" ? "Runs now" : ENDED[ended];
function headline(list) {
  const running = list.filter(({ state }) => state === "runs").length, asking = list.filter(({ state }) => state === "asks").length;
  if (running) return `${running} ${running === 1 ? "command runs" : "commands run"} in the background`;
  if (asking) return `${asking} ${asking === 1 ? "command waits" : "commands wait"} for your yes`;
  return list.length === 1 ? "The command in the background ended" : "All commands in the background ended";
}

function one(it, at, canStop) {
  const { id, command, state, output, cut } = it, shown = last.shown.has(id);
  return html`<li><p><code><bdi>${command}</bdi></code></p><p class="soft">${stateOf(it)} · ${minutes(it)}</p>
    <div class="actions"><button type="button" class="c-act" id="c-bg-open-${at}" data-act="background-open" data-val="${id}" aria-expanded="${String(shown)}">${shown ? "Hide what it printed" : "Show what it printed"}<span class="sr"> ${command}</span></button>
    ${canStop && state === "runs" && html`<button type="button" class="c-act" id="c-bg-stop-${at}" data-act="background-stop" data-val="${id}">Stop<span class="sr"> ${command}</span></button>`}</div>
    ${shown && html`${cut && html`<p class="soft">This is the end of it. There was more.</p>`}<pre tabindex="0" aria-label="What the command printed">${output || "Nothing yet."}</pre>`}</li>`;
}
const content = (canStop) => last.list.length > 0 && html`<details class="c-work"${last.open && html` open`}><summary id="c-background-line">${headline(last.list)}</summary>
  <ul>${last.list.map((it, at) => one(it, at, canStop))}</ul></details>`;

const watch = (place) => place.querySelector("details")?.addEventListener("toggle", ({ target }) => { last.open = target.open; });
/** Draws only this part, and only when something changed. An output that stands at its end stays there. */
function show(api) {
  const place = document.getElementById("c-background"), next = content(!api.state.readOnly) || html``;
  if (!place || last.drawn === String(next)) return;
  const held = place.contains(document.activeElement) && bookmark(document.activeElement);
  const places = [...place.querySelectorAll("pre")].map((pre) => pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4 ? null : pre.scrollTop);
  fill(place, next);
  last.drawn = String(next);
  for (const [at, pre] of [...place.querySelectorAll("pre")].entries()) pre.scrollTop = places[at] ?? pre.scrollHeight;
  if (held) (held() ?? document.getElementById("c-background-line"))?.focus({ preventScroll: true });
  watch(place);
}

const address = (task, stop = "") => `/api/v1/native-tasks/${task.taskId}/background${stop}?agentId=${encodeURIComponent(agent())}`;
async function look(api) {
  clearTimeout(timer);
  const { task } = now(api.state), mine = last, before = mine.list;
  const again = () => { timer = setTimeout(() => { if (last === mine && document.getElementById("c-background")) void look(api); }, LOOK_AGAIN); };
  if (mine.asking || document.hidden) return again();
  mine.asking = true;
  let busy = true;
  try {
    const { commands } = await apiNativeRequest(address(task), { signal: AbortSignal.timeout(15_000) });
    if (last === mine && mine.list === before) {
      last.list = commands;
      show(api);
    }
    busy = now(api.state).busy || commands.some(({ state }) => state !== "ended");
  } catch { /* The chat opens or closes just now. The next look has it. */ }
  finally { mine.asking = false; }
  if (last === mine && busy) again();
}

/** Called after every drawing. */
export function followBackground(api) {
  const { task } = now(api.state), place = document.getElementById("c-background");
  if (!place || !task || api.me?.thisComputer || api.state.signedOut) return forgetBackground();
  if (last.of !== task.taskId) last = nothing(task.taskId);
  last.drawn = null;
  watch(place);
  void look(api);
}

export const backgroundActs = {
  "background-open"(id, _, api) {
    if (!last.shown.delete(id)) last.shown.add(id);
    show(api);
  },
  async "background-stop"(id, _, api) {
    const mine = last, task = api.state.chat?.task;
    if (!task || mine.of !== task.taskId || api.state.signedOut) return;
    const { commands } = await apiNativeRequest(address(task, "/stop"), { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(15_000), body: { command: id } });
    if (last !== mine || api.state.chat?.task.taskId !== mine.of || api.state.signedOut) return;
    last.list = commands;
    show(api);
    api.toast("The command is stopped. The chat goes on.");
  }
};
