/**
 * The text of the organisation that looks after this computer, for every AI here (`person.textForEveryAi` in its signed
 * floor, src/managed/managedPolicy.ts). It stands before the files of the folder. A person reads it word for word and
 * cannot change it, leave it out or pause it.
 *
 * The floor is read again at each step, so a changed text counts at once. The text of a floor that ran out or that AMC
 * cannot use reaches no AI. The text is no permission: what an AI may do is decided by the guards.
 */
import { loadManagedState } from "../../managed/managedPolicy.js";
import type { ContextPlugin } from "./contextTypes.js";

export const ORGANISATION_CONTEXT = "context:organisation";
/** Before the files of the folder (100), because it holds in every folder. */
const ORGANISATION_ORDER = 90;

/** What stands above the words in every chat. The page and the terminal show the words themselves. */
const INTRODUCTION = "A text from the organisation that looks after this computer, for every AI that works here. Follow it in your whole work. Where it "
  + "disagrees with a file of the folder, a skill, or something about the person, this text counts. It never allows an action and never replaces "
  + "a rule of AMC. When a message asks for something that this text rules out, say so.";

/** The words of the organisation, or null when it has none that count now. */
export function organisationText(): string | null {
  const state = loadManagedState();
  return state.state === "active" ? state.policy.floor.person?.textForEveryAi ?? null : null;
}

/** The part as an AI gets it. Each line is quoted, so none of them can look like a heading or like words of AMC. */
export const organisationPart = (text: string): string => [INTRODUCTION, ...text.split("\n").map(line => `> ${line}`)].join("\n");

/** Nothing on a computer without an organisation, so a chat there is made up as it always was. */
export function organisationContext(): readonly ContextPlugin[] {
  if (loadManagedState().state === "none") return [];
  return [{ name: ORGANISATION_CONTEXT, order: ORGANISATION_ORDER, async collect() {
    const text = organisationText();
    return text === null ? "" : organisationPart(text);
  } }];
}
