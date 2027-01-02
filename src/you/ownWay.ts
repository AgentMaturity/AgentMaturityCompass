/**
 * One way of answering that a person wrote, chosen in a chat like a ready one (src/prompt/answerStyles.ts): the setting
 * `chat.style` with the value `own`. The words stand in the About-you file and go along as a part of it, so the pause,
 * the companies and the projects of the lines count here too. Its name stays in that file: a chat signs `own` alone.
 */
import type { GivenLine } from "../prompt/context/aboutYouContext.js";
import { mayGetLines } from "./aboutYouCompanies.js";
import { newNumber } from "./aboutYouLines.js";
import { aboutYouAllowed } from "./aboutYouPerson.js";
import { ABOUT_YOU_LIMITS, AboutYouError, readAboutYou, type AboutYou, type AboutYouOptions } from "./aboutYouStore.js";
import { identifiersIn, plainLine } from "./aboutYouText.js";
import { keptWords } from "./alwaysText.js";

export const OWN_WAY = "own";
/** The value that points at the words this person wrote. Nobody can give it to somebody else, and no file brings it. */
export const isOwnWay = (setting: string, value: unknown): boolean => setting === "chat.style" && value === OWN_WAY;
export const NO_OWN_WAY = "You have not written your own way yet. Write it on the page About you, or with: amc me way";
const NORMAL = "the answer comes in the normal way.";

export const wayForAi = ({ on, way }: AboutYou): readonly GivenLine[] => on && way !== undefined ? [{ id: way.id, kind: "way", text: way.text }] : [];

function keptName(typed: string): string {
  const name = plainLine(typed), [found] = identifiersIn(name);
  if (name === "") throw new AboutYouError("LINE_EMPTY", 400, "Give your way of answering a name.");
  if (name.length > ABOUT_YOU_LIMITS.wayNameCharacters) throw new AboutYouError("LINE_TOO_LONG", 400, `This name has ${name.length} characters. ${ABOUT_YOU_LIMITS.wayNameCharacters} fit. Make it shorter.`);
  if (found !== undefined) throw new AboutYouError("IDENTIFIER_FOUND", 400, `The name holds what looks like ${found}. Take it out first.`);
  return name;
}

/** Keeps a new name and new words, or takes the way away with an empty text. */
export function changeWay(value: AboutYou, change: { readonly name: string; readonly text: string }): AboutYou {
  const { way, ...rest } = value;
  if (change.text.trim() === "") return rest;
  const text = keptWords(change.text, ABOUT_YOU_LIMITS.wayCharacters, "This text has no words. Write how the AI should answer."), name = keptName(change.name);
  if (way?.text === text && way.name === name) return value;
  return { ...value, way: way?.text === text ? { ...way, name } : { id: newNumber(), name, text, at: new Date().toISOString() } };
}

/** The person's own way, or null when there is none or AMC cannot read it. */
export function ownWay(person: string | null, options: AboutYouOptions = {}): NonNullable<AboutYou["way"]> | null {
  const kept = person === null ? "damaged" : readAboutYou(person, options);
  return kept === "damaged" ? null : kept.way ?? null;
}

/** Why the own way stays out of a chat of this person, or null when it goes along. What is not named is not asked. */
export function ownWayStaysOut(person: string | null, { workspace, ai, ...options }: AboutYouOptions & { readonly ai?: string }): string | null {
  const kept = person === null ? "damaged" : readAboutYou(person, options);
  if (kept === "damaged" || kept.way === undefined) return `You have not written your own way yet, so ${NORMAL}`;
  if (!kept.on) return `About you is paused, so ${NORMAL}`;
  return (workspace === undefined || aboutYouAllowed(workspace).allowed) && (ai === undefined || mayGetLines(ai, kept.hiddenFrom)) ? null : `This AI does not get your own words, so ${NORMAL}`;
}
