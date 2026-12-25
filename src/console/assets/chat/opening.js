// What waits for the person stands as one line above the big question of a new chat: AMC opens here, and not with Home.
import { pendingApprovalCount } from "../api.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { number } from "../home/facts.js";
import { asksLine } from "./handed.js";
import { isNew } from "./news.js";
import { shown } from "./marks.js";

const words = (n, one, more) => `${number(n)} ${n === 1 ? one : more}`;

/** The line itself. What only AMC knows (the requests of agents) comes after the page is there. */
export function opening(state) {
  if (!state.sorted) return false;
  const chats = shown(state), asking = chats.filter(asksLine), ready = chats.filter((task) => !asking.includes(task) && isNew(task, state));
  return html`<div class="c-waits" role="group" aria-label="What waits for you"><span id="c-waits-yes"></span>${
    asking.length > 0 && btn(words(asking.length, "chat waits for you", "chats wait for you"), { act: "open", val: asking[0].taskId, icon: "chat" })}${
    ready.length > 0 && btn(words(ready.length, "new answer", "new answers"), { act: "next-new", icon: "chat" })}</div>`;
}

export function readWaits() {
  const place = document.getElementById("c-waits-yes");
  if (place) void pendingApprovalCount().then((count) => {
    if (count > 0 && place.isConnected) fill(place, html`${btn(words(count, "request waits for your answer", "requests wait for your answer"), { to: "./approvals", icon: "approvals" })}`);
  });
}
