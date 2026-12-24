// "My own yes is enough to run a command": the question that comes when a second person joins, on House rules and Home.
import { apiNativeRequest } from "../api.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { issue, stillHere } from "../self/reads.js";

export const PATH = "/api/v1/policy/ai-rules";
export const ask = (api, body) => apiNativeRequest(PATH, { method: "POST", nativeCsrfToken: api.me.nativeCsrfToken, body });
const REFUSALS = ["RULES_NOT_TRUSTED", "PLAN_FIXES_LIST", "NOTHING_TO_CHANGE", "NOT_POSSIBLE", "CONFIRM_WEAKER", "CHANGE_STOPPED", "RULES_CHANGED"];
/** AMC's own refusals say why and what to do. Anything else gets the words that every page has for it. */
export const why = error => REFUSALS.includes(error.code) ? error.message : issue(error);

export const ownYesQuestion = busy => html`<section class="card y-said" aria-label="Your own yes">
  <p>Your own yes is enough to run a command here. Should it be two again?</p>
  <div class="actions">${btn("Two again", { act: "ownYes", val: "two", off: busy })}${btn("Keep it", { act: "ownYes", val: "keep", off: busy })}</div></section>`;

/** Two again makes AMC stricter, so the button is the answer. Returns what AMC says about it. */
export async function answerOwnYes(value, api) {
  if (!await stillHere(api)) return "";
  try {
    const seen = await ask(api, { change: { ownYes: value } });
    if (!seen.signed) await ask(api, { change: { ownYes: value }, approve: seen.digest, confirmed: [] });
    return value === "two" ? "From now on two people have to say yes to a command." : "Your own yes stays enough to run a command.";
  } catch (error) { return why(error); }
}
