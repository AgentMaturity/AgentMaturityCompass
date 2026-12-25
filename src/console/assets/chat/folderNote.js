// Under the first answer of a chat with a folder: which instruction file of the folder does not count, and why. The AI
// hears it in its instructions. Here the person hears it too, once, with the way to the list.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { get } from "../mine/common.js";
import { account } from "../self/facts.js";
import { now } from "./flow.js";

const OUT = ["too-long", "no-room", "unreadable"];
/** The names that AMC did not read before: the files of Claude Code and Codex, and rule files. */
const NEW = /^(?:\.claude\/|\.amc\/rules\/|AGENTS\.override\.md$)/;

/** Said once in this browser for a folder, and again when there are other ones. */
function alsoRead({ files, trusted }, folder) {
  const names = files.filter(({ name, state }) => NEW.test(name) && ["counts", "waits"].includes(state)).map(({ name }) => name), key = `amc-also-read-${folder}`;
  if (!trusted || names.length === 0) return [];
  try {
    if (localStorage.getItem(key) === names.join("\n")) return [];
    localStorage.setItem(key, names.join("\n"));
  } catch { return []; }
  return [`AMC now reads ${names.length === 1 ? "1 more instruction file" : `${names.length} more instruction files`} here.`];
}

const SHOWN = 2;
function leftBehind(files) {
  const out = files.filter(({ state }) => OUT.includes(state)), more = out.length - SHOWN;
  return [...out.slice(0, SHOWN).map(({ name, why }) => `${name} does not count here. ${why}`), ...(more > 0 ? [more === 1 ? "One more does not count." : `${more} more do not count.`] : [])];
}
const words = ({ files, trusted }) => trusted ? leftBehind(files)
  : files.length > 0 ? ["The instruction files of this folder do not count yet, so the AI did not get them."] : [];

/** Asks for the list once, when the first answer of a chat with a folder stands there. */
export async function readFolderNote(api) {
  const { state } = api, view = now(state);
  if (state.told || !account(api.me) || !view.folder || !view.task || view.task.helperId || view.busy || !view.turns[0]?.say) return;
  api.set({ told: [] });
  const list = await get("instructions").catch(() => null);
  if (!list || api.state.signedOut) return;
  const told = [...words(list), ...alsoRead(list, state.can.scope?.digest ?? "")];
  if (told.length > 0) api.draw({ told, fresh: false });
}

export const folderNote = ({ told }) => told?.length > 0 && html`<p class="c-note">${ico("alert", 18)}<span>${told.join(" ")}
  <a href="./folder-instructions">See the files</a></span></p>`;
