/**
 * What a new chat begins with: the AIs that a person put in order, first one first (docs/ABOUT_YOU.md). It only fills in
 * the first choice. Whether that AI can answer, and whether this person may ask it, is checked where a chat starts.
 */
import { mainAi } from "../you/aboutYouCompanies.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { readAboutYou, type AboutYou, type AiChoice } from "../you/aboutYouStore.js";
import type { NativeTaskActor } from "./nativeTaskTypes.js";

export interface ChatStart {
  /** The whole order as the person saved it, also an AI that cannot answer now: the page says why it does not. */
  readonly ais: readonly AiChoice[];
  /** AMC cannot read what the person saved, so nothing in it counts. */
  readonly damaged?: true;
}

/** What a person saved for new chats. Nobody, an empty order and a file that cannot be read choose nothing. */
export function chatStartOf(person: string | null): ChatStart | null {
  if (person === null) return null;
  const saved = readAboutYou(person);
  return saved === "damaged" ? { ais: [], damaged: true } : { ais: saved.order };
}

export const chatStart = (actor: Pick<NativeTaskActor, "principalId" | "demo">): { readonly start?: ChatStart } => {
  const start = actor.demo ? null : chatStartOf(browserPerson(actor.principalId));
  return start === null ? {} : { start };
};

/** The order with this AI in front. An order holds one AI of each company, so another model takes the place of the old one. */
export const withFirst = (value: AboutYou, first: AiChoice): AboutYou =>
  ({ ...value, order: [first, ...value.order.filter(one => mainAi(one.provider) !== mainAi(first.provider))].slice(0, 40) });
