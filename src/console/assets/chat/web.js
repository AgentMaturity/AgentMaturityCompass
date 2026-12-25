// The web on or off in a chat that runs already. AMC goes on in a copy of the chat with the same words, as with another AI
// (send.js). So the change counts from the next message, and the signed record of the copy says if it may use the web.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { companyOf } from "./ais.js";
import { field } from "./bar.js";
import { now } from "./flow.js";
import { webAccess } from "./setup.js";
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

export const acts = { "web-on": (_, __, api) => change(api, true) };
