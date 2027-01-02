import { pricedOlderWay } from "../budgets/answerRoom.js";
import { nativeRouteFor } from "../cli-agent-options.js";
import { chatgptAdapter } from "../llm/providers/chatgptAdapter.js";
import { ON_DEVICE_ORIGIN, ON_DEVICE_PATH, onDeviceTransport } from "../llm/providers/onDevice.js";
import { credentialOptionalOrigin } from "../llm/providers/openaiCompatibleRoutes.js";
import { newChatWay } from "../llm/providers/openaiLevels.js";
import { managedModelRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { checkEgress, refusedProviders } from "../residency/checkEgress.js";
import { prepareForkWords } from "../session/forkWords.js";
import type { EvidenceEvent } from "../types.js";
import { browserAboutYou } from "../you/aboutYouChat.js";
import { settingsOf } from "../settings/settingsStore.js";
import { aiName, mainAi } from "../you/aboutYouCompanies.js";
import { pagePerson } from "../you/aboutYouPerson.js";
import { readAboutYou } from "../you/aboutYouStore.js";
import { assertPersonal, aiView } from "./nativePlanChat.js";
import { assertChosenAi } from "./nativeTaskConnections.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { authenticatedHistory } from "./nativeTaskProjection.js";
import type { NativeTaskActor, NativeTaskConfiguration, NativeTaskProvider } from "./nativeTaskTypes.js";

interface Suggestion {
  provider: NativeTaskProvider; model: string; name: string; online: boolean; sentence: string;
  /** The number of the message that this AI may answer without a question, because the person ticked its company. */
  takesOver?: number;
}

/** These mean that no answer came. A key or a sign-in that is refused is for the person to repair. */
const NO_ANSWER: readonly string[] = ["NO_CONTACT", "AI_BUSY", "QUOTA", "PLAN_USED_UP"];

/** The setting "ai.fallback". Once for each message, and never the first way out of this computer. */
export function mayTakeOver(chat: Pick<NativeTaskDescriptor, "provider" | "model" | "tookOver">, code: string, person: string, next: Suggestion, message: number, workspace?: string): boolean {
  if (!NO_ANSWER.includes(code) || chat.tookOver?.message === message || !settingsOf(person).get("ai.fallback").includes(mainAi(next.provider))) return false;
  return !next.online || chat.provider !== "ondevice" && !credentialOptionalOrigin(destination(chat.provider, chat.model ?? "", workspace));
}

// Use the same fixed Studio endpoints as ACP. Constructing an envelope sends nothing.
function destination(provider: NativeTaskProvider, model: string, workspace: string | undefined): string {
  if (provider === "ondevice") return ON_DEVICE_ORIGIN + ON_DEVICE_PATH;
  const { adapter, baseUrl } = provider === "chatgpt" ? { adapter: chatgptAdapter, baseUrl: "https://api.openai.com" }
    : nativeRouteFor(provider, {}, model, workspace);
  return adapter.envelope({ baseUrl, model, credential: null, body: Buffer.alloc(0), extraHeaders: {} }).url;
}

/** An operator may have limited a company to the chat path. Construct the same URL without starting a turn. */
export function refusedChatRoutes(workspace: string, ids: readonly NativeTaskProvider[]): Set<string> {
  return refusedProviders(workspace, ids.map(providerId => {
    if (["stub", "ondevice", "codex", "chatgpt"].includes(providerId)) return { providerId };
    try { return { providerId, chatUrl: destination(providerId, "model", workspace) }; }
    catch { return { providerId }; }
  }));
}

/**
 * Which of OpenAI's two ways a new chat takes in this folder (src/llm/providers/openaiLevels.ts), by the signed rules and
 * the signed prices here. They are read once, and only when somebody asks. An AI that a person put in their order stays
 * as they saved it, and an open chat keeps its way. The page has the same rule in chat/ais.js (`forNew`).
 */
export function openaiWays(workspace: string, agentId = "default"): (model: string) => ReturnType<typeof newChatWay> {
  let here: { readonly refused: boolean; readonly priced: readonly string[] } | undefined;
  return model => {
    here ??= { refused: refusedChatRoutes(workspace, ["openai-responses"]).size > 0, priced: pricedOlderWay(workspace, agentId) };
    return newChatWay(model, { refused: here.refused, priced: here.priced.includes(model) });
  };
}

/** An AI as a new chat takes it here. */
export function forNewChat(workspace: string, agentId?: string): <T extends { readonly provider: string; readonly model: string }>(ai: T) => T {
  const way = openaiWays(workspace, agentId);
  return ai => ai.provider === "openai" ? { ...ai, provider: way(ai.model).provider } : ai;
}

/** Recheck the original personal context before copying words. A finished answer can repeat a private line. */
export function wordsDestination(workspace: string, chat: NativeTaskDescriptor, rows: readonly EvidenceEvent[],
  provider: NativeTaskProvider, model: string): { online: boolean } | null {
  try {
    if (!chat.sessionId) return null;
    const url = destination(provider, model, workspace);
    if (managedModelRefusal(loadManagedState(), provider, model, url)) return null;
    checkEgress({ workspace, channel: "provider", providerId: provider, url, agentId: chat.agentId },
      provider === "ondevice" ? onDeviceTransport : undefined);
    if (browserAboutYou({ workspace, sessionId: chat.sessionId, agentId: chat.agentId, principal: chat.principalId,
      ais: [{ providerId: provider, baseUrl: url }] }).stops(rows)) return null;
    return { online: provider !== "ondevice" && !credentialOptionalOrigin(url) };
  } catch { return null; }
}

/** A suggestion for a recorded failure. This read never starts a chat, opens a model connection or sends a turn. */
export function nextAi(workspace: string, chat: NativeTaskDescriptor, actor: NativeTaskActor, config: NativeTaskConfiguration): Suggestion | null {
  // A rejected transport can leave pendingTurn set. Use the signed failure of this revision and a sealed turn.
  const failure = aiView(chat).failure;
  if (!failure || !["NO_CONTACT", "AI_BUSY", "KEY_REFUSED", "QUOTA", "PLAN_USED_UP", "SIGN_IN_AGAIN", "PLAN_NOT_ALLOWED"].includes(failure.code)
      || !chat.sessionId || chat.continuedBy || chat.archivedAt || chat.setup // a set-up names its AI, so no other one goes on
      || (chat.tools === "workspace" && (!config.scope.ready || config.scope.digest !== chat.toolsDigest))) return null;
  const person = pagePerson(workspace, chat.principalId);
  if (!person) return null;
  const prefs = readAboutYou(person);
  if (prefs === "damaged" || !prefs.order.length) return null;
  const rows = authenticatedHistory(workspace, chat.sessionId, chat.agentId).events;
  const copy = prepareForkWords(workspace, rows, {});
  if (copy.openTurn || !copy.messages) return null;
  const current = prefs.order.findIndex(choice => mainAi(choice.provider) === mainAi(chat.provider) && choice.model === chat.model);
  const forNew = forNewChat(workspace, chat.agentId);
  for (const choice of prefs.order.slice(current + 1).map(forNew)) {
    const offered = config.providers.find(p => p.id === choice.provider), model = choice.model;
    if (!offered || offered.id === "stub" || offered.credential?.configured === false || (chat.tools === "web" && (!offered.web?.available || offered.web.service))
      || (offered.models && !offered.models.some(m => m.id === model)) || mainAi(offered.id) === mainAi(chat.provider)) continue; // the same company has the same trouble
    const provider = offered.id;
    try {
      assertChosenAi(actor, { provider, model, tools: chat.tools });
      assertPersonal(actor, { provider, tools: chat.tools });
    } catch { continue; }
    const target = wordsDestination(workspace, chat, rows, provider, model);
    if (!target) continue;
    const sentence = "It gets your messages and the finished answers of this chat.";
    const next: Suggestion = { provider, model, name: aiName(provider), online: target.online,
      sentence: target.online ? sentence + " Your words will leave this computer." : sentence };
    return mayTakeOver(chat, failure.code, person, next, copy.messages, workspace) ? { ...next, takesOver: copy.messages } : next;
  }
  return null;
}
