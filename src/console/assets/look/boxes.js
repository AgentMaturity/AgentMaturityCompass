// What stands over a page: one box at a time (a menu, a question, a sheet), a short note at the bottom, and the voice
// that reads results to people who cannot see them. frame.js puts the three elements into the page once.
import { fill, html } from "./html.js";
import { btn } from "./kit.js";
import { ico } from "./icons.js";
import { hide as covered, isCovered } from "./coverRule.js";
import { trustFirst } from "./parts/facts.js";

export const BOXES = html`<dialog id="pop"><div class="pop-in"></div></dialog>
  <section id="toast" aria-label="Note" hidden></section><p id="live" class="sr" aria-live="polite"></p>`;
const NOTE_STAYS = 4000, NOTE_WITH_BUTTON = 12_000; // milliseconds
const part = (id) => document.getElementById(id);

/* ---- finding a control again ---- */

const CONTROLS = 'a[href], button, input, textarea, select, summary, [tabindex="0"]';
const nameOf = (element) => [element.tagName, element.id, element.getAttribute("href"), element.dataset.act, element.dataset.val,
  element.getAttribute("aria-label")].join("|");
/** Only what is drawn counts: the narrow and the wide form of a page can hold the same control twice, and one is hidden. */
const allWith = (name) => [...document.querySelectorAll(CONTROLS)]
  .filter((element) => nameOf(element) === name && element.getClientRects().length > 0); // a place is asked for last: that is slow in a long chat

/** Remembers a control, or a heading or a row that has an id. The function it returns finds it again, also when that part of the page was drawn anew. */
export function bookmark(control) {
  if (!control?.matches(CONTROLS)) return () => control?.id ? document.getElementById(control.id) ?? undefined : undefined;
  const name = nameOf(control);
  const at = Math.max(0, allWith(name).indexOf(control)); // the page was drawn anew before AMC came here: the first one of this name
  return () => (control.isConnected ? control : allWith(name)[at]);
}

/* ---- the voice and the note ---- */

/** Reads a short text aloud to a person with a screen reader. Nobody sees it. An element is read as it stands then: a name that is covered is not said. */
let speech;
export function say(text) {
  clearTimeout(speech);
  part("live").textContent = "";
  // A text that follows an empty one is always read, also when it is the same as before.
  speech = setTimeout(() => { part("live").textContent = text?.textContent ?? text; }, 60);
}

let hide = 0;
/** A short note at the bottom of the window. `stay`: until the person closes it, for a failure or for words to act on. `button`: from kit.js, such as Undo. */
export function toast(text, { stay = false, button } = {}) {
  const note = part("toast");
  clearTimeout(hide);
  fill(note, html`<span>${trustFirst(text)}</span>${button}${stay && html`<button type="button" class="icon-btn" data-act="amc-quiet"
    aria-label="Close">${ico("close", 20)}</button>`}`);
  note.hidden = false;
  if (!stay) hide = setTimeout(quiet, button ? NOTE_WITH_BUTTON : NOTE_STAYS);
  say(note.querySelector("span"));
}
/** A signed-out page must also clear the dialog, the last notice and any pending announcement. */
export function clearBoxes() {
  shut();
  fill(part("pop").querySelector(".pop-in"), html``);
  quiet();
  clearTimeout(speech);
  part("live").textContent = "";
  part("toast").textContent = "";
}

export function quiet() {
  part("toast").hidden = true;
}

/**
 * Copies a text and says so. Without the permission of the browser it says what to do instead.
 * @param {string} text
 * @param {{ button?: Element, rich?: string }} options button: shows a tick for a moment. rich: the same as HTML, so that
 *   a heading stays a heading in a letter or a mail
 */
export async function copy(text, { button, rich } = {}) {
  const kind = (type, content) => ({ [type]: new Blob([content], { type }) });
  try {
    if (rich && globalThis.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({ ...kind("text/plain", text), ...kind("text/html", rich) })]);
    } else await navigator.clipboard.writeText(text);
  } catch {
    toast("This window did not let AMC copy. Mark the text and copy it yourself.", { stay: true });
    return false;
  }
  if (isCovered() && covered(text) !== text) toast("Copied. The copy has the true words."); else say("Copied");
  const draw = (name) => { const icon = button?.querySelector(".ico"); if (icon) icon.outerHTML = String(ico(name, 18)); };
  draw("check");
  setTimeout(draw, 1400, "copy");
  return true;
}

/* ---- the box ---- */

let opener = () => undefined;

/**
 * Opens a box over the page, or changes the open one. Esc, a press beside it and data-act="amc-shut" close it. Then the
 * control that opened it has the focus again.
 * @param {object} content a result of html`…`
 * @param {{ label: string, look?: string }} options label: the name of the box for a screen reader. look: its class
 */
export function show(content, { label, look = "" }) {
  const pop = part("pop");
  if (!pop.open) opener = bookmark(document.activeElement);
  pop.className = look;
  pop.setAttribute("aria-label", label);
  fill(pop.querySelector(".pop-in"), content);
  if (!pop.open) pop.showModal();
  // A page behind an open box is silent and dead. So the note and the voice move into the box.
  pop.append(part("toast"), part("live"));
  // First what the box is about, so that Enter does not answer a question which nobody has read yet.
  const panel = pop.querySelector(".pop-in");
  const first = panel.querySelector("[autofocus]:not(:disabled)") ?? panel.querySelector("h2[tabindex]")
    ?? panel.querySelector('a[href], button:enabled, input:enabled:not([type="hidden"]), select:enabled, textarea:enabled, summary');
  (first ?? pop).focus();
}

export function shut() {
  part("pop").close();
}

/** A question before something that cannot be taken back, or a short word that needs an answer. `buttons` from kit.js. */
export function ask(title, text, buttons = btn("Close", { act: "amc-shut" })) {
  show(html`<h2 tabindex="-1">${title}</h2><p>${text}</p><div class="actions">${buttons}</div>
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`,
  { label: title, look: "ask" });
}

/** Wires the box once. Called by frame.js when the elements stand in the page. */
export function startBoxes() {
  const pop = part("pop");
  pop.addEventListener("click", (event) => { if (event.target === pop) shut(); });
  pop.addEventListener("close", () => {
    if (pop.open) return; // another box has taken its place already
    document.body.append(part("toast"), part("live"));
    // The browser gives the focus back by itself. Only when the page was drawn anew behind the box, its old place is
    // gone, and the focus still stands in the closed box.
    const now = document.activeElement;
    if (now === document.body || pop.contains(now)) {
      opener()?.focus({ preventScroll: true });
      if (document.activeElement === document.body || pop.contains(document.activeElement)) {
        document.getElementById("main")?.focus({ preventScroll: true });
      }
    }
    fill(pop.querySelector(".pop-in"), html``); // nothing that a person typed into a box stays in the page
    // A field that has the focus back can still lack the caret: Chromium leaves it in the closed box, and letters are lost.
    const back = document.activeElement;
    if (back?.matches("input, textarea")) {
      back.blur();
      back.focus({ preventScroll: true });
    }
  });
}
