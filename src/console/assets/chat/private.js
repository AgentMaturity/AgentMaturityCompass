// A private chat: its words go when the person ends it, and only then. The choice "chat.private" stands in the signed record
// of the chat from the start (src/studio/nativeTaskPrivate.ts), which also says where AMC cannot have one.
import { html } from "../look/html.js";
import { ico } from "../look/icons.js";
import { btn } from "../look/kit.js";
import { dropChoices, keptChoices } from "./kept.js";
import { nameOfChat } from "./list.js";
import { openChat } from "./flow.js";
import { canForget } from "./server.js";

const PRIVATE = "chat.private";
/** Of a chat, or of a new one that has only the choices so far. */
export const isPrivate = ({ task, tune }) => (task ? task.settings : tune)?.[PRIVATE] === true;
/** The choices without this one, which is never a usual one and has no line among the settings. */
export const withoutPrivate = ({ [PRIVATE]: _, ...others } = {}) => others;

/** Under "New chat", for an account on this computer: nobody else can end one. */
export const newPrivate = ({ sorted, can, readOnly }) => !readOnly && !can?.demo && sorted && canForget(sorted)
  && html`<button type="button" class="c-act" data-act="new-private">${ico("lock", 20)}<span>New private chat</span></button>`;

/** The first line of the chat, and before its first question. */
export const promise = (view) => isPrivate(view) && html`<div class="pane c-private" role="note">${ico("lock", 22)}<div><strong>Private chat</strong>
  <p>The words of this chat go when you end it. Until then they stand sealed on this computer, as in every chat. When the AI runs at a company, that company still gets them and has its own rules. AMC keeps a signed line that a chat took place, when, and with which AI.</p>${
  view.task?.sessionId && !view.busy && !view.readOnly && btn("End it", { act: "gone", val: "end" })}</div></div>`;

/** Closing the window ends nothing, so the page says what is still open. A page that is only read deletes nothing. */
export function stillOpen({ chats, open, names, busy, readOnly }) {
  const one = !busy && !readOnly && chats.find((task) => isPrivate({ task }) && task.sessionId && !task.archived && !task.continuedBy && task.taskId !== open);
  return one && html`<div class="c-still" role="status">${ico("lock", 18)}<p>A private chat is still open: <bdi data-named>${nameOfChat(one, names)}</bdi></p>${
    btn("End it now", { act: "end-private", val: one.taskId, quiet: true })}</div>`;
}

/** "New chat" is never a private one. A reload keeps the private chat that somebody began. */
export const notPrivate = () => { if (isPrivate({ tune: keptChoices().tune })) dropChoices(); };

export const privateActs = {
  async "new-private"(_, __, api) {
    api.shut();
    dropChoices(); // a private chat has no folder, and no choice of the chat before
    await openChat(api, "new");
    if (api.state.open !== "new") return; // the page waits for AMC and has said so
    api.draw({ tune: { [PRIVATE]: true }, folder: null, work: false, way: undefined, without: false, notice: "" });
    api.say("Private chat. Its words go when you end it.");
    document.getElementById("c-in")?.focus();
  }
};
