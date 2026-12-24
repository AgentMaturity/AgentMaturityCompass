import { apiNativeRequest } from "../api.js";
import { readApi } from "../hpKit.js";
import { issue, stillHere } from "../self/reads.js";
import { review } from "./view.js";

const PATH = "/api/v1/policy/ai-rules";
const ask = (api, body) => apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });
/** AMC's own refusals say why and what to do. Anything else gets the words that every page has for it. */
const why = error => ["RULES_NOT_TRUSTED", "PLAN_FIXES_LIST", "NOTHING_TO_CHANGE", "NOT_POSSIBLE", "CONFIRM_WEAKER", "CHANGE_STOPPED", "RULES_CHANGED"].includes(error.code) ? error.message : issue(error);

export const load = async ({ me }) => ({ me, rules: await readApi(PATH).catch(() => null), message: "", readOnly: false, asked: null, at: Date.now() });

/** One at a time, for the person who opened the page. After a refusal the page shows what counts now. */
const write = act => async (value, target, api) => {
  if (api.state.busy) return;
  api.set({ busy: true });
  try { if (await stillHere(api)) await act(value, target, api); }
  catch (error) {
    api.shut();
    api.draw({ ...await load(api), message: why(error) });
  } finally { api.set({ busy: false }); }
};

export const acts = {
  switch: write(async (value, _button, api) => {
    const change = JSON.parse(value), seen = await ask(api, { change });
    api.set({ asked: { change, seen } });
    api.show(review(seen, change.on), { label: "Read what changes", look: "ask" });
  }),
  sign: write(async (_value, form, api) => {
    const { change, seen } = api.state.asked, ticked = new FormData(form).getAll("weaker");
    if (!seen.weaker.every((_, i) => ticked.includes(String(i)))) return api.toast("Confirm each point first.");
    await ask(api, { change, approve: seen.digest, confirmed: seen.weaker });
    api.shut();
    api.draw({ ...await load(api), message: "AMC signed the change." });
  })
};
