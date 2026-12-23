// What the one button under a failure does (fails.js names it). The question that got no answer goes out again: as it was,
// to another AI, in a new chat, or changed by the person.
import { again, ask, question } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { now, openChat } from "./flow.js";
import { take } from "./menus.js";

/** The question begins a new chat, with the same AI. */
async function inNewChat(api, folder) {
  const { text, files } = question(api), { ai } = api.state;
  await openChat(api, "new");
  api.draw({ ai, folder });
  return ask(api, text, files);
}

/** The words go back into the field, so that the person can change them. */
function back(_, __, api) {
  const { text, files } = question(api);
  api.draw({ sent: null, fail: null, files });
  write(text);
  keepDraft(api.state.open, text);
  field().focus();
}

export const acts = {
  again: (_, __, api) => again(api),
  back,
  "ask-other": (_, __, api) => take(api, api.state.fail.other),
  "ask-new": (_, __, api) => inNewChat(api, now(api.state).folder ? api.state.can.scope.digest : null),
  "ask-plain": (_, __, api) => inNewChat(api, null)
};
