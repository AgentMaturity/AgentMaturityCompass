// The eight products and A4 in the chat: a quiet row under the box of a new chat, and a list behind the button "AMC" of
// every message box. Both open the card beside the chat (card.js).
import { fill, html } from "../../look/html.js";
import { ico, needle } from "../../look/icons.js";
import { menu } from "../menus.js";
import { cardOf, readCards } from "./cards.js";
import { STATES, SURFACES, surfaceOf } from "./words.js";

const QUIET = "AMC’s own tools. Point at one to see what it answers.";

const mark = (id) => { const card = cardOf(id); return card && html`<i class="s-mark is-${card.state}"></i><span class="sr">${STATES[card.state]}. ${card.brief}</span>`; };

export const dock = () => html`<section class="s-dock" aria-label="AMC’s own tools">
  <div class="s-row glass">${SURFACES.map(({ id, icon, name, asks }) => html`<button type="button" class="s-tile" id="s-tile-${id}" data-act="surface" data-val="${id}">${
    ico(icon, 24)}<span>${name}</span><span class="sr">${asks}</span><span class="s-state" data-state-of="${id}">${mark(id)}</span></button>`)}</div>
  <p class="s-line" aria-hidden="true">${QUIET}</p></section>`;

const paint = () => { for (const place of document.querySelectorAll("[data-state-of]")) fill(place, html`${mark(place.dataset.stateOf)}`); };
const briefs = () => { for (const place of document.querySelectorAll("[data-brief-of]")) place.textContent = cardOf(place.dataset.briefOf)?.brief ?? ""; };

/** After every drawing: the marks, once AMC has said them, and the line that follows the pointer and the focus. */
export function followDock() {
  const row = document.querySelector(".s-dock .s-row"), line = document.querySelector(".s-dock .s-line");
  if (!row || !line) return;
  const tell = ({ target }) => {
    const id = target.closest?.(".s-tile")?.dataset.val, card = id && cardOf(id);
    line.textContent = id ? `${surfaceOf(id).asks}${card ? ` ${card.brief}.` : ""}` : QUIET;
  };
  const calm = () => { const at = row.querySelector(".s-tile:focus-visible"); if (at) tell({ target: at }); else line.textContent = QUIET; };
  row.addEventListener("pointerover", tell);
  row.addEventListener("focusin", tell);
  row.addEventListener("pointerleave", calm);
  row.addEventListener("focusout", calm);
  void readCards().then(paint);
}

/** In every message box. */
export const surfacesPill = html`<button type="button" class="c-pill s-open" data-act="surfaces" aria-label="AMC’s own tools">${needle(17)}<span>AMC</span></button>`;

function openList(_, button, api) {
  menu(api, button, "AMC’s own tools", SURFACES.map(({ id, icon, name, short }) => html`<button type="button" data-act="surface" data-val="${id}">${
    ico(icon)}<span><strong>${name}</strong><small>${short}</small></span><em class="s-brief" data-brief-of="${id}">${cardOf(id)?.brief}</em></button>`), "s-list");
  void readCards().then(briefs);
}

export const dockActs = { surfaces: openList };
