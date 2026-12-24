import { apiNativeRequest } from "../api.js";
import { change, get, loadMine, problem, writes } from "../mine/common.js";
import { onReturn } from "../self/reads.js";
import { takePassword } from "../skills/actions.js";
import { confirmHooks } from "./view.js";

export const loadHooks = ({ me }) => loadMine(me, "hooks", () => get("hooks"));
const ask = (api, trust) => api.show(confirmHooks(trust), { label: "Confirm your decision", look: "ask" });

/** A hook may take 60 seconds, so this waits longer than the other reads. */
const tryOne = (api, body) => apiNativeRequest("/api/v1/hooks/try", { body, method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, signal: AbortSignal.timeout(90000) });

export const hookActs = {
  "k-show": id => {
    const file = document.getElementById(id);
    file.open = true;
    file.scrollIntoView({ block: "start" });
    file.querySelector("summary").focus({ preventScroll: true });
  },
  "k-trust": (_, b, api) => ask(api, true),
  "k-untrust": (_, b, api) => ask(api, false),
  ...writes({
    "k-try": async (id, _, api) => {
      api.draw({ trying: id });
      try {
        const tried = await tryOne(api, { hook: id, mark: api.state.mark });
        api.draw({ trying: "", tried: { ...api.state.tried, [id]: tried } });
      } catch (error) { api.draw({ trying: "" }); throw error; }
      document.querySelector(`#hook-${CSS.escape(id.replace(":", "-"))} [data-act=k-try]`)?.focus();
    },
    "k-confirm": async (decision, form, api) => {
      const password = takePassword(form);
      if (!password) return;
      const list = await change(api, "hooks/decision", decision === "trust" ? { decision, mark: api.state.mark, password } : { decision, password });
      api.shut();
      api.draw({ ...list, tried: {}, result: decision === "trust" ? "You trust this version. Chats that start now use it." : "Nobody trusts these hooks now." });
    }
  })
};

export function watch(main, api) {
  if (!api.state.hooks) return;
  return onReturn(api, async (_, safe) => {
    try {
      const data = await get("hooks");
      if (safe()) api.draw({ ...data, tried: {} });
    } catch (error) { if (safe()) api.toast(problem(error), { stay: true }); }
  }, ["HOOKS_CHANGED"]);
}
