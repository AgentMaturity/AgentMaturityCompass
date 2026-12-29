import { html } from "../html.js";
import { companyOf, recall } from "../../chat/ais.js";

export const refused = "Not allowed by the rules here";
export const rulesNotice = "The rules of this workspace do not allow this AI yet. Nothing was sent. An owner can allow it under House rules.";
export const allow = owner => owner && html`<a class="link" href="./house-rules#allowed-ais">Allow it</a>`;
const openRules = html`<a class="link" href="./house-rules#allowed-ais">Open House rules</a>`;
export const renew = message => html`${message} ${openRules}`;
/** Why the rules refuse an AI: it has another address than the one on the list, or the list does not name it. `offer`: what AMC says about it. */
export const whyRefused = offer => offer?.addressChange ?? refused;
/** What helps, beside these words: an owner renews the list, or allows the AI. */
export const wayOut = (offer, owner) => offer?.addressChange ? openRules : allow(owner);
/** True when an owner signed a list of the AIs that may be asked here. Nothing else can answer then, whoever connects it. */
export const ruled = can => can.providers.some(p => p.refused === "rules");
/** Which AIs the rules allow, and which of a person's own AIs they refuse. */
export function unavailable(can) {
  if (!ruled(can)) return "";
  const names = [...new Set(can.providers.filter(p => !p.refused && p.id !== "stub").map(({ id }) => companyOf({ provider: id })))];
  const mine = new Set(recall().map(ai => ai.provider));
  const moved = can.providers.filter(p => p.refused === "rules" && p.addressChange);
  return html`${moved.map(p => html`<p class="u-tell">${renew(p.addressChange)}</p>`)}${
    (names.length > 0 || !moved.length) && html`<p class="u-tell">${names.length ? `The rules here allow ${names.join(", ")}.` : "The rules here allow no real AI yet."} ${
    can.owner && !moved.length && html`<a class="link" href="./house-rules#allowed-ais">Change the list</a>`}</p>`}${
    can.providers.filter(p => p.refused === "rules" && !p.addressChange && (mine.has(p.id) || p.credential?.configured || p.plan)).map(({ id }) => html`<p class="u-tell">${id === "stub" ? "AMC’s practice AI" : id === "openai-responses" ? "OpenAI Responses"
      : id === "gemini-audio" ? "Gemini Audio" : companyOf({ provider: id })} · ${refused} ${allow(can.owner)}</p>`)}`;
}
