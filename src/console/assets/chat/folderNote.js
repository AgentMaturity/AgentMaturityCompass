// Under the first answer of a chat with a folder: which instruction file of the folder does not count, and why. The AI
// hears it in its instructions. Here the person hears it too, once, with the way to the list.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { get } from "../mine/common.js";
import { account } from "../self/facts.js";
import { now } from "./flow.js";

const OUT = ["too-long", "no-room", "unreadable"];
const words = ({ files, trusted }) => trusted ? files.filter(({ state }) => OUT.includes(state)).map(({ name, why }) => `${name} does not count here. ${why}`)
  : files.length > 0 ? ["The instruction files of this folder do not count yet, so the AI did not get them."] : [];

/** Asks for the list once, when the first answer of a chat with a folder stands there. */
export async function readFolderNote(api) {
  const { state } = api, view = now(state);
  if (state.told || !account(api.me) || !view.folder || !view.task || view.task.helperId || view.busy || !view.turns[0]?.say) return;
  api.set({ told: [] });
  const list = await get("instructions").catch(() => null);
  if (list && !api.state.signedOut && words(list).length > 0) api.draw({ told: words(list), fresh: false });
}

export const folderNote = ({ told }) => told?.length > 0 && html`<p class="c-note">${ico("alert", 18)}<span>${told.join(" ")}
  <a href="./folder-instructions">See the files</a></span></p>`;
