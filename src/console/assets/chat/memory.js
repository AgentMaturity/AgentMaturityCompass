// How full the memory of the AI is: the ring under the message box, the box behind it, and the line in the chat where a
// short form took the place of an older part.
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { offerShort } from "./shorten.js";
import { SMALL, known, madeUp } from "./ais.js";
import { menu } from "./menus.js";
import { earlierAnswers, noLongerSees } from "./near.js";
import { partsOfMemory, shortForm } from "./server.js";

const HALF = 50, NEARLY = 80; // percent
/** What fills the memory, in the words of the box. The same names as MEMORY_PARTS in src/session/memoryParts.ts. */
const PARTS = [["told", "What AMC tells it"], ["mine", "Your messages"], ["answers", "Its answers"], ["tools", "Results of tools"], ["pictures", "Pictures and PDFs"]];

/** Percent of the memory that is used, or null when nobody knows it. */
function fullness(task) {
  const { used, size } = task?.memory ?? {};
  return used && size ? Math.min(100, Math.round(used / size * 100)) : null;
}

export function ring(task) {
  const full = fullness(task), when = chosen("look.memory") ?? "half";
  return full !== null && when !== "never" && (when === "always" || full >= HALF) && html`<button type="button" id="c-ring" class="c-ring${full >= NEARLY && " high"}"
    data-act="memory" aria-label="Memory ${full} percent full"><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="8"/><circle
    class="in" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="${full} 100"/></svg><span aria-hidden="true">${full}%</span></button>`;
}

const number = (count) => count.toLocaleString("en-GB");

function state(task) {
  const { used, size } = task.memory, full = fullness(task);
  if (madeUp(task)) return html`<p>No AI answers here, so no memory fills up.</p>`;
  if (!size && task.provider === SMALL) return html`<p>This small AI holds a short chat only. When there is no room, it does not get the oldest messages.</p>`;
  if (!size) return html`<p>AMC does not know how much this AI can hold, so it cannot shorten the chat in time. You can say it in Settings.</p>
    <p>${btn("Open Settings", { to: "./settings#ai.memory-size" })}</p>`;
  // Match AutoCompactor.localChat and exclude a model the program identified as remote.
  const local = ["ollama", "lmstudio", "llamacpp"].includes(task.provider) && known(task).leaves !== true && !/[-:]cloud$/.test(task.model);
  return html`<p><strong>${full === null ? "AMC knows after the next answer how full it is." : `The memory of the AI is ${full} percent full.`}</strong></p>
    ${used > 0 && html`<p class="pro">${number(used)} of ${number(size)} tokens, as the last answer reported them.</p>`}
    <p>${task.settings?.["chat.shorten"] === "never" ? "You chose that AMC does not shorten this chat. It ends when the memory is full."
      : "Before it is full, AMC puts a short form in the place of the older part. Your own words stay."
        + (local ? " When there is still no room, the AI no longer gets its oldest answers." : "")}</p>`;
}

/** Whole percents that add up to 100. */
function shares(parts) {
  const sum = PARTS.reduce((all, [name]) => all + parts[name], 0), exact = PARTS.map(([name]) => (sum ? parts[name] / sum * 100 : 0));
  const whole = exact.map(Math.floor), missing = sum ? 100 - whole.reduce((one, two) => one + two, 0) : 0;
  const next = exact.map((share, index) => [share - whole[index], index]).sort(([one], [two]) => two - one).slice(0, missing).map(([, index]) => index);
  return whole.map((share, index) => share + (next.includes(index) ? 1 : 0));
}

const bars = (parts) => html`<h3>What fills it</h3><ul class="c-shares">${shares(parts).map((share, index) => html`<li><span>${PARTS[index][1]}</span><span>${share}%</span>
  <svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="4"/><rect class="in" width="${share}" height="4"/></svg></li>`)}</ul>`;

function missingAnswers({ answersLeftOut, placed, shortened }) {
  if (!answersLeftOut?.length) return "";
  const before = answersLeftOut.reduce((sum, { count, message }) => message <= placed ? sum + count : sum, 0);
  const latest = Math.max(placed ?? 0, shortened?.at(-1)?.message ?? 0);
  return html`<p>${noLongerSees(answersLeftOut, latest)}${before > 0 && ` The AI wrote the short form without ${earlierAnswers(before)}.`}</p>`;
}

async function memory(_, button, api) {
  const { task } = api.state.chat, forms = task.memory.shortened, title = "What the AI remembers";
  const content = task.terminal ? missingAnswers(task.memory) : html`<div class="c-memory">${task.memory.size && state(task)}<div id="c-parts" aria-live="polite"><p>One moment. AMC adds up what fills it.</p></div>
    ${missingAnswers(task.memory)}${offerShort(api.state)}
    ${forms.length > 0 && html`<p>AMC shortened this chat ${forms.length === 1 ? "once" : `${forms.length} times`}. The record has it all.</p>
      ${btn("Read the last short form", { act: "short-form", val: forms.at(-1).summaryEventId })}`}</div>`;
  if (button.closest("dialog")) api.show(html`<h2 class="menu-head" tabindex="-1">${title}</h2>${content}`, { label: title, look: "menu c-pop c-right" });
  else menu(api, button, title, content, "c-right");
  if (task.terminal) return;
  const words = await partsOfMemory(task).then(({ parts, littleRoom }) => html`${
    littleRoom ? html`<p>${littleRoom}</p>` : !task.memory.size && state(task)}${bars(parts)}`).catch((error) => {
    if (error?.status === 401) throw error;
    return html`${!task.memory.size && state(task)}<p>AMC could not read what fills it. Try again in a moment.</p>`;
  });
  const place = document.getElementById("c-parts");
  if (place && api.state.chat?.task.taskId === task.taskId) fill(place, words);
}

/** The words come from the AI, and the AI wrote them from the content of the chat. They are shown as they are, and never as a page. */
async function read(id, _, api) {
  const { words } = await shortForm(api.state.chat.task, id);
  api.show(html`<h2 tabindex="-1">The short form</h2><p>Written by the AI. It took the place of the older part. The chat and the record have it all.</p>
    <div class="c-short" tabindex="0" role="region" aria-label="The words of the short form">${words}</div>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "The short form", look: "ask" });
}

/** The line under the question during whose answer AMC shortened the chat. */
export function shortened(task, { n }) {
  const form = n && task?.memory?.shortened?.findLast(({ message }) => message === n);
  return form && html`<p class="c-note c-shortened">${ico("memory", 18)}<span>AMC shortened the older part. The record has it all.
    <button type="button" class="c-act" data-act="short-form" data-val="${form.summaryEventId}">Read the short form</button></span></p>`;
}

export const memoryActs = { memory, "short-form": read };
