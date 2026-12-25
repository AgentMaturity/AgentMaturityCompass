import { apiPost } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { account } from "./facts.js";
import { close } from "./parts.js";
import { issue, stillHere } from "./reads.js";

export const canName = me => account(me) && Number.isFinite(me.createdTs) && !me.fullName;

export function askName(api, next = false) {
  const label = "Your name for signatures";
  api.show(html`<form class="y-invite" data-act="saveName" data-val="${next ? "invite" : ""}">
    <h2>${label}</h2><p>You can set this name only once. Check the spelling before you save it. Later only an owner can correct it. You still sign in as ${api.me.username}.</p>
    <label>First and last name<input id="signatureName" name="fullName" autocomplete="name" maxlength="256" required autofocus></label>
    <div class="actions"><button type="submit" class="btn go">Save my name</button>
    ${next && btn("Invite without setting my name", { act: "openInvite" })}${close("Cancel")}</div></form>`,
    { label, look: "ask" });
}

export const signature = {
  name(_, button, api) { askName(api); },
  async saveName(next, form, api, proceed) {
    if (api.state.saving || !canName(api.state.me)) return;
    const fullName = new FormData(form).get("fullName").trim();
    if (!fullName) return api.toast("Type your name first.");
    api.set({ saving: true });
    try {
      if (!await stillHere(api) || !form.isConnected) return;
      const { user } = await apiPost("/users/full-name", { fullName });
      const me = { ...api.state.me, fullName: user.fullName };
      const users = api.state.users?.map(row => row.userId === me.userId ? { ...row, fullName: me.fullName } : row);
      api.shut();
      api.draw({ me, users, message: "AMC saved your name for signatures." });
      if (next === "invite" && api.state.me.fullName) proceed?.();
    } catch (error) {
      api.toast([400,409].includes(error.status) ? error.message : issue(error), { stay: true });
    } finally { api.set({ saving: false }); }
  }
};
