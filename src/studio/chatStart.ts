/**
 * What a new chat begins with: the AIs that a person put in order, first one first (docs/ABOUT_YOU.md). It only fills in
 * the first choice. Whether that AI can answer, and whether this person may ask it, is checked where a chat starts.
 */
import { workNow } from "../you/aboutYouChoices.js";
import { pagePerson } from "../you/aboutYouPerson.js";
import { readAboutYou, type AboutYou, type AiChoice, type MenuAi } from "../you/aboutYouStore.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";

export interface ChatStart {
  /** The whole order as the person saved it, also an AI that cannot answer now: the page says why it does not. */
  readonly ais: readonly MenuAi[];
  /** The AI for each kind of work that the person chose one for. Absent when there is none. */
  readonly work?: ReturnType<typeof workNow>;
  /** AMC cannot read what the person saved, so nothing in it counts. */
  readonly damaged?: true;
}

/** What a person saved for new chats. Nobody, an empty order and a file that cannot be read choose nothing. */
export function chatStartOf(person: string | null): ChatStart | null {
  if (person === null) return null;
  const saved = readAboutYou(person);
  if (saved === "damaged") return { ais: [], damaged: true };
  const work = workNow(saved);
  return { ais: saved.order, ...(Object.keys(work).length > 0 && { work }) };
}

export const chatStart = (actor: Pick<NativeTaskActor, "principalId" | "demo">, workspace: string): { readonly start?: ChatStart } => {
  const start = actor.demo ? null : chatStartOf(pagePerson(workspace, actor.principalId));
  return start === null ? {} : { start };
};

/** The order with this AI in front. It keeps its own name, and the others stay behind it. */
export function withFirst(value: AboutYou, { provider, model }: AiChoice): AboutYou {
  const isFirst = (one: AiChoice): boolean => one.provider === provider && one.model === model;
  return { ...value, order: [value.order.find(isFirst) ?? { provider, model }, ...value.order.filter(one => !isFirst(one))].slice(0, 40) };
}
