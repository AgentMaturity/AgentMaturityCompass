// How strong a record is: a mark, a name and one sentence. The more ink in the mark, the stronger the evidence. The
// server decides which one a record has (src/evidence/recordStrength.ts). A page only draws it.
import { html } from "../html.js";

/** From strong to weak. "made" stands beside the scale, "none" is for something that is not there. */
export const STRENGTHS = {
  checked: ["Checked by an outsider", "Someone outside your team checked the copy that was brought in, and signed it."],
  seen: ["Recorded by AMC", "AMC was there and recorded it as it happened."],
  told: ["Another program said so", "Another program reported this. AMC did not see it itself."],
  said: ["A person said so", "Someone typed or decided this. AMC recorded who and when."],
  made: ["Made-up data", "It shows how AMC works. It says nothing about real work."],
  none: ["Not checked yet", "Nobody measured anything here."]
};

const known = (kind) => (Object.hasOwn(STRENGTHS, kind) ? kind : "none");
/** The name of a mark. A strength that this page does not know yet is not made stronger than it is. */
export const strengthName = (kind) => STRENGTHS[known(kind)][0];
export const strengthText = (kind) => STRENGTHS[known(kind)][1];

const ART = {
  none: html`<circle cx="12" cy="12" r="8.6" stroke-dasharray=".1 5.3"/>`,
  said: html`<circle cx="12" cy="12" r="8.6" stroke-dasharray="3.6 5.4"/>`,
  told: html`<circle cx="12" cy="12" r="8.6" stroke-dasharray="3.6 5.4"/><path d="M9 9.4h6v5.2H9ZM9 11.2h6" stroke-width="1.5"/>`,
  made: html`<path d="M12 20.6A8.6 8.6 0 0 1 12 3.4"/><path d="M14.94 3.92A8.6 8.6 0 0 1 14.94 20.08" stroke-dasharray=".1 5"/><path
    d="M7.2 12.8 12 8M8.2 16.2l3.8-3.8" stroke-width="1.5"/>`,
  seen: html`<circle cx="12" cy="12" r="8.6"/><circle cx="12" cy="12" r="3.6" fill="currentColor" stroke="none"/>`,
  checked: html`<path fill="currentColor" stroke="none" fill-rule="evenodd" d="M12 2.4a9.6 9.6 0 1 0 0 19.2 9.6 9.6 0 0 0 0-19.2Zm5.2
    7.7-6 6.5a1.1 1.1 0 0 1-1.6 0l-2.9-2.9 1.6-1.6 2.1 2.1 5.2-5.6Z"/>`
};

/** The mark alone. It is hidden from screen readers, so write its name beside it. */
export const mark = (kind, size = 24) => html`<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ART[known(kind)]}</svg>`;
