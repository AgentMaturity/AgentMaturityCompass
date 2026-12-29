// "Remember that ...": a card under a question that begins like this. "I want an agent that ...": a card under its answer.
// They look at the first words of what the person typed and sent here, and at nothing else: no answer, no file, no helper.
// No AI decides, and nothing goes out for it.
import { html } from "../look/html.js";
import { btn } from "../look/kit.js";
import { ico } from "../look/icons.js";
import { draft, keepDraft } from "./bar.js";
import { now } from "./flow.js";
import { questionIn } from "./forThisChat.js";
import { keepsAboutYou } from "../self/facts.js";
import { isPrivate } from "./private.js";
import { rememberHere, rememberThis } from "./server.js";

/** What stands before the words. "Merk dir, dass ..." stays as it is, because its words make no sentence without it. */
const BEGINS = [/^(?:please\s+)?remember(?:\s+that\s+|\s*:\s*)/i, /^(?:please\s+)?from now on\s*[,:]?\s+/i,
  /^(?:bitte\s+)?merke?\s+dir\s*:\s*/i, /^(?:bitte\s+)?(?:ab jetzt|ab sofort|von jetzt an|von nun an)\s*[,:]?\s+/i, /^(?=(?:bitte\s+)?merke?\s+dir,?\s+dass\s)/i];

/** The sentence to keep, or "". A question ("Remember that film?") is none. */
function wishIn(text) {
  const line = text.trim().split("\n")[0].trim(), begin = BEGINS.find(one => one.test(line));
  const words = begin && !line.endsWith("?") ? line.replace(begin, "").trim() : "";
  return words && words[0].toUpperCase() + words.slice(1);
}

/** Sentences that ask for an agent and say what for. */
const AGENT = [/^(?:please\s+)?i(?:'d|\s+would)?\s+(?:want|need|like)\s+an?\s+(?:\S+\s+){0,2}agent,?\s+(?:that|which|who)\s+\S/i,
  /^(?:please\s+)?(?:(?:can|could)\s+you\s+|i(?:'d|\s+would)?\s+(?:want|need|like)\s+to\s+)?(?:make|build|create)\s+(?:me\s+)?an?\s+(?:\S+\s+){0,2}agent,?\s+(?:that|which|who|for|to)\s+\S/i,
  /^(?:bitte\s+)?(?:ich\s+(?:will|möchte|brauche)|(?:bau|erstell|mach)e?(?:\s+mir)?)\s+einen\s+(?:\S+\s+){0,2}agenten,?\s+(?:der|die|für)\s+\S/i];
const asksForAgent = (text) => AGENT.some((one) => one.test(text?.trim() ?? ""));

/* The offers of this window lie beside its drafts. So one comes back with its chat, as long as the person has not answered it. */
const WAIT = "offers", MOST = 9;
const offers = () => JSON.parse(draft(WAIT) || "[]");
const keepOffers = (list) => keepDraft(WAIT, list.length > 0 && JSON.stringify(list.slice(-MOST)));
const offerFor = ({ you }) => offers().find(({ asked }) => asked === questionIn(you ?? "").trim());
/** The person answered the card at the last question. */
export function answered(api) {
  const offer = offerFor(now(api.state).turns.at(-1) ?? {});
  keepOffers(offers().filter(({ asked }) => asked !== offer?.asked));
}

/** Called when the person sends the field. Nothing of a private chat is kept. An agent is offered once in a chat. */
export function notice(api, typed) {
  const { chat, tune, ai, can } = api.state, asked = typed.trim(), words = keepsAboutYou(api.me) && wishIn(typed);
  const agent = !words && !can.demo && asksForAgent(asked) && !now(api.state).turns.some(({ you }) => asksForAgent(you));
  if ((!words && !agent) || ai?.helperId || isPrivate({ task: chat?.task, tune })) return;
  keepOffers([...offers().filter((one) => one.asked !== asked), { asked, ...(agent ? { agent } : { words }) }]);
}

export const agentCard = (turn, index) => offerFor(turn)?.agent && html`<div class="c-remember"><p>${ico("agents", 20)}<strong>An agent for this?</strong></p>
  <p>AMC takes your words as its job. You read and change them first.</p>
  <div class="actions">${btn("Make an agent from this", { act: "offer-agent", val: String(index) })}${btn("No", { act: "keep-not", quiet: true })}</div></div>`;

export const rememberCard = ({ folder, can }, turn, words = offerFor(turn)?.words) => words && html`<form class="c-remember" data-act="keep-every">
  <label for="c-remember">${ico("memory", 20)}<strong>Remember this?</strong></label>
  <textarea id="c-remember" rows="2" maxlength="4000">${"\n" + words}</textarea>
  <div class="actions">${btn("Keep it for every chat", { act: "keep-every" })}${folder && can.owner && btn("Only in this folder", { act: "keep-here" })}${
    btn("No", { act: "keep-not", quiet: true })}</div></form>`;

/** Keeps the words as they stand in the card now, and says where they are. */
const keep = save => async (_, __, api) => {
  const said = await save(document.getElementById("c-remember").value);
  answered(api);
  api.draw({ fresh: false });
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
  "keep-not"(_, __, api) {
    answered(api);
    api.draw({ fresh: false });
  }
};
