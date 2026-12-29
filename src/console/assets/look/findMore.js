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
const saveChat = () => ({ ...(dots() ? { act: "save-chat", val: "", name: "Save this chat as a file" }
  : { to: "./chat#save", name: "Save a chat as a file", text: "Open the chat and press the three dots beside its name" }), id: "save-chat", words: "download copy keep print pdf", also: "export share share-my-chat print", icon: "save" });

/** Another name, a pin, "Put away" and "Delete" stand behind the three dots of a chat. Find opens them and does nothing itself. */
const dots = () => document.querySelector('.c-head [data-act="chat-menu"]');
const ofChat = () => ({ ...(dots() ? { act: "amc-chat-dots", val: "", name: "Rename, pin or delete this chat", text: "Or put it into a project: the three dots beside its name" }
  : { to: "./chat", name: "Rename, pin or delete a chat", text: "Or put it into a project. Open the chat and press the three dots beside its name" }), id: "of-chat", words: "remove archive put away name close", also: "delete rename delete-my-chat rename-my-chat archive projects", icon: "chat" });

/** What works on this page now. Another area adds its own row here: { act, val, name, words, icon }. */
export function actions(me) {
  const now = choicesNow(), [cover, { act: coverAct, text }] = coverLine();
  return [
    ...KEYS.filter((entry) => entry.act !== "amc-find" && works(entry))
      .map(({ id, title, words, also }) => ({ act: "amc-key", val: id, name: title, words, also, icon: ICONS[id], keys: keyCaps(id) })),
    ...CHOICES.filter(([act, val]) => now[act] !== val).map(([act, val, name, words]) => ({ act, val, name, words, icon: act === "amc-look" ? "eye" : "sliders" })),
    saveChat(), ofChat(),
    { act: coverAct, val: "", id: "cover", name: cover, text, words: "cover hide names share screen call private uncover", icon: "eye" },
    { act: "amc-help", val: "", id: "help", name: "Help", text: "How AMC works, its words, what is new", words: "guide question fault learn", also: "bug feedback changelog release-notes support contact", icon: "book" },
    { act: "help-how", val: "", id: "help-how", name: "How AMC works", text: "In four steps", words: "start begin first new learn", also: "start get-started getting-started begin tutorial tour what-is-amc", icon: "book" },
    ...(me && !inDemo(me) ? [{ act: "help-forgot", val: "", id: "help-forgot", name: "Forgot your password?", text: "Three ways to a new one", words: "lost reset sign in", also: "forgot-my-password reset-my-password", icon: "lock" }] : []),
    ...(me?.roles?.includes("OWNER") ? [{ to: "./stop-all", name: "Stop every agent", words: "emergency halt freeze", icon: "stopped" }] : [])
  ];
}

const inDemo = (me) => me.userId === "local-demo"; // no chats, no settings and no agents of anybody
/** The last row: the words that somebody remembers from a chat. Only an account has a list of chats that AMC can look through. */
export const lookInside = (me, typed) => me && !me.thisComputer && !inDemo(me) && (typed.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 1
  ? [{ act: "amc-look-said", val: typed, id: "said", name: `Look for “${typed}” in all your chats`, text: "In what you asked and what the AI answered", icon: "search" }] : [];

/** What a chat offers behind the sign /, and two things beside it. On the page Chat a row does at once what this chat can do now. */
async function inChat(state) {
  const { HERE, hereNow } = await import("../chat/slash.js"), here = document.body.dataset.page === "chat", now = here ? hereNow(state) : [];
  const shown = (selector) => here && document.querySelector(selector);
  return [{ id: "in-chat-file", name: "Ask about a file or a picture", words: "attach upload photo image pdf document", icon: "file",
    ...(shown('.c-bar [data-act="add"]') ? { act: "slash", val: "add", text: "The + beside your words" } : { to: "./chat?chat=new", text: "In a chat: press + beside your words" }) },
  { id: "in-chat-private", name: "New private chat", also: "private-chat temporary-chat incognito", icon: "lock",
    ...(shown('[data-act="new-private"]') ? { act: "new-private", val: "", text: "Its words go when you end it" } : { to: "./chat", text: "In Chat, under “New chat”. Its words go when you end it" }) },
  ...Object.entries(HERE).filter(([id]) => !["save-chat", "new"].includes(id)).map(([id, [icon, name, also]]) => ({ id: `in-chat-${id}`, name, also, icon,
    ...(now.includes(id) ? { act: "slash", val: id, text: "In this chat" } : { to: "./chat?chat=new", text: `In a chat: type /${also.split(" ")[0]}` }) }))];
}
async function chats(state = {}) {
  const [{ tasks }, { nameOfChat }, { alive, lastReadFolder }] = await Promise.all([apiNativeRequest("/api/v1/native-tasks"), import("../chat/list.js"), import("../chat/turns.js")]);
  return tasks.filter(alive).sort((one, two) => two.updatedAt - one.updatedAt)
    .map((task) => ({ to: `./chat?chat=${encodeURIComponent(task.taskId)}`, name: [nameOfChat(task, {}), lastReadFolder(state, task.taskId, task.agentId)].filter(Boolean).join(" · "), named: true, text: task.settings?.["chat.private"] === true ? "Private chat" : "Chat", icon: "chat" }));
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

export const findActs = { "amc-look-said": async (words) => (await import("../chat/finder.js")).lookInChats(words), "amc-chat-dots": () => dots()?.click() };

/** Reads the other rows. add(kind, rows) runs for each list that AMC could read. `state` is that of the page that is open. */
export function readMore(me, add, state) {
  if (!me) return;
  const read = { ...(!inDemo(me) && { chats: () => chats(state), settings }), inChat: () => inChat(state), ...(!me.thisComputer && { industries, ...(!inDemo(me) && { agents }) }) };
  for (const [kind, rows] of Object.entries(read)) void rows(me).then((found) => add(kind, found), () => undefined);
}
