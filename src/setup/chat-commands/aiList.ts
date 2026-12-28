/** The AIs that this computer can use now (src/llm/myAis.ts): the person's own order, then those of the last chats, then the rest. Asked only when a person opens the list. */
import { openStore } from "../../cli-credentials-commands.js";
import { AI_COMPANIES } from "../../llm/aiCompanies.js";
import { myAis, type MyAis } from "../../llm/myAis.js";
import { STUDIO_LOCAL_PROVIDERS } from "../../llm/studioProviders.js";
import { chatStartOf } from "../../studio/chatStart.js";
import { forNewChat } from "../../studio/chatNext.js";
import { goesAroundProxy } from "../../studio/firmProxy.js";
import { mainAi } from "../../you/aboutYouCompanies.js";
import { terminalPerson } from "../../you/aboutYouPerson.js";
import { listChats } from "../nativeInteractiveNavigation.js";
import type { ChatCommandView } from "./command.js";

/** `called`: the name that the person gave it. Only the person sees it. */
export interface AiChoice { readonly provider: string; readonly model: string; readonly called?: string | undefined }

export const sameAi = (one: AiChoice, other: AiChoice | null): boolean => one.provider === other?.provider && one.model === other.model;

/** `only`: this company or program and no other. */
async function everyAi({ workspace, amc, own: { credentialsHome: home, credentialsFile: file } }: ChatCommandView, only?: MyAis["provider"]): Promise<{ readonly lists: readonly MyAis[]; readonly closed?: string | undefined }> {
  if (goesAroundProxy(workspace, process.env)) { // another program of AMC asks then
    const { code, stdout } = await amc(["models", "list", "--json", ...(only === undefined ? [] : ["--provider", only]), ...(home === undefined ? [] : ["--credentials-home", home]), ...(file === undefined ? [] : ["--credentials-file", file])]);
    return { lists: code === 0 ? JSON.parse(stdout) as readonly MyAis[] : [] }; // it said itself why there is no list
  }
  const store = openStore({ ...(home === undefined ? {} : { home }), ...(file === undefined ? {} : { file }), allowLocked: true });
  try { return { lists: await myAis({ workspace, credentials: store, only }), closed: store.locked?.message }; } finally { await store.close(); }
}

/** Whether this company or program has the AI in its list now. Null: it gave no list, so nobody can say. */
export async function inList(chat: ChatCommandView, { provider, model }: AiChoice): Promise<boolean | null> {
  const main = mainAi(provider), from = [...AI_COMPANIES.map(({ id }) => id), ...STUDIO_LOCAL_PROVIDERS].find(id => id === main);
  if (from === undefined) return null;
  const one = (await everyAi(chat, from)).lists.find(list => list.provider === from);
  return one === undefined || one.problem !== null || !one.complete ? null : one.models.some(({ id }) => id === model);
}

/** `problems`: why a company with a key gave no list, or why the saved keys stay closed. A program that does not run here is no problem. */
export async function aiList(chat: ChatCommandView): Promise<{ readonly ais: readonly AiChoice[]; readonly problems: readonly string[] }> {
  const now = chat.model === null ? null : { provider: chat.provider, model: chat.model }, newer = forNewChat(chat.workspace, chat.agentId);
  /** The AI of this chat keeps its way to OpenAI. */
  const way = (ai: AiChoice): AiChoice => sameAi(ai, now) ? ai : newer(ai);
  const { lists, closed } = await everyAi(chat), all = lists.flatMap(({ provider, models }) => models.map(({ id }) => way({ provider, model: id })));
  const own: readonly AiChoice[] = chatStartOf(terminalPerson(chat.workspace))?.ais ?? [], used = listChats(chat.workspace, chat.agentId).flatMap(({ ai }): AiChoice[] => ai === null ? [] : [ai]);
  const first = [...own, ...used].map(way).filter((ai, at, every) => all.some(one => sameAi(one, ai)) && every.findIndex(one => sameAi(one, ai)) === at);
  return { ais: [...first, ...all.filter(ai => !first.some(one => sameAi(one, ai)))], problems: [...(closed === undefined ? [] : [closed]), ...lists.flatMap(({ problem, silent }) => problem === null || silent ? [] : [problem])] };
}
