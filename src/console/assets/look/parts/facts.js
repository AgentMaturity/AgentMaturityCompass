// Parts made of words: the headline of a page, the way back, a list of facts, a table, a closed group.
import { html } from "../html.js";
import { address } from "../kit.js";
import { sign } from "./signs.js";

/** Two short sentences: what you know is quiet, what is new is bright. */
export const lede = (known, fresh = "", more = "") => html`<header class="lede"><h1 tabindex="-1">${
  known && html`<span class="${fresh ? "dim" : ""}">${known}</span> `}${fresh && html`<span>${fresh}</span>`}</h1>${
  more && html`<p class="sub">${trustFirst(more)}</p>`}</header>`;

export const back = (to, words) => html`<a class="back" href="${address(to)}">${sign("back", 18)}<span>${words}</span></a>`;
export const link = (to, words) => html`<a class="link" href="${address(to)}">${words}</a>`;

/** The page Folders, where an owner trusts a folder. It leads back to where the person is now. */
export const toFolders = () => {
  const { pathname = "", search = "" } = globalThis.location ?? {}, here = `./${pathname.split("/").at(-1)}${search}`;
  return `./folders?back=${encodeURIComponent(here)}`;
};
/** AMC's sentences about a folder that nobody trusts yet end with the command for a terminal. On a page a link stands there. */
const COMMAND = /\s*In a terminal: amc trust workspace\.?$/;
export const trustFirst = (text) => COMMAND.test(text) ? html`${text.replace(COMMAND, "")} ${link(toFolders(), "Open Folders")}` : text;

/** [[name, value]]. A value is a text or a result of `html`. */
export const facts = (list) => html`<dl class="facts">${list.filter(Boolean).map(([name, value]) =>
  html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl>`;

export const points = (list) => html`<ul class="points">${list.map((text) => html`<li>${text}</li>`)}</ul>`;

/** A table that scrolls in its own frame. The first cell of a row names the row. */
export const table = (heads, rows, label) => html`<div class="table-wrap" tabindex="0" role="region" aria-label="${label}"><table>
  <thead><tr>${heads.map((head) => html`<th scope="col">${head}</th>`)}</tr></thead>
  <tbody>${rows.map(([first, ...rest]) => html`<tr><th scope="row">${first}</th>${rest.map((cell) => html`<td>${cell}</td>`)}</tr>`)}</tbody>
  </table></div>`;

/** A closed group. `inside` stands there from the start, or a page fills [data-group] when a person opens it. */
export const group = (id, title, inside) => html`<details class="group" id="${id}"><summary>${title}</summary><div data-group>${inside}</div></details>`;
