// "Do this from a script": the last question of a chat as a command for the terminal. The box only shows it. It starts nothing.
import { html } from "../look/html.js";
import { btn, cmd } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { workspaceName } from "../look/places.js";
import { PLAN, SMALL, madeUp } from "./ais.js";
import { now } from "./flow.js";

/** A longer question goes through a file: nobody finds the end of such a line in a terminal. So does one with a backslash, which not every shell takes as it is. */
const LONGEST = 2000;
/** In single quotes the shell of a Mac or of Linux runs nothing and changes nothing. Only a single quote itself has to step out of them. */
export const quoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const word = (text) => (/^[\w./:@-]+$/.test(text) ? text : quoted(text));

/**
 * The two commands: the question alone, and the question with the words of the chat before it. `again` is null while the
 * chat still answers or has no record. `file` is true when the question has to go into a file first.
 */
export function commands({ task, busy, turns }) {
  const question = turns.at(-1)?.you ?? "";
  const file = question.length > LONGEST || /[^\P{Cc}\n\t]|\\/u.test(question);
  const start = `amc${task.agentId && task.agentId !== "default" ? ` --agent ${word(task.agentId)}` : ""} ask`;
  const end = file ? "- < question.txt" : `${question.startsWith("-") ? "-- " : ""}${quoted(question)}`;
  return {
    question, file,
    first: `${start} --ai ${word(task.model ? `${task.provider}/${task.model}` : task.provider)} ${end}`,
    again: busy || !task.sessionId ? null : `${start} --from ${word(task.sessionId)} ${end}`
  };
}

/** Only with "Pro", and only where AMC itself asked the AI. */
export const canScript = ({ task, turns }) => document.documentElement.dataset.depth === "pro"
  && Boolean(task && !task.helperId && !task.trial && turns.at(-1)?.you);

const NOT_THERE = "This AI answers only here in AMC. For a script, choose another one.";
const INVENTED = "This chat used made-up answers. Choose an AI first.";

function body(view) {
  const { task, turns } = view;
  if (madeUp(task) || task.provider === PLAN || task.provider === SMALL) return html`<p>${madeUp(task) ? INVENTED : NOT_THERE}</p>`;
  const { first, again, file } = commands(view), last = turns.at(-1);
  const name = workspaceName(), named = name !== "Local workspace";
  return html`<p>These commands work only in the folder of this chat${named && `: ${name}`}.${
    !named && " If you did not choose one, it is the folder AMC in your home folder."}</p>
    ${file && html`<p>The question does not fit safely into one line. Save it as a file, and put question.txt into this folder first.</p>
      <div class="actions">${btn("Save the question", { act: "save-question", icon: "save" })}</div>`}
    <h3>Ask the last question</h3>${cmd(first, null)}
    ${again ? html`<h3>Go on with this chat, in a copy</h3>${cmd(again, null)}` : html`<p>To go on with this chat, wait for its answer.</p>`}
    ${(last.files?.length > 0 || last.pictures?.length > 0) && html`<p>The files of the question do not go along. Add them with <code>--file</code> or <code>--image</code>.</p>`}
    ${!file && html`<p>The command holds the words of your question.</p>`}
    <p>These commands are for the terminal of a Mac or of Linux.</p>
    <p>A folder with a passphrase of your own also needs a private file with it, named in <code>AMC_VAULT_PASSPHRASE_FILE</code>.</p>`;
}

export function scriptBox(_, __, api) {
  api.show(html`<h2 tabindex="-1">Do this from a script</h2>${body(now(api.state))}
    <button type="button" class="icon-btn pop-x" data-act="amc-shut" aria-label="Close">${ico("close")}</button>`, { label: "Do this from a script", look: "ask" });
}
