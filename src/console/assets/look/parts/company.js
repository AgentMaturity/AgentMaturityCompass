import { html } from "../html.js";

/** The line of the company and whom to ask, on Home, in the settings and before the sign-in. Text only: an address in it is never a link. */
export const companyLine = (message) => message && html`<p class="org-line" dir="auto">${message.text}${message.contact && html` <strong>Ask: ${message.contact}</strong>`}</p>`;
