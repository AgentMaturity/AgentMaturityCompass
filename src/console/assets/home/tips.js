// One small tip at the end of Home, when nothing needs the person. The day chooses it, so AMC keeps nothing about it.
// The setting start.tips takes the tips away. A tip names something that this person can use here, with its way.
import { keepChoices } from "../api.js";
import { chosen } from "../choices.js";
import { html } from "../look/html.js";
import { keyWords } from "../look/keys.js";
import { btn } from "../look/kit.js";
import { macApp } from "../look/parts/account.js";
import { account, owner } from "../self/facts.js";
import { demo } from "./facts.js";

const setting = (id) => `./settings#${id}`;
const notices = () => !macApp() && isSecureContext; // the Mac app has its own, and a browser allows them only over https

/** At most twelve. `key`: an entry of KEYS, its keys begin the sentence, and without keys the tip is left out. who: for whom it is. */
const TIPS = [
  { key: "shortcuts", text: "shows all shortcuts.", act: "amc-keys", way: "Show them" },
  { key: "find", text: "finds pages, chats and settings.", act: "amc-find", way: "Open Find" },
  { text: "Shift and Enter starts a new line in a chat. You can choose what Enter alone does.", to: setting("keys.send"), way: "Choose it" },
  { text: "AMC can tell you when an answer is ready.", to: setting("messages.answer-ready"), way: "See how", who: notices },
  { text: "AMC can open with your last chat.", to: setting("start.page"), way: "Choose the page" },
  { text: "AMC can be dark or light, or change with your computer.", to: setting("look.theme"), way: "Choose it" },
  { text: "Quiet hours hold notices back, for example at night.", to: setting("messages.quiet"), way: "Set them", who: notices },
  { text: "You can write down what every AI may know about you.", to: "./about-you", way: "Open About you", who: (me) => account(me) || me?.account === false },
  { text: "A skill tells an AI how you want a task done.", to: "./skills", way: "Open Skills", who: owner },
  { text: "One page stops every agent at once. It helps to know it before you need it.", to: "./stop-all", way: "Look at it", who: owner },
  { text: "A case file puts the results for one reader in one sealed file.", to: "./auditBinder", way: "Make one", who: owner }
];

/** The tip of this day, or "". An offline page has none: its ways do not open. */
export function tip({ me, now, offline }) {
  if (offline || demo(me) || chosen("start.tips") === false) return "";
  const mine = TIPS.filter(({ key, who }) => (!key || keyWords(key)) && (!who || who(me)));
  const day = Math.floor((now - new Date(now).getTimezoneOffset() * 60_000) / 86_400_000);
  const { key, text, to, act, way } = mine[day % mine.length];
  return html`<aside class="h-tip" aria-label="Tip of the day"><p>${key && html`<b>${keyWords(key)}</b> `}${text}</p>${
    btn(way, { to, act })}${btn("No more tips", { act: "tips-off", quiet: true })}</aside>`;
}

export const tipActs = {
  async "tips-off"(_, __, api) {
    await keepChoices({ "start.tips": false });
    api.draw();
    api.toast("No more tips. You can switch them on again in Settings, under Look and reading, with Pro.");
  }
};
