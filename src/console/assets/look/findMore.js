// What Find knows besides pages: things to do on this page, your chats, your agents and your settings. find.js draws the rows.
//
// No row says yes, signs, deletes or changes a rule. What a person types stays in the box: AMC reads the lists once when the
// box opens, and the search runs in the page. Only a press on "Look for … in all your chats" hands the words to AMC, which
// looks on this computer (chat/finder.js). A list that cannot be read is left out, and the pages still work.
import { apiGet, apiNativeRequest } from "../api.js";
import { coverLine } from "./cover.js";
import { KEYS, keyCaps, works } from "./keys.js";
import { choicesNow } from "./menus.js";

const ICONS = { shortcuts: "list", settings: "sliders", "new-chat": "plus", stop: "stopped", "copy-answer": "copy", "choose-ai": "sliders",
  "next-chat": "chat", "chat-before": "chat", "waiting-chat": "approvals", "chat-list": "list" };
/** The look and the detail, as in the menu behind the picture. The one that counts now is left out. */
const CHOICES = [
  ["amc-look", "dark", "Make AMC dark", "theme colour color night mode look"], ["amc-look", "light", "Make AMC light", "theme colour color day mode look"],
  ["amc-look", "auto", "Dark or light, like your computer", "theme colour color auto automatic look"],
  ["amc-detail", "pro", "Show more, with Pro", "detail expert advanced"], ["amc-detail", "simple", "Show less, with Simple", "detail easy basic"]
];

/** The open chat, or the way to one. The list of chats and the three dots of a chat have the same. */
const saveChat = () => ({ ...(document.querySelector('.c-head [data-act="chat-menu"]') ? { act: "save-chat", val: "", name: "Save this chat as a file" }
  : { to: "./chat#save", name: "Save a chat as a file", text: "Open the chat and press the three dots beside its name" }), id: "save-chat", words: "download copy share keep", also: "export", icon: "save" });

/** What works on this page now. Another area adds its own row here: { act, val, name, words, icon }. */
export function actions(me) {
  const now = choicesNow(), [cover, { act: coverAct, text }] = coverLine();
  return [
    ...KEYS.filter((entry) => entry.act !== "amc-find" && works(entry))
      .map(({ id, title, words, also }) => ({ act: "amc-key", val: id, name: title, words, also, icon: ICONS[id], keys: keyCaps(id) })),
    ...CHOICES.filter(([act, val]) => now[act] !== val).map(([act, val, name, words]) => ({ act, val, name, words, icon: act === "amc-look" ? "eye" : "sliders" })),
    saveChat(),
    { act: coverAct, val: "", id: "cover", name: cover, text, words: "cover hide names share screen call private uncover", icon: "eye" },
    { act: "amc-help", val: "", id: "help", name: "Help", text: "How AMC works, its words, what is new", words: "guide support question fault learn", also: "bug feedback changelog release-notes", icon: "book" },
    ...(me?.roles?.includes("OWNER") ? [{ to: "./stop-all", name: "Stop every agent", words: "emergency halt freeze", icon: "stopped" }] : [])
  ];
}

const inDemo = (me) => me.userId === "local-demo"; // no chats, no settings and no agents of anybody
/** The last row: the words that somebody remembers from a chat. Only an account has a list of chats that AMC can look through. */
export const lookInside = (me, typed) => me && !me.thisComputer && !inDemo(me) && (typed.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1
  ? [{ act: "amc-look-said", val: typed, id: "said", name: `Look for “${typed}” in all your chats`, text: "In what you asked and what the AI answered", icon: "search" }] : [];

/** What a chat offers behind the sign /. In an open chat that list is one key away. */
async function inChat() {
  const { HERE } = await import("../chat/slash.js");
  return [{ id: "in-chat-file", to: "./chat?chat=new", name: "Ask about a file or a picture", text: "In a chat: press + beside your words", words: "attach upload photo image pdf document", icon: "file" },
    ...Object.entries(HERE).filter(([id]) => id !== "save-chat").map(([id, [icon, name, also]]) =>
    ({ id: `in-chat-${id}`, to: "./chat?chat=new", name, text: `In a chat: type /${also.split(" ")[0]}`, also, icon }))];
}
async function chats() {
  const [{ tasks }, { nameOfChat }, { alive }] = await Promise.all([apiNativeRequest("/api/v1/native-tasks"), import("../chat/list.js"), import("../chat/turns.js")]);
  return tasks.filter(alive).sort((one, two) => two.updatedAt - one.updatedAt)
    .map((task) => ({ to: `./chat?chat=${encodeURIComponent(task.taskId)}`, name: nameOfChat(task, {}), named: true, text: task.settings?.["chat.private"] === true ? "Private chat" : "Chat", icon: "chat" }));
}
async function agents() {
  const { data } = await apiGet("/api/v1/fleet/inventory?light=1");
  return data.agents.map(({ agentId, agentName }) => ({ to: `./agent?agent=${encodeURIComponent(agentId)}`, name: agentName || agentId, text: "Agent", icon: "agents" }));
}
async function settings() {
  const view = await apiNativeRequest("/api/v1/settings"), groups = new Map(view.groups.map(({ id, title }) => [id, title]));
  return view.settings.map(({ id, title, help, find = "", group, control }) => ({ to: `./settings#${id}`, name: title, icon: "sliders",
    text: `Settings, ${groups.get(group)}`, words: `${find} ${help} ${Object.values(control.values ?? {}).join(" ")}` }));
}

/** The example of each industry, where a plan for an agent can begin. In the demo it is a practice. */
async function industries(me) {
  const demo = inDemo(me), owner = Boolean(me.roles?.includes("OWNER"));
  if (!demo && !owner && !me.roles?.includes("OPERATOR")) return [];
  const [{ examples }, { packStartHref }, { topics }] = await Promise.all([import("../a4Examples.js"), import("../a4Html.js"), import("../industrySearch.js")]);
  return examples.filter(({ id }) => id).map(({ id, name, task }) => ({ id: `industry-${id}`, to: packStartHref(id, demo, owner), name,
    text: demo ? "Practice with a made-up task" : "Begin an agent with the example of this industry", words: `${task} ${topics[id] ?? ""} industry`, icon: "agents" }));
}

export const findActs = { "amc-look-said": async (words) => (await import("../chat/finder.js")).lookInChats(words) };

/** Reads the other rows. add(kind, rows) runs for each list that AMC could read. */
export function readMore(me, add) {
  if (!me) return;
  const read = { ...(!inDemo(me) && { chats, settings }), ...(document.body.dataset.page !== "chat" && { inChat }), ...(!me.thisComputer && { industries, ...(!inDemo(me) && { agents }) }) };
  for (const [kind, rows] of Object.entries(read)) void rows(me).then((found) => add(kind, found), () => undefined);
}
