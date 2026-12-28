import { changeSettings } from "../../settings/settingsStore.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { CHAT_KEYS, inWords, keysFor, readChatKeys, takenBy, whyNot, type ChatKeyId } from "../nativeChatKeys.js";
import type { ChatCommand } from "./command.js";

const isAction = (name: string): name is ChatKeyId => Object.hasOwn(CHAT_KEYS, name);
const HOW = "Change one with /keys search ctrl+f, and put it back with /keys search usual.";

export const keys: ChatCommand = {
  name: "keys",
  also: ["keybindings", "hotkeys", "terminal-setup"],
  group: "see",
  pro: true,
  words: "[words]",
  description: "Show and change your keys, or vim keys",
  async run(words, { workspace, say, log, error }) {
    const now = readChatKeys(workspace), [name = "", wanted, ...more] = words.toLowerCase().split(/\s+/);
    const keep = (values: Parameters<typeof changeSettings>[1]): void => {
      const person = terminalPerson(workspace);
      if (person === null) throw new Error("AMC cannot check the accounts of this folder, so it does not know which keys are yours. Look at them with: amc user verify");
      changeSettings(person, values, { workspace });
    };
    if (name === "") {
      log(`  ${"".padEnd(10)}${"Shift+Tab".padEnd(10)}The next way of working`);
      for (const id of Object.keys(CHAT_KEYS) as ChatKeyId[]) log(`  ${id.padEnd(10)}${inWords(keysFor(id, now)).padEnd(10)}${CHAT_KEYS[id].title}`);
      say(HOW);
      say(now.vim ? "Vim keys are on. /keys normal switches them off." : "/keys vim switches vim keys on.");
      return;
    }
    if (wanted === undefined && (name === "vim" || name === "normal")) {
      keep({ "terminal.vim": name === "vim" });
      say(name === "vim" ? "Vim keys are on. Esc leaves the writing, i writes again, Enter sends. A second Esc stops the AI." : "Vim keys are off.");
      return;
    }
    if (!isAction(name) || wanted === undefined || more.length > 0) { error(`Type /keys vim, /keys normal, or a name with its keys. The names are ${Object.keys(CHAT_KEYS).join(", ")}. ${HOW}`); return; }
    const next = wanted === "usual" ? CHAT_KEYS[name].first : wanted, no = whyNot(name, next), other = takenBy(name, next, now);
    if (no !== null) { error(no); return; }
    if (other !== undefined) { error(`${inWords(next)} is taken: ${CHAT_KEYS[other].title}.`); return; }
    const { [name]: _, ...others } = now.own;
    keep({ "terminal.keys": next === CHAT_KEYS[name].first ? others : { ...others, [name]: next } });
    say(`${CHAT_KEYS[name].title}: ${inWords(next)}.`);
  }
};

/** People who know it from other programs type only this, and mean the switch. */
export const vim: ChatCommand = {
  name: "vim",
  group: "see",
  pro: true,
  description: "Switch vim keys on or off",
  async run(words, view) { await keys.run(words === "" ? readChatKeys(view.workspace).vim ? "normal" : "vim" : words === "on" ? "vim" : words === "off" ? "normal" : words, view); }
};
