import { AI_COMPANIES } from "../../llm/aiCompanies.js";
import { nativeRouteDefaults } from "../../llm/nativeRouteDefaults.js";
import { STUDIO_LOCAL_PROVIDERS } from "../../llm/studioProviders.js";
import { aiName } from "../../you/aboutYouCompanies.js";
import { escapeTerminalControls } from "../../utils/terminalEscape.js";
import { listChats } from "../nativeInteractiveNavigation.js";
import { aiList, type AiChoice } from "./aiList.js";
import type { ChatCommand, ChatCommandView } from "./command.js";
import { turned } from "./own.js";

/** Who gets the words. */
export const companyName = (provider: string): string => AI_COMPANIES.find(one => one.id === provider)?.name ?? aiName(provider);
const same = (one: AiChoice, other: AiChoice | null): boolean => one.provider === other?.provider && one.model === other.model;

/** The list, with the AIs of the last chats first. Null when the person takes nothing. */
async function fromList({ workspace, agentId, provider, model, say, pick, own }: ChatCommandView, only?: string): Promise<AiChoice | null> {
  const now = provider === "stub" || model === null ? null : { provider, model };
  say(now === null ? "This chat uses made-up answers now." : `This chat goes to ${now.model} (${companyName(provider)}) now.`);
  const { credentialsHome: home, credentialsFile: file } = own;
  const asked = await own.until("Asking the companies for their AIs", aiList(workspace, { ...(home === undefined ? {} : { home }), ...(file === undefined ? {} : { file }) }));
  if (asked === null) return null;
  const ais = asked.ais.filter(ai => only === undefined || ai.provider === only), { problems } = asked;
  problems.forEach(say);
  const used = listChats(workspace, agentId).map(row => row.ai);
  const first = used.filter((ai, at): ai is AiChoice => ai !== null && used.findIndex(one => one !== null && same(ai, one)) === at && ais.some(one => same(one, ai)));
  const rows = [...first, ...ais.filter(ai => !first.some(one => same(one, ai)))].filter(ai => !same(ai, now));
  if (rows.length === 0 && only !== undefined) { say(`AMC has no list of the AIs of ${companyName(only)}. Type the name too, as in /model mistral mistral-large-latest.`); return null; }
  if (rows.length === 0) { say("There is no other AI to choose. AMC lists the AIs of each company whose key it has, and of the programs that run on this computer. amc credentials set ANTHROPIC_API_KEY saves a key. If you know the name, type it: /model <name>."); return null; }
  return pick("Which AI?", rows.map(ai => ({ name: `${ai.model} · ${companyName(ai.provider)}`, value: ai })));
}

export const model: ChatCommand = {
  name: "model",
  group: "ai",
  words: "[name]",
  description: "Show the AI, or take another one",
  async run(words, chat) {
    const [first = "", second] = words.split(/\s+/), known = first !== "" && (nativeRouteDefaults(first) !== null || STUDIO_LOCAL_PROVIDERS.some(id => id === first)), company = second !== undefined && known;
    const alone = second === undefined && known ? first : undefined; // the name of a company is no AI
    if (words !== "" && second !== undefined && !company) { chat.error("A name of an AI has no spaces. For another company, type its name first: /model mistral mistral-large-latest."); return; }
    if (words !== "" && !known && chat.provider === "stub") { chat.error("This chat uses made-up answers. Type /model to choose an AI, or the company and its AI: /model mistral mistral-large-latest."); return; }
    const next = words === "" || alone !== undefined ? await fromList(chat, alone) : company ? { provider: first, model: second } : { provider: chat.provider, model: first };
    if (next === null) { chat.say("Nothing was changed."); return; }
    const agree = async (): Promise<boolean> => {
      const recorded = listChats(chat.workspace, chat.agentId).find(row => row.chat.sessionId === chat.sessionId)?.chat;
      // A copy also holds what was said before it.
      const what = recorded === undefined || recorded.parentSessionId !== null ? "everything in it until now" : recorded.turns === 1 ? "its question and answer" : `its ${recorded.turns} questions and answers`;
      const yes = await chat.question(`From now on this chat goes to ${companyName(next.provider)}, with ${what}. Go on? Type y (Enter cancels): `);
      if (yes?.trim().toLowerCase() === "y") return true;
      chat.say("Nothing was changed.");
      return false;
    };
    if (!await turned(chat.own, next, chat.error, next.provider !== chat.provider && chat.sessionId !== null ? agree : undefined)) return;
    chat.say(`${escapeTerminalControls(next.model)} (${companyName(next.provider)}) answers from your next question on.`);
  }
};
