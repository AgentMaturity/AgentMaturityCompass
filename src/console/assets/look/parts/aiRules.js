import { html } from "../html.js";
import { companyOf } from "../../chat/ais.js";

export const refused = "Not allowed by the rules here";
export const rulesNotice = "The rules of this workspace do not allow this AI yet. Nothing was sent. An owner can allow it under House rules.";
export const allow = owner => owner && html`<a class="link" href="./house-rules#allowed-ais">Allow it</a>`;
export function unavailable(can) {
  return html`${can.providers.filter(p => p.refused === "rules" && (p.local || p.credential?.configured || p.plan))
    .map(({ id }) => html`<p class="u-tell">${id === "stub" ? "AMC’s practice AI" : id === "openai-responses" ? "OpenAI Responses"
      : id === "gemini-audio" ? "Gemini Audio" : companyOf({ provider: id })} · ${refused} ${allow(can.owner)}</p>`)}`;
}
