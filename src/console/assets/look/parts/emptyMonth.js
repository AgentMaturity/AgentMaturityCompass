import { html } from "../html.js";

export const emptyMonth = () => html`<div class="l-days" aria-hidden="true">${Array.from({length:31},()=>html`<i class="next"></i>`)}</div>`;
