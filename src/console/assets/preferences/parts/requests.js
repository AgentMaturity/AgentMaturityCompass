// Requests of people for their data. The work itself is done in a terminal, where AMC asks for the name that nobody else sees.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { time } from "../../self/facts.js";
import { close, command } from "../../self/parts.js";

const isOwner = (me) => me.roles?.includes("OWNER") === true;
const KINDS = { access: "Wants to see their data", erasure: "Wants their data deleted", "rectification-note": "Says that something is wrong" };
const kindOf = ({ kind }) => KINDS[kind] ?? "AMC cannot check this one";

function due({ openedTs, done }) {
  if (done) return "Answered";
  const day = new Date(openedTs);
  day.setMonth(day.getMonth() + 1);
  return `${day.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}${Date.now() > day ? ", too late" : ""}`;
}
function state({ requests, simple }) {
  const open = requests.filter((one) => !one.done).length;
  const main = requests.length === 0 ? "Nobody has asked for their data here." : open === 0 ? "All are answered." : `${open} still ${open === 1 ? "needs" : "need"} an answer. In the EU the law gives one month.`;
  return simple > 0 ? `${main} ${simple} more without a signed record: amc vault dsar list.` : main;
}

export const requests = {
  id: "requests", group: "records",
  load: async (me) => isOwner(me) ? apiNativeRequest("/api/v1/keeping/requests") : {},
  lines: (data, { me }) => !isOwner(me) || !data?.requests ? [] : [
    { title: "Requests from people", text: state(data), pro: true, find: "gdpr dsar subject access erasure privacy data request person", control: btn("How to take one in", { act: "requests-how" }) }
  ],
  more: (data) => data?.requests?.length > 0 && html`<div class="pro">${table(["What", "Came in", "Due", "What you can do"], data.requests.map((one) => [
    kindOf(one), time(one.openedTs), due(one), one.next === null ? "Nothing more" : btn("Show the next step", { act: "requests-next", val: one.id })]))}</div>`,
  acts: {
    "requests-how": (_, __, api) => api.ask("A person asks for their data", "In a terminal, in the workspace. AMC asks for the name or the address of the person, and keeps only a fingerprint of it.",
      html`${command("amc vault dsar open access", "The person wants to see what is there.")}${command("amc vault dsar open erasure", "The person wants it deleted. Two other people have to agree.")}
        ${command("amc vault dsar open rectification-note", "The person says that something is wrong.")}${close()}`),
    "requests-next": (id, _, api) => {
      const one = api.state.data.requests.requests.find((request) => request.id === id);
      api.ask("The next step", `${kindOf(one)}. In a terminal, in the workspace.`, html`${command(one.next, "Goes on with this request.")}${command(`amc vault dsar report ${id}`, "Shows what was done so far.")}${close()}`);
    }
  }
};
