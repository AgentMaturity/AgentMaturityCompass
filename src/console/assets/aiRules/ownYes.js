// "My own yes is enough": the question that comes when a second person joins, on House rules and Home.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { issue, stillHere } from "../self/reads.js";

export const PATH = "/api/v1/policy/ai-rules";
export const ask = (api, body) => apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });
const REFUSALS = ["RULES_NOT_TRUSTED", "PLAN_FIXES_LIST", "NOTHING_TO_CHANGE", "NOT_POSSIBLE", "CONFIRM_WEAKER", "CHANGE_STOPPED", "RULES_CHANGED", "PASSWORD_WRONG", "TOO_MANY_TRIES", "PASSWORD_NOT_PRIVATE", "ACCOUNT_NEEDED"];
/** AMC's own refusals say why and what to do. Anything else gets the words that every page has for it. */
export const why = error => REFUSALS.includes(error.code) ? error.message : issue(error);

const DOES = { commands: "run a command", web: "open web pages" }, all = kinds => kinds.map(kind => DOES[kind]).join(" and to ");
export const ownYesQuestion = (kinds, busy) => html`<section class="card y-said" aria-label="Your own yes">
  <p>Your own yes is enough to ${all(kinds)} here. Should it be two again?</p>
  <div class="actions">${btn("Two again", { act: "ownYes", val: `two ${kinds.join(" ")}`, off: busy })}${btn("Keep it", { act: "ownYes", val: `keep ${kinds.join(" ")}`, off: busy })}</div></section>`;

/** Two again makes AMC stricter, so the button is the answer. Returns what AMC says about it. */
export async function answerOwnYes(value, api) {
  if (!await stillHere(api)) return "";
  const [answer, ...kinds] = value.split(" ");
  try {
    for (const kind of kinds) {
      const change = { ownYes: answer, for: kind }, seen = await ask(api, { change });
      if (!seen.signed) await ask(api, { change, approve: seen.digest, confirmed: [] });
    }
    return answer === "two" ? `From now on two people have to say yes when an agent wants to ${all(kinds)}.` : `Your own yes stays enough to ${all(kinds)}.`;
  } catch (error) { return why(error); }
}
