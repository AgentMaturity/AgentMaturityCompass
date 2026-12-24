// "Ask me again": after a no by mistake, or when the time ran out. It sends a message of the person that the server wrote, so
// the AI sends the step once more and AMC asks about it as before. The first no stays in the record.
import { html } from "../look/html.js";
import { ask } from "./ask.js";

export const askAgain = ({ id, refused }) => html`<button type="button" class="btn" data-act="ask-again" data-val="${id}" aria-label="Ask me again: ${
  /`([^`]+)`/.exec(refused.again)?.[1] ?? "this step"}">Ask me again</button>`;

export async function again(id, button, api) {
  const words = api.state.chat?.events.findLast(event => event.toolCallId === id && event.refused?.again)?.refused.again;
  if (!words || button.disabled) return;
  button.disabled = true;
  if (!await ask(api, words)) button.disabled = false;
}
