// "Save a summary" on the page Evidence: one page about some days, to hand to somebody who has no AMC.
import { apiDownload } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";

const DAY = 86_400_000;
const iso = (at) => { const day = new Date(at); return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`; };

export const maySave = (roles = []) => roles.includes("OWNER") || roles.includes("AUDITOR");

export const summaryActs = {
  summary(_, __, api) {
    const now = Date.now();
    api.ask("Save a summary", "One page says what people decided, what AMC refused, what changed and what went out. It holds no words of chats. Anybody can open it.",
      html`<form data-act="summary-save" id="e-days"><label class="labelled">First day<input name="from" type="date" value="${iso(now - 6 * DAY)}" max="${iso(now)}" required></label>
        <label class="labelled">Last day<input name="to" type="date" value="${iso(now)}" max="${iso(now)}" required></label>
        <div class="actions"><button class="btn go" type="submit">Save the summary</button>${btn("Not now", { act: "amc-shut", quiet: true })}</div></form>`);
  },
  async "summary-save"(_, form, api) {
    const days = new FormData(form), name = await apiDownload(`/api/v1/days-summary?${new URLSearchParams({ from: days.get("from"), to: days.get("to") })}`);
    api.shut();
    api.toast(`Saved ${name}. Read it before you hand it on.`);
  }
};
