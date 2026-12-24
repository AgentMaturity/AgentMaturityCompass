// "For this whole chat": what holds for every answer of one new chat, for example "You are my editor." The words go out at
// the end of the first question, for everybody to read there, and stay in the chat like it. So a later message needs no
// field, and nothing about them stands in the settings of the chat. The line is also known to src/studio/nativeTaskNames.ts.
import { html } from "../look/html.js";
import { draft, keepDraft } from "./bar.js";

const LINE = "\n\nFor this whole chat:\n";
/** Where the words wait for a reload, beside the draft of a new chat. */
const WAIT = "new, for the whole chat";
const field = () => document.getElementById("c-whole");

/** The question without these words, for a name and for what looks at the question alone. */
export const questionIn = (text) => text.split(LINE, 1)[0] || text;

/** A field over the first message, in Pro and closed at first. */
export function wholeChat() {
  const words = draft(WAIT);
  return html`<details class="pro c-whole"${words && html` open`}><summary>For this whole chat</summary>
    <label class="sr" for="c-whole">For this whole chat</label>
    <textarea id="c-whole" rows="2" aria-describedby="c-whole-about" placeholder="For example: You are my editor. Answer with the changed text only.">${words}</textarea>
    <p class="small" id="c-whole-about">These words go out at the end of your first message and stay in the chat. For every chat, use About you.</p></details>`;
}
export function bindWhole(changed) {
  field()?.addEventListener("input", ({ target }) => { keepDraft(WAIT, target.value); changed(); });
}

/** The first question with the words behind it. A field that the person does not see, for example outside Pro, adds nothing. */
export function withWhole(question, clean = (text) => text.trim()) {
  const box = field(), words = box?.closest("details").getClientRects().length > 0 ? clean(box.value) : "";
  return question && words ? question + LINE + words : question;
}
/** The question has gone out, so these words are part of it now. */
export const wholeSent = () => keepDraft(WAIT, "");
