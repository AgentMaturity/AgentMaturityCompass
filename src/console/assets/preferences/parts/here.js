// The AMC on this computer: its version, a check of it, and where its things are.
import { apiGet } from "../../api.js";
import { readApi } from "../../hpKit.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { checks, locations } from "../facts.js";
import { note } from "./note.js";

/** One thing that needs a look: what is wrong, and the command that helps. */
const need = ({ serious, says, run, more }) => html`<div class="s-problem"><p>${serious && html`<strong>Put this right first. </strong>`}${says}</p>
  ${run ? cmd(run, null) : html`<p class="tiny">${more}</p>`}</div>`;

export const here = {
  id: "here", group: "computer",
  async load() {
    const [version, config] = await Promise.all([apiGet("/api/v1/health").then((health) => health.version), readApi("/api/v1/config/status").catch(() => null)]);
    return { version, config };
  },
  lines: (data) => [
    { title: "Version", text: `${data?.version ? `AMC ${data.version}. ` : ""}AMC does not look for a newer one.`, control: btn("Where to get AMC", { to: "https://agentmaturity.co/" }), find: "update upgrade release number about" },
    { title: "Check this AMC", text: "The check covers the set-up, the keys and the running parts.", result: data?.checked, control: btn("Check this AMC", { act: "here-check", go: true }), find: "doctor diagnose problem health broken repair" }
  ],
  more: (data, { origin }) => html`${data?.needs?.map(need)}${data?.needs?.some(({ run }) => run) && html`<p class="tiny">Type a command in a terminal, in the folder ${data.config?.workspace ?? "of this workspace"}.</p>`}
    ${data?.result?.length > 0 && html`<div class="pro block"><h3>What AMC checked</h3>
      ${table(["Result", "Check", "What to do"], data.result.map((row) => [row?.status, row?.message, row?.fixHint]))}</div>`}
    <div class="pro block"><h3>Where things are</h3><div class="card">${table(["What", "Where", "Details"], locations(data?.config, origin, data?.studio))}</div>
      ${data !== undefined && !data?.config && html`<p>AMC cannot read the workspace settings now.</p>`}${btn("Show gateway address", { act: "here-gateway" })}</div>
    ${cmd("amc doctor", "Checks the set-up, the keys and the running parts.")}${cmd("amc logs --lines 200", "The last 200 lines AMC wrote about itself.")}`,
  acts: {
    async "here-check"(_, __, api) {
      api.say("Checking this AMC…");
      const answer = await readApi("/api/v1/config/doctor").catch(() => null);
      const rows = Array.isArray(answer?.checks) ? answer.checks : null;
      note(api, "here", { result: rows, needs: answer?.needs ?? [], checked: checks(rows) });
    },
    async "here-gateway"(_, __, api) {
      const studio = await apiGet("/status").then((status) => status?.studio, () => null);
      if (!studio?.gatewayPort) return api.toast("AMC cannot read the gateway address now.");
      note(api, "here", { studio });
      api.say("The gateway address is in the table.");
    }
  }
};
