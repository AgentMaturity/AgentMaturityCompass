// A long result of a step. The chat holds its beginning and its end, with a mark between them that names the rest
// (src/session/spill/spillPolicy.ts). A person can open all of it here, or save it as a file.
import { fill, html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { saveText } from "./answers.js";
import { wholeResult } from "./server.js";

const MARK = /\n\[amc-spill\] output truncated: (\d+) bytes total, showing the first \d+ and last \d+ bytes\.\n\[amc-spill\] sha256=[a-f0-9]{64} is committed in this signed event\.\n\[amc-spill\] ([^\n]*)\n/;
/** The strict form also makes the address safe in a command that a person copies. */
const PLACE = "locator=(amc-spill:v[12]:[a-f0-9]{64}:[a-f0-9]{32}-[A-Za-z0-9._-]{1,64})";
const ADDRESS = new RegExp(`; ${PLACE}$`);
/** A command with very much output says it in its first and its last line (src/tools/builtin/fullCapture.ts). This is all of its output. */
const KEPT = new RegExp(`^\\[amc: full output kept, ${PLACE}, (\\d+) bytes(?:, kept (\\d+) bytes)?; read with session\\.spill_read\\]\\n?`, "gm");
/** Where such a command was cut (the same file). */
const LEFT_OUT = /^\[amc: \d+ bytes of output not shown;[^\]\n]*\]$/gm;
const WHY = {
  OUTPUT_UNKNOWN: "This result does not belong to this chat.", OUTPUT_GONE: "AMC does not keep the rest of this result any more.",
  OUTPUT_UNREADABLE: "AMC could not check the rest of this result, so it does not show it."
};
const TERMINAL = { OUTPUT_LARGE: "This result is too large for the page. Read it in the terminal:", OUTPUT_BINARY: "This result is not text. Read it in the terminal:" };

const read = new Map(); // address → the whole text, for a new drawing and for the second press
export const forgetResults = () => read.clear();

const number = (bytes) => Number(bytes).toLocaleString("en");

/** A shortened result, or null for one that stands there completely. */
export function longResult(output) {
  const [mark, bytes, rest] = MARK.exec(output) ?? [], [, kept, total, part] = [...output.matchAll(KEPT)][0] ?? [];
  if (!mark && !kept) return null;
  const locator = kept ?? ADDRESS.exec(rest)?.[1], all = locator && read.get(locator);
  const seen = (mark ? output.replace(mark, () => "\n…\n") : output).replaceAll(KEPT, "").replaceAll(LEFT_OUT, "…");
  return html`<div class="c-long-result"><div data-part="note">${all === undefined && html`<p>This shows the beginning and the end of ${number(total ?? bytes)} bytes.${
    !locator ? " AMC did not keep the rest." : part && ` AMC kept ${number(part)} of them.`}</p>`}</div>
    ${locator && html`<div class="actions">${all === undefined && btn("Show all of it", { act: "result-all", val: locator })}${btn("Save as a file", { act: "result-save", val: locator, quiet: true })}</div>`}
    <pre tabindex="0">${all ?? seen}</pre>
    ${locator && html`<code class="pro">${locator}</code>`}</div>`;
}

/** The whole text, or null after the page has said why not. */
async function whole(locator, box, api) {
  if (read.has(locator)) return read.get(locator);
  const note = box.querySelector('[data-part="note"]');
  try {
    const { text } = await wholeResult(api.state.open, locator);
    if (api.state.signedOut) return null;
    read.set(locator, text);
    return text;
  } catch (error) {
    if (error?.status === 401) throw error;
    const words = TERMINAL[error?.code] ?? WHY[error?.code] ?? (error?.status === 403 ? "Only an owner or an operator with an account can open all of it here." : "AMC could not read the rest. Try again.");
    fill(note, html`<p>${words}</p>${TERMINAL[error?.code] && cmd(`amc session spill-read ${locator}`, null)}`);
    api.say(words);
    return null;
  }
}

async function showAll(locator, button, api) {
  const box = button.closest(".c-long-result"), text = await whole(locator, box, api);
  if (text === null) return;
  const pre = box.querySelector("pre");
  pre.textContent = text;
  fill(box.querySelector('[data-part="note"]'), html``);
  pre.focus({ preventScroll: true }); // the button is gone
  button.remove();
  api.say("All of the result stands here now.");
}

async function save(locator, button, api) {
  const text = await whole(locator, button.closest(".c-long-result"), api);
  if (text !== null) saveText("result", text, "txt", "text/plain");
}

export const resultActs = { "result-all": showAll, "result-save": save };
