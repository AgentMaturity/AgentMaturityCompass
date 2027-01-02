/**
 * "Remember that ...": one sentence from a chat, kept for every AI (docs/ABOUT_YOU.md). The person has pressed "Keep it for
 * every chat" or answered /remember. A short one becomes a line, a long one the end of the text for every AI.
 */
import { kindOfWords } from "../importers/bringLines.js";
import { changeAlways } from "./alwaysText.js";
import { addLines } from "./aboutYouLines.js";
import { ABOUT_YOU_LIMITS, AboutYouError, type AboutYou } from "./aboutYouStore.js";
import { plainLine } from "./aboutYouText.js";

/** The answer to words that stand there already. Nothing is written then. */
export const KNOWN_ALREADY = "AMC knows this already.";

const refused = (message: string): AboutYouError => new AboutYouError("NOT_ALLOWED", 409, message);

export function rememberWords(value: AboutYou, typed: string): AboutYou {
  if (!value.on) throw refused("About you is paused, so no AI would get this. End the pause first.");
  const text = plainLine(typed), { always } = value;
  if (text.length <= ABOUT_YOU_LIMITS.lineCharacters) return addLines(value, [{ kind: kindOfWords(text), text }], "you");
  // New words switch the text on. The person switched the old ones off, so they do not come back with these.
  if (always?.on === false) throw refused(`This has more than ${ABOUT_YOU_LIMITS.lineCharacters} characters, so it belongs into your text for every AI, and that text is off. Make this shorter, or switch the text on first.`);
  if (always?.text.split("\n").some(line => plainLine(line) === text)) return value;
  return changeAlways(value, { text: [always?.text, text].filter(Boolean).join("\n") });
}

/** What the person is told: where the words stand now, and whether an AI gets them. */
export function rememberedSentence(value: AboutYou, typed: string): string {
  const line = value.lines.find(one => one.text === plainLine(typed));
  if (line === undefined) return "Kept at the end of your text for every AI. Every AI you chat with gets it from your next message on.";
  return line.kind === "tools" ? "Kept in About you. AMC keeps lines about your tools for itself, so no AI gets this one."
    : "Kept in About you. Every AI you chat with gets it from your next message on.";
}
