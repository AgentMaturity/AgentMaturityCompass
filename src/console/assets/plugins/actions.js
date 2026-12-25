import { apiNativeRequest } from "../api.js";
import { quiet } from "../look/boxes.js";
import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { takePassword } from "../skills/actions.js";
import { confirmAdd, confirmLook } from "./add.js";
import { hostOf } from "./facts.js";
import { nativeActs } from "./native.js";
import { confirmRemoval, confirmSwitch } from "./view.js";

export const loadAddons = ({ me }) => loadMine(me, "plugins", () => get("addons"));
const one = (api, name) => api.state.plugins.find(plugin => plugin.name === name);
const ask = (api, box) => api.show(box, { label: "Confirm your decision", look: "ask" });

export const addonActs = {
  ...nativeActs,
  "p-switch": (name, _, api) => ask(api, confirmSwitch(one(api, name), one(api, name).state === "on")),
  "p-remove": (name, _, api) => ask(api, confirmRemoval(one(api, name))),
  ...writes({
    "p-again": async (_, b, api) => api.draw({ ...await get("addons"), result: "This is how it is now." }),
    "p-switched": async (name, form, api) => {
      const password = takePassword(form), { state, mark } = one(api, name), off = state === "on";
      if (!password) return;
      const list = await change(api, "addons/decision", { decision: off ? "off" : "on", name, mark, password });
      api.shut();
      api.draw({ ...list, result: off ? `${name} is off.` : `${name} is on again. The skills that you accepted work in the next chat.` });
    },
    "p-removed": async (name, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const list = await change(api, "addons/decision", { decision: "remove", name, mark: one(api, name).mark, password });
      api.shut();
      api.draw({ ...list, result: `${name} is removed.` });
    }
  })
};

/** Git may need two minutes, so this waits longer than the other steps. */
async function fetchStep(api, path, body) {
  api.shut();
  quiet(); // what went wrong in a try before this one
  api.draw({ fetching: true });
  try { return await apiNativeRequest("/api/v1/addons/" + path, { body, method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(300000) }); }
  catch (error) { api.draw({ fetching: false }); throw error; }
}
const toTop = () => { scrollTo(0, 0); document.querySelector("#main h1")?.focus(); };

export const addActs = {
  "p-look": (_, form, api) => {
    const typed = { address: form.elements.address.value.trim(), version: form.elements.version.value.trim() };
    api.set({ typed });
    if (!typed.address.startsWith("https://") || !hostOf(typed.address)) return api.toast("AMC needs an address that begins with https://.", { stay: true });
    if (!/(?:^|[/ ])[0-9a-f]{40}(?:$|[/ ?#])/i.test(`${typed.address} ${typed.version}`)) return api.toast("AMC needs the exact version, 40 letters and digits. A branch can change after you looked.", { stay: true });
    quiet();
    ask(api, confirmLook(typed));
  },
  "p-back": (_, b, api) => { api.draw({ found: null }); toTop(); },
  "p-add": (_, b, api) => ask(api, confirmAdd(api.state.found)),
  ...writes({
    "p-looked": async (_, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const found = await fetchStep(api, "look", { ...api.state.typed, password });
      api.draw({ fetching: false, found });
      toTop();
    },
    "p-added": async (_, form, api) => {
      const password = takePassword(form), { name, address, version, mark } = api.state.found;
      if (!password) return;
      const { plugins, counts } = await fetchStep(api, "add", { address, version, mark, password });
      api.draw({ fetching: false, found: null, counts, added: plugins.find(plugin => plugin.name === name) ?? { name } });
      toTop();
    }
  })
};

export function watch(main, api) {
  if (!api.state.plugins) return;
  return onReturn(api, async (_, safe) => {
    try {
      const data = await get("addons");
      if (safe()) api.draw(data);
    } catch (error) { if (safe()) api.toast(problem(error), { stay: true }); }
  }, ["SKILLS_CHANGED"]);
}
