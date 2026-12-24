// What Find knows besides pages: things to do on this page, your chats, your agents and your settings. find.js draws the rows.
//
// No row says yes, signs, deletes or changes a rule. What a person types stays in the box: AMC reads the lists once when the
// box opens, and the search runs in the page. A list that cannot be read is left out, and the pages still work.
import { apiGet, apiNativeRequest } from "../api.js";
import { KEYS, keyCaps, works } from "./keys.js";
import { choicesNow } from "./menus.js";

const ICONS = { shortcuts: "list", settings: "sliders", "new-chat": "plus", stop: "stopped", "copy-answer": "copy", "choose-ai": "sliders",
  "next-chat": "chat", "chat-before": "chat", "waiting-chat": "approvals" };
/** The look and the detail, as in the menu behind the picture. The one that counts now is left out. */
const CHOICES = [
  ["amc-look", "dark", "Make AMC dark", "theme colour color night mode look"], ["amc-look", "light", "Make AMC light", "theme colour color day mode look"],
  ["amc-look", "auto", "Dark or light, like your computer", "theme colour color auto automatic look"],
  ["amc-detail", "pro", "Show more, with Pro", "detail expert advanced"], ["amc-detail", "simple", "Show less, with Simple", "detail easy basic"]
];

/** What works on this page now. Another area adds its own row here: { act, val, name, words, icon }. */
export function actions(me) {
  const now = choicesNow();
  return [
    ...KEYS.filter((entry) => entry.act !== "amc-find" && works(entry))
      .map(({ id, title, words }) => ({ act: "amc-key", val: id, name: title, words, icon: ICONS[id], keys: keyCaps(id) })),
    ...CHOICES.filter(([act, val]) => now[act] !== val).map(([act, val, name, words]) => ({ act, val, name, words, icon: act === "amc-look" ? "eye" : "sliders" })),
    ...(me?.roles?.includes("OWNER") ? [{ to: "./stop-all", name: "Stop every agent", words: "emergency halt freeze", icon: "stopped" }] : [])
  ];
}

async function chats() {
  const [{ tasks }, { nameOfChat }, { alive }] = await Promise.all([apiNativeRequest("/api/v1/native-tasks"), import("../chat/list.js"), import("../chat/turns.js")]);
  return tasks.filter(alive).sort((one, two) => two.updatedAt - one.updatedAt)
    .map((task) => ({ to: `./chat?chat=${encodeURIComponent(task.taskId)}`, name: nameOfChat(task, {}), text: "Chat", icon: "chat" }));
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

/** Reads the other rows. add(kind, rows) runs for each list that AMC could read. */
export function readMore(me, add) {
  if (!me) return;
  const read = { chats, settings, ...(!me.thisComputer && { agents }) };
  for (const [kind, rows] of Object.entries(read)) void rows().then((found) => add(kind, found), () => undefined);
}
