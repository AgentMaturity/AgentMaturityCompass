// The commands of this chat that run on in the background, such as a test server: which one, since when, the end of what it
// printed, and a Stop of its own. The chat and its answer go on. When one ends by itself, the person hears it as they hear of
// an answer (look/notices.js), and one press lets the AI look at it. Command and output are words of a program: text, never HTML.
import { apiNativeRequest } from "../api.js";
import { bookmark, say } from "../look/boxes.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { givenName } from "../look/noted.js";
import { ask } from "./ask.js";
import { now } from "./flow.js";
import { agent, chatLocation } from "./taskAddress.js";
import { serverClosed } from "./workFacts.js";
import { noServers } from "./workView.js";

const LOOK_AGAIN = 3000, HIDDEN_AGAIN = 30_000; // milliseconds
/** What the press sends. The words stand in the chat. The AI has the list of its commands and reads what they printed itself. */
const LOOK_AT_IT = "A command in the background has ended. Look at what it printed. Tell me whether it worked, and what to do next.";
/** `gaveWay`: the commands that ran until AMC ended the chat for another one, or null. */
const nothing = (of) => ({ of, list: [], gaveWay: null, open: false, shown: new Set(), drawn: "", asking: false, asked: 0 });
let last = nothing(""), timer = 0;

export function forgetBackground() { clearTimeout(timer); last = nothing(""); }

const OPEN = new Set(["idle", "running", "released"]); // AMC still knows what became of the commands of a chat that rests
/** Only a chat whose AI started such a command asks for the list. */
const started = ({ turns }) => turns.some(({ steps }) => steps.some(({ text }) => text.split(" ")[0] === "job_start"));
export const backgroundPlace = (view) => view.task && !view.task.helperId && !view.task.terminal && OPEN.has(view.task.state) && started(view)
  && html`<div id="c-background">${last.of === view.task.taskId && content(view)}</div>`;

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
    ${shown && html`${cut && html`<p class="soft">This is the end of it. There was more.</p>`}<pre tabindex="0" aria-label="What the command printed">${output || (state === "ended" ? "Nothing to show." : "Nothing yet.")}</pre>`}${serverClosed(output) && noServers}</li>`;
}
/** What a person reads when they come back to a chat whose place another chat took. */
const lost = (names) => names?.length > 0 && html`<p class="c-note">${ico("stopped", 18)}<span>AMC ended this chat for another one. ${names.length === 1 ? "Its command" : "Its commands"} ${
  names.map((name, at) => html`${at > 0 && (at === names.length - 1 ? " and " : ", ")}<code><bdi>${name}</bdi></code>`)} stopped with it. Ask the AI to start ${names.length === 1 ? "it" : "them"} again if you need ${names.length === 1 ? "it" : "them"}.</span></p>`;
/** Those that ended by themselves after the last words of the AI: an answer can still wait for its checks then. What a person or the
 *  AI stopped is known, and while the AI writes, its answer comes. */
const news = ({ task, turns, busy }) => busy ? [] : last.list.filter(({ ended, endedAt }) => (ended === "done" || ended === "failed") && endedAt > (turns.at(-1)?.at ?? task.updatedAt));
const content = (view) => last.list.length > 0 && html`${lost(last.gaveWay)}<details class="c-work"${last.open && html` open`}><summary id="c-background-line">${headline(last.list)}</summary>
  <ul>${last.list.map((it, at) => one(it, at, !view.readOnly))}</ul></details>${!view.readOnly && view.task.state !== "released" && news(view).length > 0 && html`<div class="actions">${btn("Let the AI look at it", { act: "background-ask" })}</div>`}`;

const watch = (place) => place.querySelector("details")?.addEventListener("toggle", ({ target }) => { last.open = target.open; });
/** Draws only this part, and only when something changed. An output that stands at its end stays there. */
function show(api) {
  const place = document.getElementById("c-background"), next = content(now(api.state)) || html``;
  if (!place || last.drawn === String(next)) return;
  const held = place.contains(document.activeElement) && bookmark(document.activeElement);
  const places = [...place.querySelectorAll("pre")].map((pre) => pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 4 ? null : pre.scrollTop);
  fill(place, next);
  last.drawn = String(next);
  for (const [at, pre] of [...place.querySelectorAll("pre")].entries()) pre.scrollTop = places[at] ?? pre.scrollHeight;
  if (held) (held() ?? document.getElementById("c-background-line"))?.focus({ preventScroll: true });
  watch(place);
}

/** For look/notices.js and for a person who listens: what ran at the last look and has ended since then. */
function tell(view, before) {
  const { task } = view, fresh = news(view).filter(({ id }) => before.some((one) => one.id === id && one.state === "runs"));
  const gone = last.gaveWay ? last.list.filter(({ id, ended }) => ended === "stopped" && before.some((one) => one.id === id && one.state === "runs")) : [];
  for (const { id, ended } of [...fresh, ...gone]) dispatchEvent(new CustomEvent("amc-answer-ready", { detail: { id: task.taskId, revision: id, ok: ended === "done", command: ended,
    path: `./chat${chatLocation(task.taskId)}`, name: givenName(task) } }));
  if (fresh.length + gone.length > 0) say(gone.length > 0 ? document.querySelector("#c-background .c-note")?.innerText ?? "" : `${headline(last.list)}.`);
}

const address = (task, stop = "") => `/api/v1/native-tasks/${task.taskId}/background${stop}?agentId=${encodeURIComponent(agent())}`;
/** Whether a command of this chat runs on now, or waits for a yes. AMC says it at this moment, for a goal (goOn.js). */
export const runsBeside = async ({ task }) => Boolean(task)
  && (await apiNativeRequest(address(task), { signal: AbortSignal.timeout(15_000) })).commands.some(({ state }) => state !== "ended");

async function look(api) {
  clearTimeout(timer);
  const { task } = now(api.state), mine = last, before = mine.list;
  const again = () => { timer = setTimeout(() => { if (last === mine && document.getElementById("c-background")) void look(api); }, LOOK_AGAIN); };
  // Every drawing comes here too. A page that nobody sees asks seldom, but it asks: somebody may wait for the end.
  if (mine.asking || document.hidden && Date.now() - mine.asked < HIDDEN_AGAIN) return again();
  mine.asking = true;
  mine.asked = Date.now();
  let busy = true;
  try {
    const { commands, gaveWay = null } = await apiNativeRequest(address(task), { signal: AbortSignal.timeout(15_000) });
    if (last === mine && mine.list === before) {
      last.list = commands;
      last.gaveWay = gaveWay;
      show(api);
      tell(now(api.state), before);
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
  "background-ask": (_, __, api) => ask(api, LOOK_AT_IT),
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
