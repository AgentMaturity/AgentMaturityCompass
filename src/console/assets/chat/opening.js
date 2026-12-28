// What waits for the person stands as one line above the big question of a new chat: AMC opens here, and not with Home.
import { pendingApprovalCount } from "../api.js";
import { chosen } from "../choices.js";
import { fill, html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { number } from "../home/facts.js";
import { asksLine } from "./handed.js";
import { isNew } from "./news.js";
import { shown } from "./marks.js";
import { waitingPrograms } from "./servers.js";

const words = (n, one, more) => `${number(n)} ${n === 1 ? one : more}`;

/** Tool programs that need one more step before an AI can use them here. The setting Tips takes these ways away, as in a terminal. */
function toolPrograms() {
  const { look, folder } = waitingPrograms;
  return chosen("start.tips") !== false && html`${look > 0 && btn(words(look, "tool program waits for your look", "tool programs wait for your look"), { to: "./integrations?view=servers", icon: "connections" })}${
    folder !== 0 && btn(folder === null ? "This folder has a file .mcp.json" : folder === 1 ? "This folder names a new tool program" : `This folder names ${folder} new tool programs`, { to: "./bring", icon: "connections" })}`;
}

/** The line itself. What only AMC knows (the requests of agents) comes after the page is there. */
export function opening(state) {
  if (!state.sorted) return false;
  const chats = shown(state), asking = chats.filter(asksLine), ready = chats.filter((task) => !asking.includes(task) && isNew(task, state));
  return html`<div class="c-waits" role="group" aria-label="What waits for you"><span id="c-waits-yes"></span>${
    asking.length > 0 && btn(words(asking.length, "chat waits for you", "chats wait for you"), { act: "open", val: asking[0].taskId, icon: "chat" })}${
    ready.length > 0 && btn(words(ready.length, "new answer", "new answers"), { act: "next-new", icon: "chat" })}${toolPrograms()}</div>`;
}

export function readWaits() {
  const place = document.getElementById("c-waits-yes");
  if (place) void pendingApprovalCount().then((count) => {
    if (count > 0 && place.isConnected) fill(place, html`${btn(words(count, "request waits for your answer", "requests wait for your answer"), { to: "./approvals", icon: "approvals" })}`);
  });
}
