// The page Folders: the folder of this AMC, the other folders that this computer trusts, and the end of a yes (src/api/foldersRouter.ts).
import { apiNativeRequest } from "./api.js";
import { folderActs, wordsOf } from "./folders/card.js";
import { keyActs, readKey } from "./folders/key.js";
import { cameFrom, endView, foldersView, startView } from "./folders/view.js";
import { start } from "./look/frame.js";
import { owner } from "./self/facts.js";

const PATH = "/api/v1/folders";
/** The key is a section of its own: when AMC cannot read it, the list still stands. */
const read = async () => {
  const [list, key] = await Promise.all([apiNativeRequest(PATH, { signal: AbortSignal.timeout(30_000) }), readKey().catch(() => null)]);
  return { list, key };
};
let chosen = null; // the folder in the open box
/** Sends the password with the folder of the box. The new list, or null when AMC refused and the person has read why. */
async function decide(step, form, api) {
  const field = form.elements.password, password = field.value;
  field.value = "";
  try {
    return await apiNativeRequest(`${PATH}/${step}`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { id: chosen.id, password }, signal: AbortSignal.timeout(150_000) });
  } catch (error) {
    if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
    if (error.code === "PASSWORD_WRONG") field.focus(); else api.shut();
    api.toast(wordsOf(error), { stay: true });
    return null;
  }
}

void start({
  page: "folders", title: "Folders", place: "settings", render: foldersView,
  load: async ({ me }) => owner(me) ? { owner: true, ...await read() } : { owner: false, list: null },
  acts: {
    ...folderActs({ after: async (api) => cameFrom() ? location.assign(cameFrom()) : api.draw(await read()) }),
    ...keyActs({ after: async (api) => api.draw(await read()) }),
    "fo-end": (id, _, api) => {
      chosen = api.state.list.folders.find((one) => one.id === id);
      api.show(endView(chosen), { label: "Stop trusting this folder", look: "ask" });
    },
    "fo-end-yes": async (_, form, api) => {
      const list = await decide("end", form, api);
      if (!list) return;
      api.shut();
      api.toast("You do not trust this folder any more.");
      api.draw({ list });
    },
    "fo-start": (id, _, api) => {
      chosen = api.state.list.folders.find((one) => one.id === id);
      api.show(startView(chosen), { label: "Start AMC in this folder", look: "ask" });
    },
    "fo-start-yes": async (_, form, api) => {
      api.toast("AMC starts there. This takes a few seconds.");
      const list = await decide("start", form, api);
      if (!list) return;
      api.shut();
      api.toast("AMC runs there now.");
      api.draw({ list });
    }
  }
});
