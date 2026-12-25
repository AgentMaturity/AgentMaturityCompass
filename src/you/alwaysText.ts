/**
 * One text of a person's own that goes along to every AI they chat with, as Claude Code, Codex and others have it. It
 * stands in the file beside the lines (./aboutYouStore.ts) and holds with them: the same pause, the same companies, the
 * same projects. Its words go through the check of a line, one line at a time.
 */
import type { GivenLine } from "../prompt/context/aboutYouContext.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { linesForAi, newNumber } from "./aboutYouLines.js";
import { identifiersIn, plainLine } from "./aboutYouText.js";
import { ABOUT_YOU_LIMITS, AboutYouError, type AboutYou } from "./aboutYouStore.js";

/** Everything that goes along with a message: the lines that are on, then the text. */
export function wordsForAi(value: AboutYou): readonly GivenLine[] {
  const { on, always } = value;
  return [...linesForAi(value), ...(on && always?.on === true ? [{ id: always.id, kind: "text", text: always.text }] : [])];
}

/** A text as AMC keeps it, or a refusal that names the line and never its words. A step to the right stays, for lists. */
export function keptWords(typed: string, most: number, empty: string): string {
  const lines = typed.split(/\r\n|[\n\r\u2028\u2029]/).map(line => `${/^[ \t]*/.exec(line)![0].replace(/\t/g, "  ")}${plainLine(line)}`.trimEnd());
  const text = lines.join("\n").replace(/^\n+|\n+$/g, "");
  if (text === "") throw new AboutYouError("LINE_EMPTY", 400, empty);
  if (text.length > most) {
    throw new AboutYouError("LINE_TOO_LONG", 400,
      `This text has ${text.length.toLocaleString("en-US")} characters. ${most.toLocaleString("en-US")} fit. Make it shorter.`);
  }
  for (const [index, line] of lines.entries()) {
    const [found] = identifiersIn(line);
    if (found !== undefined) throw new AboutYouError("IDENTIFIER_FOUND", 400, `Line ${index + 1} holds what looks like ${found}. Take it out first.`);
  }
  // Some keys are written over several lines.
  if (secretRegions(text).length > 0) throw new AboutYouError("IDENTIFIER_FOUND", 400, "This text holds what looks like a key or a password. Take it out first.");
  return text;
}

export const keptAlways = (typed: string): string => keptWords(typed, ABOUT_YOU_LIMITS.textCharacters, "This text has no words. Write what every AI should know.");

/** Keeps new words, switches the text on or off, or takes it away with an empty text. */
export function changeAlways(value: AboutYou, change: { readonly text?: string; readonly on?: boolean }): AboutYou {
  const { always, ...rest } = value;
  if (change.text !== undefined && change.text.trim() === "") return rest;
  const text = change.text === undefined ? always?.text : keptAlways(change.text);
  if (text === undefined) throw new AboutYouError("LINE_NOT_FOUND", 404, "You have no text for every AI yet. Write one first.");
  const on = change.on ?? (change.text !== undefined || always?.on === true);
  return { ...value, always: always?.text === text ? { ...always, on } : { id: newNumber(), text, on, at: new Date().toISOString() } };
}
