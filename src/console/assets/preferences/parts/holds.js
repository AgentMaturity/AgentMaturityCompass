// "Do not delete": what must stay while a case is open. AMC then refuses every way to delete it, also in a terminal.
import { apiNativeRequest } from "../../api.js";
import { html } from "../../look/html.js";
import { btn } from "../../look/kit.js";
import { table } from "../../look/parts/table.js";
import { time } from "../../self/facts.js";
import { note } from "./note.js";

const PATH = "/api/v1/keeping/holds";
const isOwner = (me) => me.roles?.includes("OWNER") === true;
const send = (api, path, body) => apiNativeRequest(path, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });

const whatOf = ({ what }) => what.kind === "everything" ? "Everything here" : what.kind === "chat" ? html`The chat “<span data-named>${what.name}</span>”` : "A part of the records";
function state(data) {
  if (data === undefined) return "Looking…";
  if (!data?.holds) return "AMC cannot read what must not be deleted now. Until it can, it deletes nothing.";
  if (data.unknown > 0) return `AMC cannot check the signature of ${data.unknown} older entr${data.unknown === 1 ? "y" : "ies"}, so it deletes nothing at all.`;
  if (data.holds.length === 0) return "Nothing is held. While a case is open, AMC can refuse to delete anything.";
  return data.holds.some((one) => one.what.kind === "everything") ? "Nothing here can be deleted until an owner ends this." : "What stands below cannot be deleted until it ends.";
}

const form = ({ chats }) => html`<form class="s-form" data-act="holds-place" autocomplete="off">
  <label for="hold-what">What must stay</label>
  <select id="hold-what" name="chat"><option value="">Everything here</option>${chats.map(({ number, name }) => html`<option data-named value="${number}">The chat “${name}”</option>`)}</select>
  <label for="hold-why">Why</label>
  <input id="hold-why" name="reason" required minlength="3" maxlength="500" placeholder="Case 4711, asked for by the auditors" aria-describedby="hold-why-note">
  <p id="hold-why-note">Your name, the day and this reason go into the signed list.</p>
  <div class="actions"><button type="submit" class="btn go">Keep it</button>${btn("Cancel", { act: "amc-shut", quiet: true })}</div></form>`;

async function place(_, field, api) {
  const value = (name) => field.elements.namedItem(name).value.trim();
  const list = await send(api, PATH, { reason: value("reason"), ...(value("chat") && { chat: value("chat") }) });
  api.shut();
  note(api, "holds", list);
  api.toast("AMC keeps it from now on.");
}

const ending = (id) => html`<form class="s-form" data-act="holds-end" data-val="${id}" autocomplete="off">
  <label for="hold-word">Your password in AMC</label>
  <input id="hold-word" name="password" type="password" autocomplete="current-password" required maxlength="1024">
  <div class="actions"><button type="submit" class="btn">End it</button>${btn("Leave it", { act: "amc-shut", quiet: true })}</div></form>`;

async function end(id, field, api) {
  const word = field.elements.namedItem("password"), password = word.value;
  word.value = "";
  const list = await send(api, `${PATH}/end`, { id, password });
  api.shut();
  note(api, "holds", list);
  api.toast("It has ended. Deleting works again as before.");
}

export const holds = {
  id: "holds", group: "records",
  load: async (me) => isOwner(me) ? apiNativeRequest(PATH) : {},
  lines: (data, { me }) => !isOwner(me) ? [] : [
    { title: "Do not delete", text: state(data), pro: true, find: "legal hold case court freeze keep evidence litigation stop deletion", control: btn("Keep something", { act: "holds-ask", off: !data?.holds }) }
  ],
  more: (data) => {
    if (!data?.holds?.length) return false;
    const dated = data.holds.some((one) => one.untilTs !== null); // Only a command gives one an end.
    return html`<div class="pro">${table(["What", "Why", "Who", "Since", ...(dated ? ["Until"] : []), "End"], data.holds.map((one) => [
      whatOf(one), one.reason, one.by, time(one.sinceTs), ...(dated ? [one.untilTs === null ? "Somebody ends it" : time(one.untilTs)] : []),
      btn("End it", { act: "holds-ending", val: one.id })]))}</div>`;
  },
  acts: {
    "holds-ask": (_, __, api) => api.ask("What must not be deleted?", "AMC then refuses every way to delete it, for everybody and also in a terminal. New copies still work.", form(api.state.data.holds)),
    "holds-place": place,
    "holds-ending": (id, _, api) => {
      const one = api.state.data.holds.holds.find((hold) => hold.id === id);
      api.ask("End this?", html`${whatOf(one)} can be deleted again afterwards. Reason until now: ${one.reason}`, ending(id));
    },
    "holds-end": end
  }
};
