// Parts made of words: the headline of a page, the way back, a list of facts.
import { html } from "../html.js";
import { address } from "../kit.js";
import { sign } from "./signs.js";

/** Two short sentences: what you know is quiet, what is new is bright. */
export const lede = (known, fresh = "", more = "") => html`<header class="lede"><h1 tabindex="-1">${
  known && html`<span class="${fresh ? "dim" : ""}">${known}</span> `}${fresh && html`<span>${fresh}</span>`}</h1>${
  more && html`<p class="sub">${more}</p>`}</header>`;

export const back = (to, words) => html`<a class="back" href="${address(to)}">${sign("back", 18)}<span>${words}</span></a>`;
export const link = (to, words) => html`<a class="link" href="${address(to)}">${words}</a>`;

/** [[name, value]]. A value is a text or a result of `html`. */
export const facts = (list) => html`<dl class="facts">${list.filter(Boolean).map(([name, value]) =>
  html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`;
