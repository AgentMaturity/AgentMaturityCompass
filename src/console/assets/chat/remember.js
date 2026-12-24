// "Remember that ...": a card under a question that begins like this. It looks at the first words of what the person
// typed and sent here, and at nothing else: no answer, no file, no helper. No AI decides, and nothing goes out for it.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { questionIn } from "./forThisChat.js";
import { isPrivate } from "./private.js";
import { rememberHere, rememberThis } from "./server.js";

/** What stands before the words. "Merk dir, dass ..." stays as it is, because its words make no sentence without it. */
const BEGINS = [/^(?:please\s+)?remember(?:\s+that\s+|\s*:\s*)/i, /^(?:please\s+)?from now on\s*[,:]?\s+/i,
  /^(?:bitte\s+)?merke?\s+dir\s*:\s*/i, /^(?:bitte\s+)?(?:ab jetzt|ab sofort|von jetzt an|von nun an)\s*[,:]?\s+/i, /^(?=(?:bitte\s+)?merke?\s+dir,?\s+dass\s)/i];

/** The sentence to keep, or "". A question ("Remember that film?") is none. */
export function wishIn(text) {
  const line = text.trim().split("\n")[0].trim(), begin = BEGINS.find(one => one.test(line));
  const words = begin && !line.endsWith("?") ? line.replace(begin, "").trim() : "";
  return words && words[0].toUpperCase() + words.slice(1);
}

/** Called when the person sends the field. A personal computer without an account has no "About you", and nothing of a private chat is kept. */
export function notice(api, typed) {
  const { chat, tune } = api.state, words = wishIn(typed);
  api.set({ remember: words && !api.me?.thisComputer && !api.state.ai?.helperId && !isPrivate({ task: chat?.task, tune }) ? { asked: typed.trim(), words } : null });
}

export const rememberCard = ({ remember, folder, can }, { you }) => remember && remember.asked === questionIn(you).trim() && html`<form class="c-remember" data-act="keep-every">
  <label for="c-remember">${ico("memory", 20)}<strong>Remember this?</strong></label>
  <textarea id="c-remember" rows="2" maxlength="4000">${"\n" + remember.words}</textarea>
  <div class="actions">${btn("Keep it for every chat", { act: "keep-every" })}${folder && can.owner && btn("Only in this folder", { act: "keep-here" })}${
    btn("No", { act: "keep-not", quiet: true })}</div></form>`;

/** Keeps the words as they stand in the card now, and says where they are. */
const keep = save => async (_, __, api) => {
  const said = await save(document.getElementById("c-remember").value);
  api.draw({ remember: null, fresh: false });
  api.toast(said);
};

export const rememberActs = {
  "keep-every": keep(async words => {
    const { lines, added } = await rememberThis(words);
    return lines.some(({ id, kind }) => added.includes(id) && kind === "tools") ? "Kept in About you. AMC keeps lines about your tools for itself, so no AI gets this one."
      : "Kept in About you. Every AI you chat with gets it from your next message on.";
  }),
  "keep-here": keep(async words => (await rememberHere(words)).trusted ? "Kept in AGENTS.local.md. Every AI that works in this folder gets it from its next step on."
    : "Kept in AGENTS.local.md. It counts after you trust this folder."),
  "keep-not": (_, __, api) => api.draw({ remember: null, fresh: false })
};
