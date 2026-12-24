import { apiNativeRequest } from "../api.js";
import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { takePassword } from "../skills/actions.js";
import { confirmHooks, confirmSwitch } from "./view.js";

export const loadHooks = ({ me }) => loadMine(me, "hooks", () => get("hooks"));
const ask = (api, trust) => api.show(confirmHooks(trust), { label: "Confirm your decision", look: "ask" });

/** A hook may take 60 seconds, so this waits longer than the other reads. */
const tryOne = (api, body) => apiNativeRequest("/api/v1/hooks/try", { body, method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(90000) });

/** Another version than the one on the screen: the person has to know that before saying yes to it. */
const redraw = (api, data, more = {}) => {
  const other = !!data.mark && data.mark !== api.state.mark;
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
  "k-trust": (_, b, api) => ask(api, true),
  "k-untrust": (_, b, api) => ask(api, false),
  "k-switch": (id, control, api) => {
    const hook = api.state.hooks.find(one => one.id === id), off = hook ? !hook.off : !api.state.allOff;
    api.set({ switching: off });
    api.show(confirmSwitch(hook, off), { label: "Confirm your decision", look: "ask" });
  },
  ...writes({
    "k-try": async (id, _, api) => {
      const { mark } = api.state;
      api.draw({ trying: id });
      try {
        const tried = await tryOne(api, { hook: id, mark });
        api.draw({ trying: "", ...(api.state.mark === mark && { tried: { ...api.state.tried, [id]: tried } }) });
      } catch (error) { api.draw({ trying: "" }); throw error; }
      if (document.activeElement === document.body) document.querySelector(`#hook-${CSS.escape(id.replace(":", "-"))} [data-act=k-try]`)?.focus();
    }
  }, "trying"),
  ...writes({
    "k-again": async (_, b, api) => redraw(api, await get("hooks"), { result: "This is how it is now." }),
    "k-switched": async (id, form, api) => {
      const password = takePassword(form), off = api.state.switching;
      if (!password) return;
      const list = await change(api, "hooks/switch", { ...(id ? { hook: id } : {}), off, mark: api.state.mark, password });
      api.shut();
      api.draw({ ...list, tried: {}, result: `Switched ${off ? "off" : "on"}. ${list.counts}` });
    },
    "k-confirm": async (decision, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const list = await change(api, "hooks/decision", decision === "trust" ? { decision, mark: api.state.mark, password } : { decision, password });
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
