// What changed in the settings that count for everybody here, below the settings themselves.
import { apiGet } from "../../api.js";
import { html } from "../../look/html.js";
import { btn, cmd } from "../../look/kit.js";
import { note } from "./note.js";

const when = (at) => new Date(at).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
const by = ({ who, through }) => who ? `${who}, ` : through === "terminal" ? "In a terminal, " : "";
const one = (change) => html`<li><h3>${change.title}</h3><p>From ${change.from} to ${change.to}.${change.weaker && " This made AMC less strict."}
  <br>${by(change)}${when(change.at)}</p>${btn("Open the record", { to: `./evidence?record=${encodeURIComponent(change.record)}`, quiet: true })}</li>`;

function said(data) {
  if (data === undefined) return "AMC reads its records…";
  if (data === null) return "AMC cannot read these records now.";
  const { changes: { length }, more, unread } = data;
  const lost = unread > 0 ? ` AMC left out ${unread === 1 ? "one record that does" : `${unread} records that do`} not pass the check.` : "";
  return `${length === 0 ? "Nobody changed a setting that counts for everybody here." : length + more === 1 ? "One change, as a signed record says." : `${length + more} changes, as signed records say.`}${lost}`;
}

export const changes = {
  id: "changes", group: "records",
  load: async () => (await apiGet("/api/v1/setting-changes")).data,
  lines: (data) => [{ title: "What changed here", text: said(data), find: "history log who changed audit earlier before",
    control: data?.changes?.length > 0 && btn(data.all ? "Hide them" : "Show them", { act: "changes-show" }) }],
  more: (data) => html`${data?.all && html`<ul class="y-lines">${data.changes.map(one)}</ul>${data.more > 0 && html`<p class="s-note">AMC shows the newest ${data.changes.length} here. The terminal shows all.</p>`}`}
    ${cmd("amc settings history", "The same in the terminal.")}`,
  acts: { "changes-show": (_, __, api) => note(api, "changes", { all: !api.state.data.changes.all }) }
};
