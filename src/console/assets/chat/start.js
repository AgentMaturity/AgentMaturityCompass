// What a new chat begins with: the folder as this person chose it last, else their own usual choice (Settings, Chat). It only presses
// the buttons of the message box beforehand, so a person can take each of them back, and a rule of the folder still says no.
import { getCurrentUser } from "../api.js";
import { chosen } from "../choices.js";
import { store } from "../shell.js";
import { html } from "../look/html.js";
import { localStudio } from "../self/facts.js";
import { offerOf } from "./ais.js";
import { notReady } from "./menus.js";
import { agent } from "./taskAddress.js";

/** An account has another number in each folder, so this is one person in one folder with one agent. Only this browser knows it. */
function lastKey() {
  const me = getCurrentUser();
  return me?.userId && !me.thisComputer ? `amc-chat-folder-${me.userId}-${agent()}` : null;
}
const usual = () => chosen("start.folder") === true;
/** The person chose the folder for a new chat, or took it away. The next new chat begins the same way, until they change the setting. */
export function choseFolder(folder) {
  const key = lastKey();
  if (key) store(key, JSON.stringify({ folder, usual: usual() }));
}
function wantsFolder() {
  try {
    const last = JSON.parse(localStorage.getItem(lastKey()) ?? "null");
    return typeof last?.folder === "boolean" && last.usual === usual() ? last.folder : usual();
  } catch { return usual(); } // no storage in this window, or somebody changed it
}

/**
 * The folder and the way for a new chat with this AI.
 * @returns `without`: the person wants the folder, and it does not go with this AI. Another AI is asked again.
 */
export function startWith({ can }, ai) {
  const way = chosen("start.way"), start = { way: can.scope?.ways?.includes(way) ? way : undefined, folder: null, work: false, without: false, notice: "" };
  if (!wantsFolder() || can.demo || ai?.helperId) return start;
  if (can.scope?.ready && ai && offerOf(can, ai)?.tools !== false) return { ...start, folder: can.scope.digest, work: true };
  return { ...start, without: true, ...((ai || !can.scope?.ready) && { notice: `This chat begins without your folder. ${notReady({ can, ai })}` }) };
}

/** Until the first chat: where AMC runs, and whom the words reach. */
export const whomItReaches = ({ chats, work }) => chats.length === 0 && !work && html`<p class="c-whom">${
  localStudio(location) && "AMC runs on this computer. "}Your words go only to the AI that you choose. <a class="link" href="./leaves">What leaves this computer</a></p>`;
