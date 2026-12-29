// What a new chat begins with: the person's own usual choice (Settings, Chat). It only presses the buttons of the message
// box beforehand, so a person can take each of them back, and a rule of the folder still says no.
import { chosen } from "../choices.js";
import { html } from "../look/html.js";
import { localStudio } from "../self/facts.js";
import { offerOf } from "./ais.js";
import { notReady } from "./menus.js";

/**
 * The folder and the way for a new chat with this AI.
 * @returns `without`: the person wants the folder, and it does not go with this AI. Another AI is asked again.
 */
export function startWith({ can }, ai) {
  const way = chosen("start.way"), start = { way: can.scope?.ways?.includes(way) ? way : undefined, folder: null, work: false, without: false, notice: "" };
  if (!chosen("start.folder") || can.demo || ai?.helperId) return start;
  if (can.scope?.ready && ai && offerOf(can, ai)?.tools !== false) return { ...start, folder: can.scope.digest, work: true };
  return { ...start, without: true, ...((ai || !can.scope?.ready) && { notice: `This chat begins without your folder. ${notReady({ can, ai })}` }) };
}

/** Until the first chat: where AMC runs, and whom the words reach. */
export const whomItReaches = ({ chats, work }) => chats.length === 0 && !work && html`<p class="c-whom">${
  localStudio(location) && "AMC runs on this computer. "}Your words go only to the AI that you choose. <a class="link" href="./leaves">What leaves this computer</a></p>`;
