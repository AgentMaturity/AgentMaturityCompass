// The web on or off in a chat that runs already. AMC goes on in a copy of the chat with the same words, as with another AI
// (send.js). So the change counts from the next message, and the signed record of the copy says if it may use the web.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { companyOf, known } from "./ais.js";
import { field } from "./bar.js";
import { now } from "./flow.js";
import { onWeb, webAccess } from "./setup.js";
import { fitTo, fixed } from "./tune.js";

function change(api, web) {
  const view = now(api.state), { ai, task } = view;
  api.shut();
  if (!task || fixed(view, true)) return undefined;
  const as = web === (task.tools === "web") ? "" : web ? `From your next message on, ${companyOf(ai)} may look things up on the web.` : "From your next message on, the web is off in this chat.";
  api.draw({ web, next: as, fresh: false });
  field()?.focus();
  return fitTo(api, ai); // some AIs think in another way with the web
}

/** "Off" needs no question. Before "on" a person hears who chooses the search words, and from what. */
export function changeWeb(api, web) {
  const view = now(api.state);
  if (web === view.web || fixed(view, true) || (web && (!webAccess(view.can, view.ai).available || webAccess(view.can, view.ai).service))) return undefined;
  if (!web || view.task.tools === "web") return change(api, web);
  const company = companyOf(view.ai);
  return api.ask("Use the web in this chat?", `${company} can then look things up on the web for this chat. It chooses the search words from what you wrote.`,
    html`${btn("Use the web", { act: "web-on" })}${btn("Not now", { act: "amc-shut", quiet: true })}`);
}

/** What people write when something shall be looked up. AMC reads the words of the question for this line, and no AI gets anything for it.
 *  "Google" is also a name ("a Google Doc"), and "online" a word before others ("our online shop"): neither asks for a search. */
const LOOK_UP = new RegExp([
  /\b(?:look (?:it|this|that|them) up|look up(?! (?:to|at)\b)|google (?:it|this|that|them|whether|if|what|who|when|where|how)|(?:search|look|check) online)\b/,
  /\b(?:search (?:the )?(?:web|internet)|(?:search|look|check|find|read)\b[^.?!\n]{0,60}\b(?:on|in) the (?:web|internet)|the latest news|today's news)\b/,
  /\b(?:search|look|check|find|such|schau|sieh|recherchier|google)[a-zäöü]*\b[^.?!\n]{0,60}\b(?:im (?:web|netz|internet)\b|online(?=\s*(?:[,.;:?!)]|$)))/
].map(({ source }) => source).join("|"), "i");
/** Steps that stay in the folder. Any other one can have reached a web page. */
const HERE = /^(?:fs\.\w+|ls|glob|grep|todo|plan|plan_exit|skill\.load|amc_look|ask_user|folder_read)$/;
/** Under an answer to such a question, when the AI did not search. */
export function webLine(view, { you, say, steps }) {
  const { task, can, me, readOnly } = view;
  if (!say || !task || readOnly || task.helperId || task.trial || task.queue || onWeb(task) || !LOOK_UP.test(you) || !steps.every(({ text }) => HERE.test(text))) return "";
  const { available, place, service } = webAccess(can, known(task));
  return html`<p class="c-note">${ico("globe", 18)}<span>This AI did not look on the web. ${place ? owner(me) ? html`<a href="${place}">Choose who searches</a>` : "An owner chooses who searches, on the page Connections."
    : available && !service && !fixed(view, true) && btn("Use the web", { act: "use", val: "web", quiet: true })}</span></p>`;
}

export const acts = { "web-on": (_, __, api) => change(api, true) };
