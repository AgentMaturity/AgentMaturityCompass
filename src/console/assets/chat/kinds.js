// The buttons above the first question: the AI that a person chose for a kind of work. AMC never guesses the kind.
import { html } from "../look/html.js";
import { known, nameOf, offerOf, same } from "./ais.js";
import { available } from "./flow.js";
import { take } from "./menus.js";

const KINDS = { write: "Text", research: "Research", code: "Code", data: "Numbers", plan: "Plan" };
const WORK = { write: "texts", research: "research", code: "code", data: "numbers", plan: "plans" };
const chosen = ({ start }, kind) => start?.work?.[kind];

/** Only the kinds that have an AI of their own. */
export function kinds({ can, ai, kind }) {
  const own = Object.keys(KINDS).filter((one) => chosen(can, one));
  return own.length > 0 && html`<div class="pills c-kinds" role="group" aria-label="What kind of work is it?">${own.map((one) =>
    html`<button type="button" class="pill" data-act="kind" data-val="${one}" aria-pressed="${
      String(kind === one && Boolean(ai) && same(ai, chosen(can, one)))}">${KINDS[one]}</button>`)}</div>`;
}

export const acts = {
  async kind(kind, _, api) {
    const { can, ai } = api.state, own = known(chosen(can, kind));
    if (!available(can, own)) {
      const offer = offerOf(can, own), why = offer?.refused ? "is not allowed by the rules here"
        : offer?.credential?.configured === false ? "has no key now" : "is not available here now";
      return api.toast(`The AI for ${WORK[kind]} ${why}. ${ai ? `${nameOf(ai)} answers` : "Choose another one"}.`);
    }
    api.set({ kind });
    return take(api, own);
  }
};
