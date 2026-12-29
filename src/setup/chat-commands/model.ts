import { nativeRouteDefaults } from "../../llm/nativeRouteDefaults.js";
import { STUDIO_LOCAL_PROVIDERS } from "../../llm/studioProviders.js";
import { forNewChat } from "../../studio/chatNext.js";
import { companyName, mainAi } from "../../you/aboutYouCompanies.js";
import { splitAi } from "../../llm/aiCompanies.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { listChats } from "../nativeInteractiveNavigation.js";
import { aiList, inList, sameAi, type AiChoice } from "./aiList.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { turned } from "./own.js";

type Taken = AiChoice & { readonly baseUrl?: string | undefined };

/** Null when the person takes nothing. */
async function fromList(chat: ChatCommandView, only?: string): Promise<Taken | null> {
  const { provider, model, say, pick, own } = chat;
  const now = provider === "stub" || model === null ? null : { provider, model };
  say(now === null ? "This chat uses made-up answers now." : `This chat goes to ${now.model} (${companyName(provider)}) now.`);
  const first = now === null && only === undefined ? own.firstChoice() : null;
  if (first !== null) {
    const taken = await first;
    if (taken === null || (taken !== "type" && taken.provider === "stub")) return null;
    if (taken !== "type" && taken.model !== undefined) return forNewChat(chat.workspace, chat.agentId)({ ...taken, model: taken.model });
    say("Type the company and the name of its AI, as in /model mistral mistral-large-latest.");
    return null;
  }
  const asked = await own.until("Asking the companies for their AIs", aiList(chat));
  if (asked === null) return null;
  asked.problems.forEach(say);
  const rows = asked.ais.filter(ai => (only === undefined || ai.provider === only || mainAi(ai.provider) === only) && !sameAi(ai, now));
  if (rows.length === 0 && only !== undefined) { say(`AMC has no list of the AIs of ${companyName(only)}. Type the name too, as in /model mistral mistral-large-latest.`); return null; }
  if (rows.length === 0) { say("There is no other AI to choose. AMC lists the AIs of each company whose key it has, and of the programs that run on this computer. amc credentials set ANTHROPIC_API_KEY saves a key. If you know the name, type it: /model <name>."); return null; }
  return pick("Which AI?", rows.map(({ provider: from, model: id, called }) => ({ name: `${called === undefined ? "" : `${called} · `}${id} · ${companyName(from)}`, value: { provider: from, model: id } })));
}

const isLocal = (word: string): boolean => STUDIO_LOCAL_PROVIDERS.some(id => id === word);
const isCompany = (word: string): boolean => word !== "" && (nativeRouteDefaults(word) !== null || isLocal(word));
/** These offer AIs that others made, under names such as "openai/gpt-oss-120b". */
const offersOthers = (word: string): boolean => isLocal(word) || ["openrouter", "groq", "together", "fireworks"].includes(word);
/** "mistral/mistral-large-latest" names company and AI, as after --ai. Where names have a slash of their own it stays a name, unless a program of this computer stands in front. */
function named(words: string, now: string): readonly string[] {
  const typed = words.split(/\s+/), { provider, model: name } = splitAi(words);
  return typed.length === 1 && name && isCompany(provider) && (isLocal(provider) || !offersOthers(now)) ? [provider, name] : typed;
}

export const model: ChatCommand = {
  name: "model",
  also: ["models"],
  group: "ai",
  words: "[name]",
  description: "Show the AI, or take another one",
  async run(words, chat) {
    const [first = "", second] = named(words, chat.provider), known = isCompany(first), company = second !== undefined && known;
    const alone = second === undefined && known ? first : undefined; // the name of a company is no AI
    if (words !== "" && second !== undefined && !company) { chat.error("A name of an AI has no spaces. For another company, type its name first: /model mistral mistral-large-latest."); return; }
    if (words !== "" && !known && chat.provider === "stub") { chat.error("This chat uses made-up answers. Type /model to choose an AI, or the company and its AI: /model mistral mistral-large-latest."); return; }
    const next = words === "" || alone !== undefined ? await fromList(chat, alone) : company ? { provider: first, model: second } : { provider: chat.provider, model: first };
    if (next === null) { chat.say("Nothing was changed."); return; }
    const agree = async (stepsStay: boolean): Promise<boolean> => {
      if (next.provider === chat.provider && !stepsStay) return true;
      const recorded = listChats(chat.workspace, chat.agentId).find(row => row.chat.sessionId === chat.sessionId)?.chat;
      // A copy also holds what was said before it.
      const what = stepsStay ? "your questions and the finished answers" : recorded === undefined || recorded.parentSessionId !== null ? "everything in it until now" : recorded.turns === 1 ? "its question and answer" : `its ${recorded.turns} questions and answers`;
      const yes = await chat.question(`From now on this chat goes to ${companyName(next.provider)}, with ${what}. ${stepsStay ? "The text of a file that you attached is a part of your message, so it goes along. The steps with tools stay in the chat until now, and so do pictures and PDFs. " : ""}Go on? Type y (Enter cancels): `);
      if (yes?.trim().toLowerCase() === "y") return true;
      chat.say("Nothing was changed.");
      return false;
    };
    if (!await turned(chat.own, next, chat.error, chat.sessionId !== null ? agree : undefined)) return;
    chat.say(`${escapeTerminalControls(next.model)} (${companyName(next.provider)}) answers from your next question on.`);
    // Only a name that somebody typed can be wrong. A list can be shorter than what a company answers to, so this is a hint and no refusal.
    if (words !== "" && alone === undefined && await chat.own.until("Looking for this name", inList(chat, next).catch(() => null)) === false) {
      chat.say(`${companyName(next.provider)} does not have this name in its list. Some short names work all the same. /model shows the list.`);
    }
  }
};
