// Under the first answer of a chat with a folder: which instruction file of the folder, or above it, does not count, and
// why. The AI hears it in its instructions. Here the person hears it too, once, with the way to the list.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { get } from "../mine/common.js";
import { account } from "../self/facts.js";
import { now } from "./flow.js";

const OUT = ["too-long", "no-room", "unreadable"];
/** The names that AMC did not read before: the files of Claude Code and Codex, and rule files. */
const NEW = /^(?:\.claude\/|\.amc\/rules\/|AGENTS\.override\.md$)/;

/** Said once in this browser for a folder, and again when there are other ones. */
function once(key, names) {
  try {
    if ((localStorage.getItem(key) ?? "") === names.join("\n")) return false;
    localStorage.setItem(key, names.join("\n"));
  } catch { return false; }
  return names.length > 0;
}

function alsoRead(files, folder) {
  const names = files.filter(({ name, state }) => NEW.test(name) && ["counts", "waits"].includes(state)).map(({ name }) => name);
  return once(`amc-also-read-${folder}`, names) ? [`AMC now reads ${names.length === 1 ? "1 more instruction file" : `${names.length} more instruction files`} here.`] : [];
}

/** A file above the folder counts only after an owner switched it on. One that somebody switched off is not named. */
function higher(above, folder) {
  const names = above.filter(({ state }) => ["new", "too-long", "unreadable"].includes(state)).map(({ name }) => name);
  return !once(`amc-above-${folder}`, names) ? [] : [names.length === 1 ? `There is an instruction file above this folder: ${names[0]}. It does not count here, so the AI did not get it.`
    : `There are ${names.length} instruction files above this folder. They do not count here, so the AI did not get them.`];
}

const SHOWN = 2;
/** Above the folder only what somebody switched on is missed, and that is said in every chat. */
function leftBehind(above, files) {
  const out = [...above.filter(({ state }) => ["changed", "no-room"].includes(state)), ...files.filter(({ state }) => OUT.includes(state))], more = out.length - SHOWN;
  return [...out.slice(0, SHOWN).map(({ name, why }) => `${name} does not count here. ${why}`), ...(more > 0 ? [more === 1 ? "One more does not count." : `${more} more do not count.`] : [])];
}
function words({ trusted, files, above }, folder) {
  const waits = !trusted && [...files, ...above.filter(({ state }) => state === "counts")].length > 0;
  return [...(waits ? ["The instruction files of this folder do not count yet, so the AI did not get them."] : []),
    ...leftBehind(above, trusted ? files : []), ...higher(above, folder), ...(trusted ? alsoRead(files, folder) : [])];
}

/** Asks for the list once, when the first answer of a chat with a folder stands there. */
export async function readFolderNote(api) {
  const { state } = api, view = now(state);
  if (state.told || !account(api.me) || !view.folder || !view.task || view.task.helperId || view.busy || !view.turns[0]?.say) return;
  api.set({ told: [] });
  const list = await get("instructions").catch(() => null);
  if (!list || api.state.signedOut) return;
  const told = words(list, state.can.scope?.digest ?? "");
  if (told.length > 0) api.draw({ told, fresh: false });
}

export const folderNote = ({ told }) => told?.length > 0 && html`<p class="c-note">${ico("alert", 18)}<span>${told.join(" ")}
  <a href="./folder-instructions">See the files</a></span></p>`;
