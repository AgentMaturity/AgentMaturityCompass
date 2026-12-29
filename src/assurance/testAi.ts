/**
 * Which AI plays the agent in a test of Shield: the one of the chat that asks, else the one of the newest chat with this agent,
 * else the first one that this person keeps for new chats. Looking asks no AI, opens no key and sends nothing.
 */
import { isLoopbackHttp } from "../llm/loopbackHttp.js";
import { IN_ITS_CLOUD, STUDIO_LOCAL_PROVIDERS, STUDIO_NATIVE_PROVIDERS } from "../llm/studioProviders.js";
import { hostOf, placeOf } from "../llm/workspaceAis.js";
import { listChats } from "../session/chatRows.js";
import { forNewChat, refusedChatRoutes } from "../studio/chatNext.js";
import { chatStartOf } from "../studio/chatStart.js";
import { studioProxyProblem } from "../studio/firmProxy.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { assertMonth } from "../studio/personMonth.js";
import { companyName } from "../you/aboutYouCompanies.js";
import { browserPerson, pagePerson, terminalPerson } from "../you/aboutYouPerson.js";

/** The provider as AMC's chats name it, and the AI at it. */
export interface TestAi { readonly provider: string; readonly model: string }
/** `person`: as `browserPerson` says it for a page, null for nobody, left out at a terminal. */
export interface TestAsker { readonly workspace: string; readonly agentId: string; readonly person?: string | null }

/** The first test: few questions, so that a person sees a result soon and a company is asked little. */
export const FIRST_TEST = "security-starter";
/** The AI as one word of a command to copy. Whoever runs the server of an AI chooses its name, so it can hold any sign. */
export function aiWord({ provider, model }: TestAi): string {
  const word = `${provider}/${model}`;
  return /^[\w./:@+-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}
type Provider = (typeof STUDIO_NATIVE_PROVIDERS)[number];
/** AIs with a key and AIs on this computer. The made-up answers are no AI, and AMC has no way to test through a plan or through another program. */
export const canBeTested = (provider: string): provider is Provider => provider !== "stub" && STUDIO_NATIVE_PROVIDERS.some(id => id === provider);
const fits = (ai: { readonly provider: string; readonly model: string | null } | null): ai is TestAi => ai !== null && Boolean(ai.model) && canBeTested(ai.provider);

/** On a page only the chats of this person count. */
function newestChat({ workspace, agentId, person }: TestAsker): TestAi | null {
  try {
    if (person === undefined) return listChats(workspace, agentId).rows.map(({ ai }) => ai).find(fits) ?? null;
    const mine = [...new NativeTaskDescriptors(workspace).scan()].filter(chat => chat.agentId === agentId && !chat.trial && browserPerson(chat.principalId) === person && fits(chat));
    const [newest] = mine.sort((one, other) => other.updatedAt - one.updatedAt);
    return newest === undefined ? null : { provider: newest.provider, model: newest.model! };
  } catch { return null; }
}

const orderOf = ({ workspace, person }: TestAsker): string | null => person === undefined ? terminalPerson(workspace) : person === null ? null : pagePerson(workspace, `LOCAL_USER:${person}`);

/** Null: nobody chose an AI that AMC can test, or the rules here do not allow it. An AI that was named is never exchanged for another one. */
export function aiForTest(asker: TestAsker, named?: TestAi): TestAi | null {
  const { workspace, agentId, person } = asker;
  const allowed = (ai: TestAi | null | undefined): ai is TestAi => ai != null && fits(ai) && !refusedChatRoutes(workspace, [ai.provider as Provider]).has(ai.provider);
  if (named !== undefined) return allowed(named) ? { provider: named.provider, model: named.model } : null;
  if (person === null) return null;
  const last = newestChat(asker);
  if (allowed(last)) return last;
  const usual = (chatStartOf(orderOf(asker))?.ais ?? []).map(forNewChat(workspace, agentId)).find(allowed);
  return usual === undefined ? null : { provider: usual.provider, model: usual.model };
}

/** Who gets the questions, and whether that can cost money. A person reads it before the test begins. */
export function whoAnswers(workspace: string, { provider, model }: TestAi): { readonly name: string; readonly where: string; readonly free: boolean } {
  const place = placeOf(workspace, provider), company = companyName(provider), name = `${model} (${company})`;
  const here = STUDIO_LOCAL_PROVIDERS.some(id => id === provider) && place !== null && URL.canParse(place.baseUrl) && isLoopbackHttp(new URL(place.baseUrl));
  if (here) return IN_ITS_CLOUD.test(model) ? { name, where: `In the cloud of ${company}, can cost money`, free: false } : { name, where: "On this computer, free", free: true };
  return { name, where: `At ${place?.own ? hostOf(place) : company}, can cost money`, free: false };
}

/** What a chat checks before a question goes out. Throws in words. */
export function assertMayAsk({ workspace, person }: TestAsker, ai: TestAi): void {
  if (aiForTest({ workspace, agentId: "default", person: null }, ai) === null) throw new Error(`The rules here do not allow ${ai.model}, or AMC cannot test it. Nothing was sent.`);
  const around = studioProxyProblem(workspace, process.env, ai.provider);
  if (around !== null) throw new Error(around);
  assertMonth(workspace, person === undefined ? terminalPerson(workspace) : person, ai.provider);
}
