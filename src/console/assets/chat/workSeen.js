// How much of the work a person sees above an answer (Settings, "How much of the work you see"), and what the AI was thinking.
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { FOLDED_WORK } from "../look/keys.js";
import { rows } from "./server.js";
import { tookWords } from "./turns.js";
import { stateOf, stepLine } from "./workFacts.js";
import { steps } from "./workView.js";

/** A step that needs the eye of a person stands there with every choice: it did not run, it failed, nobody knows how it ended,
 *  it was only a preview, or it asked the person something. */
const matters = (finished) => (step) => !(finished ? ["completed"] : ["completed", "pending", "in_progress"]).includes(stateOf(step)) || /^ask_user\b/.test(step.text)
  || stepLine(step).startsWith("Preview only");

/** @param {string} id of this answer. It keeps an open line open in the next drawing
 *  @param {boolean} again the person can ask for a refused step once more */
export function work(list, id, finished, task, again) {
  const amount = chosen("look.steps");
  if (amount !== "answer") return steps(list, finished && amount !== "every", id, task, again);
  const seen = list.filter(matters(finished)), hidden = list.filter((step) => !seen.includes(step));
  return html`${steps(seen, false, id, task, again)}${hidden.length > 0 && html`<details class="c-work c-unseen" id="${id}"><summary>${
    hidden.length === 1 ? "1 step is not shown." : `${hidden.length} steps are not shown.`} <b>Show them</b></summary>${steps(hidden, false, id, task, again)}</details>`}`;
}

export const workActs = {
  /** The key for the steps. It opens the last folded ones and brings their line into sight, for a long answer can stand below them. */
  "show-work"(_, __, api) {
    const work = [...document.querySelectorAll(FOLDED_WORK)].at(-1);
    if (!work) return;
    work.open = !work.open;
    work.firstElementChild.scrollIntoView({ block: "nearest" });
    api.say(work.open ? "The steps are open." : "The steps are closed.");
  }
};

/* ---- what the AI was thinking: it comes from the record when somebody opens the line ---- */

const kept = new Map(), reading = new Set();
export const forgetThoughts = () => kept.clear();

/** GPT puts the title of a part between stars. */
const said = ({ text, cut, gone }) => html`${text ? html`<div class="c-thinking" tabindex="0" role="region" aria-label="What it was thinking">${text.replace(/^\*\*(.+?)\*\*/gm, "$1")}</div>` : ""}${
  cut && html`<p>The rest stands in the record.</p>`}${gone && html`<p>AMC does not keep ${text ? "all of it" : "it"} any more.</p>`}`;

/** These companies keep the thinking itself back and write a few lines about it. */
const SUMMARISES = /^(?:anthropic|openai(?:-responses)?|gemini(?:-audio)?)$/;
/** The folded line above a finished answer. thought: the row that ends this answer, when the record holds some thinking. */
export const thinking = ({ thought, thinking: took }, { provider } = {}) => thought && chosen("look.steps") !== "answer" && html`<details class="c-work" id="c-thought-${thought.slice(0, 16)}"
  data-thought="${thought}"><summary>${took ? `Thought for ${tookWords(took)}` : "What it was thinking"}</summary>${SUMMARISES.test(provider ?? "") && html`<p>The company writes this summary. It says what the AI thought about. What the AI did stands in the steps.</p>`}<div>${kept.has(thought) ? said(kept.get(thought)) : html`<p>AMC reads the record…</p>`}</div></details>`;

/** After such a line was opened, also by a new drawing. */
export async function readThoughts({ target }, api) {
  const { thought } = target.dataset ?? {};
  if (!thought || !target.open || kept.has(thought) || reading.has(thought)) return;
  reading.add(thought);
  let shown;
  try {
    const { thoughts } = await rows(api.state.open, thought);
    if (api.state.signedOut) return;
    kept.set(thought, thoughts);
    shown = said(thoughts);
  } catch {
    shown = html`<p>AMC could not read it. Close this line and open it again.</p>`;
  } finally {
    reading.delete(thought);
  }
  const place = document.getElementById(target.id)?.lastElementChild; // the page can have been drawn anew
  if (!place) return;
  fill(place, shown);
  api.say(kept.has(thought) ? "What it was thinking stands here now." : place.textContent);
}
