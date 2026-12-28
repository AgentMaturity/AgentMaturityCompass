import { apiNativeRequest } from "../api.js";
import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { takePassword } from "../skills/actions.js";
import { MINE } from "./facts.js";
import { confirmHere, confirmHooks, confirmSwitch, mineOf } from "./view.js";

export const loadHooks = ({ me }) => loadMine(me, "hooks", () => get("hooks"));
/** Whose hooks a control means: the ones of this folder, or the person's own for all folders. */
const which = (val, state) => val?.startsWith(MINE) ? { list: mineOf(state), id: val.slice(MINE.length), more: { everywhere: true } } : { list: state, id: val ?? "", more: {} };
const ask = (api, trust, val) => api.show(confirmHooks(trust, val), { label: "Confirm your decision", look: "ask" });

/** A hook may take 60 seconds, so this waits longer than the other reads. */
const tryOne = (api, body) => apiNativeRequest("/api/v1/hooks/try", { body, method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(90000) });

/** Another version than the one on the screen: the person has to know that before saying yes to it. */
const redraw = (api, data, more = {}) => {
  const other = (!!data.mark && data.mark !== api.state.mark) || (!!data.mine?.mark && data.mine.mark !== api.state.mine?.mark);
  api.draw({ ...data, tried: {}, ...more, ...(other && { result: "The files changed since you looked. Read them again." }) });
  if (other) scrollTo(0, 0);
};

export const hookActs = {
  "k-show": id => {
    const file = document.getElementById(id);
    file.open = true;
    file.scrollIntoView({ block: "start" });
    file.querySelector("summary").focus({ preventScroll: true });
  },
  "k-trust": (val, b, api) => ask(api, true, val),
  "k-untrust": (val, b, api) => ask(api, false, val),
  "k-switch": (id, control, api) => {
    if (id === "here") return void api.show(confirmHere(!api.state.mine.here), { label: "Confirm your decision", look: "ask" });
    const { list } = which(id, api.state), hook = list.hooks.find(one => one.id === id), off = hook ? !hook.off : !list.allOff;
    api.set({ switching: off });
    api.show(confirmSwitch(hook, off, id), { label: "Confirm your decision", look: "ask" });
  },
  ...writes({
    "k-try": async (id, _, api) => {
      const { list: { mark }, id: hook, more } = which(id, api.state);
      api.draw({ trying: id });
      try {
        const tried = await tryOne(api, { hook, mark, ...more });
        api.draw({ trying: "", ...(which(id, api.state).list.mark === mark && { tried: { ...api.state.tried, [id]: tried } }) });
      } catch (error) { api.draw({ trying: "" }); throw error; }
      if (document.activeElement === document.body) document.querySelector(`#hook-${CSS.escape(id.replace(":", "-"))} [data-act=k-try]`)?.focus();
    }
  }, "trying"),
  ...writes({
    "k-again": async (_, b, api) => redraw(api, await get("hooks"), { result: "This is how it is now." }),
    "k-switched": async (id, form, api) => {
      const password = takePassword(form), off = api.state.switching, { list: { mark }, id: hook, more } = which(id, api.state);
      if (!password) return;
      const list = await change(api, "hooks/switch", { ...(hook ? { hook } : {}), off, mark, password, ...more });
      api.shut();
      api.draw({ ...list, tried: {}, result: `Switched ${off ? "off" : "on"}. ${list.counts}` });
    },
    "k-switched-here": async (word, form, api) => {
      const password = takePassword(form), on = word === "on";
      if (!password) return;
      const list = await change(api, "hooks/here", { on, password });
      api.shut();
      api.draw({ ...list, result: `Your hooks are ${on ? "on" : "off"} in this folder. ${list.counts}` });
    },
    "k-confirm": async (val, form, api) => {
      const password = takePassword(form), { list: { mark }, id: decision, more } = which(val, api.state);
      if (!password) return;
      const list = await change(api, "hooks/decision", decision === "trust" ? { decision, mark, password, ...more } : { decision, password, ...more });
      api.shut();
      for (const file of document.querySelectorAll(".k-file[open]")) file.open = false; // read, and out of the way
      api.draw({ ...list, tried: {}, result: decision === "trust" ? `You trust this version. ${list.counts}` : "Nobody trusts these hooks now." });
    }
  })
};

export function watch(main, api) {
  if (!api.state.hooks) return;
  return onReturn(api, async (_, safe) => {
    try {
      const data = await get("hooks");
      if (safe()) redraw(api, data);
    } catch (error) { if (safe()) api.toast(problem(error), { stay: true }); }
  }, ["HOOKS_CHANGED"]);
}
