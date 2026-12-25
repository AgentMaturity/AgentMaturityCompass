// The page Folders: the folder of this AMC, the other folders that this computer trusts, and the end of a yes (src/api/foldersRouter.ts).
import { apiNativeRequest } from "./api.js";
import { folderActs, wordsOf } from "./folders/card.js";
import { keyActs, readKey } from "./folders/key.js";
import { cameFrom, endView, foldersView } from "./folders/view.js";
import { start } from "./look/frame.js";
import { owner } from "./self/facts.js";

const PATH = "/api/v1/folders";
/** The key is a section of its own: when AMC cannot read it, the list still stands. */
const read = async () => {
  const [list, key] = await Promise.all([apiNativeRequest(PATH, { signal: AbortSignal.timeout(30_000) }), readKey().catch(() => null)]);
  return { list, key };
};
let ending = null; // the folder in the open box

void start({
  page: "folders", title: "Folders", place: "settings", render: foldersView,
  load: async ({ me }) => owner(me) ? { owner: true, ...await read() } : { owner: false, list: null },
  acts: {
    ...folderActs({ after: async (api) => cameFrom() ? location.assign(cameFrom()) : api.draw(await read()) }),
    ...keyActs({ after: async (api) => api.draw(await read()) }),
    "fo-end": (id, _, api) => {
      ending = api.state.list.folders.find((one) => one.id === id);
      api.show(endView(ending), { label: "Stop trusting this folder", look: "ask" });
    },
    "fo-end-yes": async (_, form, api) => {
      const field = form.elements.password, password = field.value;
      field.value = "";
      let list;
      try {
        list = await apiNativeRequest(`${PATH}/end`, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body: { id: ending.id, password } });
      } catch (error) {
        if (error.status === 401 || error.code === "ACCOUNT_NEEDED") throw error;
        if (error.code === "PASSWORD_WRONG") field.focus(); else api.shut();
        return api.toast(wordsOf(error), { stay: true });
      }
      api.shut();
      api.toast("You do not trust this folder any more.");
      api.draw({ list });
    }
  }
});
