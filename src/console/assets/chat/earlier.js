// A long chat: the page shows its newest part, and "Show earlier answers" brings the part before it.
import { html } from "../look/html.js";
import { earlierPart } from "./server.js";
import { turnsOf } from "./turns.js";

/** The first line of a long chat. `noMore`: AMC has nothing before it that this page can show. */
export const beginning = ({ chat, task }) => chat?.events[0]?.cursor > 1 && !task?.helperId && html`<li class="c-earlier">${
  chat.noMore ? html`<p class="c-note">The beginning of this chat is too long for this page. It stands in the record.</p>`
    : html`<button type="button" class="btn quiet" id="c-earlier" data-act="earlier-answers">Show earlier answers</button>`}</li>`;

export const earlierActs = {
  async "earlier-answers"(_, __, api) {
    const { chat, open } = api.state, before = chat.events[0].cursor;
    const { events, more } = await earlierPart(chat.task, before);
    const now = api.state.chat;
    if (api.state.open !== open || now?.events[0]?.cursor !== before) return;
    const next = { ...now, events: [...events, ...now.events], noMore: !more || events.length === 0 };
    const added = turnsOf(next.events, now.task).length - turnsOf(now.events, now.task).length;
    const { sent, times } = api.state, scroller = document.querySelector(".c-scroll");
    const below = scroller.scrollHeight - scroller.scrollTop;
    // What counts the questions of the page counts the new ones in front, too.
    api.draw({ chat: next, fresh: false, times: [...Array(added).fill(null), ...times], ends: [...Array(added).fill(null), ...api.state.ends ?? []], ...(sent && { sent: { ...sent, before: sent.before + added } }) });
    const place = document.querySelector(".c-scroll");
    place.scrollTop = place.scrollHeight - below; // the person goes on reading at the same line
    if (!document.getElementById("c-earlier")) place.focus({ preventScroll: true });
    api.say(added === 1 ? "1 earlier answer" : `${added} earlier answers`);
  }
};
