// "Shorten now": a person asks for a short form, reads it as a normal answer, and lets it take the place of the older part.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { SMALL, madeUp } from "./ais.js";
import { ask } from "./ask.js";
import { now, refresh } from "./flow.js";
import { act } from "./server.js";
import { over } from "./turns.js";

const FEWEST = 3; // answers since the last short form, as in src/session/shortenParts.ts
const BEGINS = "Write a short form of this chat, so that the work can go on with it alone.";
const wish = (stay) => `${BEGINS} Name the task, what was decided, what is done with the paths of the files, what was checked, what is open, and the next step.${
  stay && ` This must stay: ${/[.!?]$/.test(stay) ? stay : `${stay}.`}`} Do not use tools.`;

/** Whether this chat can be shortened by hand at all. */
export const canShorten = ({ readOnly }, task) => Boolean(!readOnly && task?.memory && !over(task) && !task.helperId && task.provider !== SMALL && !madeUp(task));
const isWish = ({ you }) => you.startsWith(BEGINS);

/** The way in, in the box of the ring. */
export function offerShort(state) {
  const { turns, task, busy } = now(state);
  if (!canShorten(state, task)) return "";
  if (busy) return html`<p>The AI is still writing. Then you can shorten the chat.</p>`;
  const last = turns.at(-1)?.n ?? 0;
  if (last && last === task.memory.placed) return html`<p>The short form is in its place. AMC knows after the next answer how full the memory is.</p>`;
  return last - (task.memory.placed ?? 0) < FEWEST ? html`<p>There is not much to shorten yet.</p>` : btn("Shorten now", { act: "shorten" });
}

/** The line under the short form, before a new message goes out. */
export function takesPlace(turn, last, { task, fail, readOnly, busy, shortLeft }) {
  if (!isWish(turn) || !turn.n) return "";
  if (task.memory?.placed === turn.n) return html`<p class="c-note">${ico("memory", 18)}<span>This stands in the memory of the AI in the place of its work above. The record keeps it all.</span></p>`;
  if (!last || busy || fail || !turn.say || task.turnEndReason !== "complete" || shortLeft === turn.n || !canShorten({ readOnly }, task)) return "";
  return html`<div class="c-every"><span>${ico("memory", 20)}<span>Put this in place of the AI's work above it? Your own words stay. You still see the chat, and the record keeps it all.</span></span>${
    btn("Use it", { act: "short-use", val: turn.n })}${btn("Leave it", { act: "short-leave", val: turn.n, quiet: true })}</div>`;
}

/** The question stands below the short form. It comes into sight when the answer ends. */
export function showQuestion() {
  const area = document.querySelector('[data-act="short-use"]')?.closest(".c-scroll");
  if (area) area.scrollTop = area.scrollHeight;
}

function shorten(_, __, api) {
  const { turns, task, busy } = now(api.state), why = busy ? "The AI is still writing. Wait, or stop it first."
    : (turns.at(-1)?.n ?? 0) - (task.memory.placed ?? 0) < FEWEST ? "There is not much to shorten yet." : "";
  if (why) { api.shut(); api.toast(why); return; }
  api.show(html`<h2 tabindex="-1">Shorten this chat</h2><p>The AI writes a short form. You read it first, and then you choose whether it counts. Your own words stay, but pasted texts of more than 16 KB leave its memory too.</p>
    <form class="c-name" data-act="short-ask"><label for="c-stay">What must stay?</label><input id="c-stay" autofocus maxlength="2000" autocomplete="off" aria-describedby="c-stay-help">
    <p id="c-stay-help">For example the prices that you agreed on. You can leave this empty.</p>
    <div class="actions">${btn("Write the short form", { act: "short-ask", go: true })}</div></form>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "Shorten this chat", look: "ask" });
}

async function write(_, __, api) {
  const stay = document.getElementById("c-stay").value.trim();
  api.shut();
  await ask(api, wish(stay));
}

async function use(n, _, api) {
  const { chat } = api.state;
  api.toast("AMC puts the short form in its place. This can take some seconds.");
  const task = await act(chat.task, "shorten", { message: Number(n) });
  if (api.state.chat?.task.taskId !== task.taskId) return;
  api.draw({ chat: { ...api.state.chat, task }, fresh: false });
  api.toast("Done. The AI goes on with the short form.");
  await refresh(api);
}

export const shortenActs = { shorten, "short-ask": write, "short-use": use, "short-leave": (n, _, api) => api.draw({ shortLeft: Number(n) }) };
