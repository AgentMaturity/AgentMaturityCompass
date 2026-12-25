// The AI needs its first command, and commands are off in this folder. The paper stands in the chat, the owner signs on the
// same form as under "What an AI may do", and the chat goes on in a copy that takes its place, because a running chat keeps its tools.
import { why } from "../aiRules/ownYes.js";
import { commandsForm } from "../aiRules/view.js";
import { readApi } from "../hpKit.js";
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { owner } from "../self/facts.js";
import { look } from "./always.js";
import { ask } from "./ask.js";
import { now } from "./flow.js";
import { act, options } from "./server.js";
import { copyWhole, runHere, wanted } from "./whole.js";

const GO_ON = "Go on: you can run commands now.";

/** In place of a question with an answer. "" when the AI asked something else. */
export function commandsPaper(view) {
  const { task, can, me, readOnly, changing } = view, command = wanted(task ?? undefined);
  if (!command) return "";
  const on = runHere(can);
  return html`<section class="pane c-handed" aria-label="The AI needs a command"><p><strong>The AI wants to run a command. ${on ? "Commands are on in this folder now." : "Commands are off in this folder."}</strong></p>
    <pre dir="auto" tabindex="0">${command}</pre><p><bdi>${task.handed.questions[0].question}</bdi></p>
    ${readOnly ? "" : html`<div class="actions">${on ? btn("Go on with commands", { act: "commands-go", go: true, off: changing })
    : owner(me) && btn("Let agents run commands here…", { act: "commands-open", go: true, off: changing })}${btn("Not now", { act: "commands-no", quiet: true, off: changing })}</div>`}
    <p class="small">${on || owner(me) ? "AMC still asks you before each command." : "An owner of this workspace switches them on, under What an AI may do."}</p></section>`;
}

async function goOnWithCommands(api) {
  if (!wanted(api.state.chat?.task)) return;
  const copied = await copyWhole(api, (clientRequestId) => act(api.state.chat.task, "fork", { clientRequestId, whole: true, newTools: true, commands: true, replaces: true }),
    { replaces: true, next: "Commands are on. The chat goes on here." });
  if (copied) await ask(api, GO_ON);
}

export const commandsAskActs = {
  async "commands-open"(_, button, api) {
    button.disabled = true;
    try {
      const { commands, sites, reach } = await readApi("/api/v1/policy/ai-rules");
      if (commands.state !== "off") return api.draw({ can: await options() });
      if (commands.refusal !== null) return api.toast(commands.refusal, { stay: true });
      api.show(commandsForm(commands, sites?.ownYes, reach?.sets), { label: "Let agents run commands", look: "ask" });
    } catch (error) { api.toast(why(error), { stay: true }); }
    finally { button.disabled = false; }
  },
  askCommands(_, form, api) {
    const fields = new FormData(form);
    return look({ commands: true, ownYes: fields.has("ownYes"), ownYesWeb: fields.has("ownYesWeb"), sets: fields.getAll("sets") }, "Once you sign, the chat goes on and the AI can ask you for its command.", api, { then: goOnWithCommands });
  },
  "commands-go": (_, __, api) => goOnWithCommands(api),
  "commands-no": (_, __, api) => wanted(now(api.state).task) && ask(api, "Go on without commands.")
};
