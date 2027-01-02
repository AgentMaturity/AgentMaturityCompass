// "What was this AI told?" under an answer: every part that went to the AI, word for word, with who wrote it. AMC reads
// it from the signed record of the chat when a person asks for it, and keeps nothing of it here.
import { btn } from "../look/kit.js";
import { html } from "../look/html.js";
import { now } from "./flow.js";
import { saveText } from "./save.js";
import { toldFor } from "./server.js";

/** The one that is open. It goes when the box shows something else. */
let open = null;

const signed = ({ number, id, sha256 }) => html`<p class="c-small pro">Signed row ${number}, ${id}<br>Checksum of everything in that row: ${sha256}</p>`;
const part = ({ title, from, text, length, notes, row }) => html`<details><summary><strong>${title}</strong><small>${from}${length !== null && `, ${length.toLocaleString("en-US")} characters`}</small></summary>
  ${notes.map((note) => html`<p class="c-small">${note}</p>`)}${text !== null && html`<pre tabindex="0" aria-label="${title}, word for word"><bdi>${text}</bdi></pre>`}${signed(row)}</details>`;

const sheet = (content, buttons = "") => [html`<article class="paper c-page c-told" tabindex="0" aria-label="What this AI was told"><h2 tabindex="-1">What was this AI told?</h2>${content}</article>
  <div class="actions">${buttons}${btn("Close", { act: "amc-shut", quiet: true })}</div>`, { label: "What this AI was told", look: "c-sheet" }];

const draw = (api) => api.show(...sheet(html`${open.says.map((words) => html`<p>${words}</p>`)}
  <p>These are the words that went to the AI. They do not show whether it followed them.</p>
  <div class="c-parts">${open.parts.map(part)}</div>`, btn("Save as a file", { act: "told-save", icon: "save", go: true })));

async function told(index, _, api) {
  const { task, turns } = now(api.state), { n } = turns[index];
  open = null;
  api.show(...sheet(html`<p role="status">AMC reads the record of this chat. This can take some seconds.</p>`));
  const box = document.querySelector(".c-told");
  let found = null, why = "";
  try { found = await toldFor(task.taskId, n); } catch (error) { why = error?.message || "AMC did not answer. Try again."; }
  // The person can have closed the box or opened another one while AMC was reading.
  if (!box.isConnected || !box.closest("dialog")?.open) return;
  if (found === null) { api.show(...sheet(html`<p role="alert">${why}</p>`)); return; }
  open = found;
  draw(api);
}

function keep(api) {
  saveText(open.file.name.replace(/\.md$/, ""), open.file.text);
}

export const acts = {
  told,
  "told-save": (_, __, api) => open.aboutYou
    ? api.ask("Save it with what AMC keeps about you?", "What AMC keeps about you stands in this text. Look at it before you pass the file on.",
      html`${btn("Go back", { act: "told-back" })}${btn("Save the file", { act: "told-yes", go: true })}`)
    : keep(api),
  "told-back": (_, __, api) => draw(api),
  "told-yes": (_, __, api) => { keep(api); draw(api); }
};
