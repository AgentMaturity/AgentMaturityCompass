import { answerOwnYes } from "../aiRules/ownYes.js";
import { stillHere } from "../self/reads.js";
import { apiPost } from "../api.js";
import { refresh } from "./read.js";

export const acts = {
  again() { location.reload(); },
  async ownYes(value, _button, api) {
    if (api.state.writing || api.state.offline || api.state.signedOut) return;
    api.set({ writing: true, ticket: null });
    try { api.toast(await answerOwnYes(value, api), { stay: true }); }
    finally {
      api.set({ writing: false });
      await refresh(api, ["house"]);
    }
  },
  async baseline(_, button, api) {
    if (api.state.writing || api.state.offline || api.state.host || api.state.signedOut ||
      api.me.userId === "local-demo" || !api.me.roles.some(r => ["OWNER", "OPERATOR"].includes(r))) return;
    api.set({ writing: true, ticket: null });
    const label = [...button.childNodes];
    button.disabled = true;
    button.textContent = "Running baseline…";
    api.say(button.textContent);
    try {
      if (!await stillHere(api)) return;
      await apiPost("/onboarding/run", {});
      api.toast("Baseline finished.");
    } finally {
      button.replaceChildren(...label);
      button.disabled = false;
      api.set({ writing: false });
      await refresh(api, ["setup", "assessment", "inventory"]);
    }
  }
};
