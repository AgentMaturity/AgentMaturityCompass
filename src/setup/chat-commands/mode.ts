import type { ChatCommand } from "./command.js";
import { turned } from "./own.js";

/** On top of the signed rules of the folder, which stay as they are. A way that never asks is not among them. */
const MODES = [
  { word: "usual", name: "Ask as usual", mode: "default" },
  { word: "plan", name: "Plan first, change nothing", mode: null },
  { word: "everything", name: "Ask before everything", mode: "untrusted" }
] as const;

export const mode: ChatCommand = {
  name: "mode",
  group: "ai",
  words: "[way]",
  description: "Say how often AMC asks you",
  async run(words, { tools, say, error, pick, change, own }) {
    if (tools !== "workspace") { error("This chat has no tools for the folder, so there is nothing to ask you about. amc agent-loop chat --tools workspace starts a chat with them."); return; }
    const now = own.plan.on ? "plan" : MODES.find(one => one.mode !== null && one.mode === own.asking.mode)?.word;
    const typed = words.toLowerCase();
    const taken = words === "" ? await pick("How should AMC ask you?", MODES.map(one => ({ name: `${one.name}${one.word === now ? " (now)" : ""}`, value: one }))) : MODES.find(one => one.word === typed);
    if (taken === undefined) { error(`Type /mode ${MODES.map(one => one.word).join(", /mode ")}, or /mode alone for the list.`); return; }
    if (taken === null || taken.word === now) { say("Nothing was changed."); return; }
    if (taken.mode === null) {
      if (own.plan.refusal !== null) { error(own.plan.refusal); return; }
      change({ plan: true });
    } else {
      if (own.asking.refusal !== null) { error(own.asking.refusal); return; }
      if (taken.mode !== own.asking.mode && !await turned(own, { approvalMode: taken.mode }, error)) return;
      change({ plan: false });
    }
    say(`${taken.name}: this counts from your next question on. The signed rules of this folder stay as they are.`);
  }
};
