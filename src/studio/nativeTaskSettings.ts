/** The settings a chat in the browser starts with (src/settings/chatSettings.ts), as its signed record keeps them. */
import { chatChoices, recordedChoices, type ChatAi, type Choices } from "../settings/chatSettings.js";
import { saidSize } from "../settings/chat/limits.js";
import type { SettingId } from "../settings/register.js";
import { assertOwnWay, SettingsError, settingsFrom, settingsOf, type Settings } from "../settings/settingsStore.js";
import { browserPerson, pagePerson } from "../you/aboutYouPerson.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { isPrivate } from "./nativeTaskPrivate.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

type Recorded = Pick<NativeTaskDescriptor, "settings">;

/** An agent with its own instruction gets no way of answering, so the record of its chat names none. */
const fitting = (ai: ChatAi, asked: Choices | undefined): Choices | undefined =>
  ai.ownInstruction === true && asked !== undefined ? Object.fromEntries(Object.entries(asked).filter(([id]) => id !== "chat.style")) : asked;

function recorded(ai: ChatAi, kept: Pick<Settings, "get" | "source">, asked: Choices | undefined, tried = false): Recorded {
  const settings = recordedChoices(chatChoices({ ...ai, private: asked?.["chat.private"] === true }, kept, fitting(ai, asked), tried));
  return Object.keys(settings).length === 0 ? {} : { settings };
}
/** A refusal of the settings as the refusal of a chat. */
function inWordsOfAChat(work: () => Recorded): Recorded {
  try { return work(); } catch (error) {
    throw error instanceof SettingsError ? new NativeTaskServiceError(error.code, error.statusCode, error.message) : error;
  }
}

/** The number of steps among checked choices, or undefined when nobody chose one. */
export const chosenSteps = (choices: Choices | undefined): number | undefined => {
  const steps = choices?.["chat.steps"];
  return typeof steps === "number" ? steps : undefined;
};

/** The size of the memory of its AI that the person gave when the chat began, or null. */
export const recordedSize = ({ provider, model, settings }: Pick<NativeTaskDescriptor, "provider" | "model" | "settings">): number | null =>
  saidSize({ provider, model }, (settings?.["ai.memory-size"] ?? {}) as Readonly<Record<string, string>>);

/** A new chat of a person: the choices for this chat over the ones that they keep. */
export function settingsForChat(principal: string, ai: ChatAi, asked: Choices | undefined): Recorded {
  const person = browserPerson(principal);
  return inWordsOfAChat(() => { assertOwnWay(ai.workspace === undefined ? person : pagePerson(ai.workspace, principal), asked ?? {}); return recorded(ai, settingsOf(person), asked); });
}

/**
 * A chat that goes on from another one works as that one did, except for the new choices. A value that only the AI
 * before needed stays behind: there the person's own choice counts again. A level that the person keeps for the next AI
 * (`ai.effort`) counts there too. The copy of a private chat is private too.
 */
export function settingsForNext(parent: Pick<NativeTaskDescriptor, "principalId" | "settings" | "provider" | "model" | "tools">, ai: ChatAi, asked: Choices | undefined): Recorded {
  const secret = isPrivate(parent);
  if (asked?.["chat.private"] === true && !secret) throw new NativeTaskServiceError("PRIVATE_NEW_ONLY", 409, "Only a new chat can be private, because the words of this one stand in another chat already.");
  const before = settingsFrom(parent.settings ?? {}), usual = settingsOf(browserPerson(parent.principalId));
  const forced = new Set<SettingId>(chatChoices(parent, before).filter(({ from }) => from === "ai").map(({ id }) => id));
  if (parent.provider !== ai.provider || parent.model !== ai.model) forced.add("ai.effort");
  forced.add("ai.memory-size"); // the record names the AI before only
  const kept: Pick<Settings, "get" | "source"> = {
    get: <K extends SettingId>(id: K) => (forced.has(id) ? usual : before).get(id),
    source: id => (forced.has(id) ? usual : before).source(id)
  };
  return inWordsOfAChat(() => recorded(ai, kept, secret ? { ...asked, "chat.private": true } : asked, parent.provider === ai.provider && parent.model === ai.model));
}
