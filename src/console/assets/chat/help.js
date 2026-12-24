// What the one button under a failure does (fails.js names it). The question that got no answer goes out again: as it was,
// to another AI, in a new chat, or changed by the person.
import { deliver } from "./send.js";
import { nextAi } from "./server.js";
import { again, ask, newNumber, question, refuse } from "./ask.js";
import { field, keepDraft, write } from "./bar.js";
import { now, openChat, put } from "./flow.js";
import { plainChat, take } from "./menus.js";
import { withWork } from "./setup.js";
import { moveList } from "./waiting.js";

/** The question begins a new chat, with the same AI. */
async function inNewChat(api, folder, tune = {}) {
  const { text, files, lost } = question(api), { ai } = api.state;
  if (!await plainChat(api, { ai, folder, work: Boolean(folder), tune }, lost ? text : "")) return undefined;
  return lost ? refuse(api, "Add the file again, then send your words. AMC does not keep files for a second try.") : ask(api, text, files);
}

/** The same question without the wish for a summary, which OpenAI refused. A chat that keeps its settings cannot go on so. */
function withoutSummary(_, __, api) {
  const { task, folder } = now(api.state), tune = { ...api.state.tune, "chat.summary": "never" };
  if (task && withWork(task)) return inNewChat(api, folder ? api.state.can.scope.digest : null, tune);
  api.set({ tune });
  return again(api, api.state.ai, true);
}

/** The same question at the usual speed. A chat keeps the speed it started with, so it goes on in a copy or in a new chat. */
function slower(_, __, api) {
  const { task, folder } = now(api.state), { fast: _fast, ...tune } = api.state.tune ?? {};
  if (task && withWork(task)) return inNewChat(api, folder ? api.state.can.scope.digest : null, { ...task.settings, ...tune });
  api.set({ tune });
  return again(api, api.state.ai, true);
}

/** The words go back into the field, so that the person can change them. */
function back(_, __, api) {
  const { text, files } = question(api);
  api.draw({ sent: null, fail: null, files });
  write(text);
  keepDraft(api.state.open, text);
  field().focus();
}

// A read can suggest a destination. Only a press can copy the conversation.
export async function suggest(api) {
  const { fail, chat } = api.state;
  if (!fail || fail.checked || fail.checking) return;
  const { checkNext, turns } = now(api.state);
  if (!checkNext) return;
  const task = chat.task, turn = turns.at(-1);
  const pending = { ...fail, checking: true };
  api.set({ fail: pending });
  const next = await nextAi(task.taskId).catch(() => null);
  if (api.state.fail !== pending || api.state.chat?.task.revision !== task.revision) return;
  const checked = { ...fail, checked: true };
  if (!next?.provider || !next.model || !next.name || !next.sentence) return api.draw({ fail: checked });
  api.draw({ fail: { ...checked, next, revision: task.revision, prompt: turn.you, upTo: turn.n - 1 } });
}

async function askNext(_, button, api) {
  const { fail, chat, stale, changing, readOnly } = api.state;
  if (!fail?.next || stale || changing || readOnly || button.isConnected === false || chat.task.revision !== fail.revision) return;
  const attempt = fail.attempt ?? { id: newNumber(), copy: newNumber(), upTo: fail.upTo, ai: fail.next, words: { prompt: fail.prompt } };
  api.set({ changing: true, fail: { ...fail, attempt } });
  try {
    const child = await deliver(attempt, chat.task);
    moveList(chat.task.taskId, child.taskId);
    if (api.state.open !== chat.task.taskId || api.state.signedOut) return;
    api.set({ changing: false, chats: put(api.state.chats, child, chat.task.taskId) });
    await openChat(api, child.taskId, "replaceState");
  } catch {
    api.toast("AMC could not confirm the answer. Try again.", { stay: true });
  } finally { api.set({ changing: false }); }
}

export const acts = {
  "ask-next": askNext,
  again: (_, __, api) => again(api),
  back,
  "ask-other": (_, __, api) => take(api, api.state.fail.other),
  "ask-new": (_, __, api) => inNewChat(api, now(api.state).folder ? api.state.can.scope.digest : null),
  "ask-bare": withoutSummary,
  "ask-slow": slower,
  "ask-plain": (_, __, api) => inNewChat(api, null)
};
