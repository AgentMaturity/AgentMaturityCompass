/** The rules for one line about a person. Every function returns a new value; the store writes it. */
import { randomBytes } from "node:crypto";
import { identifiersIn, plainLine } from "./aboutYouText.js";
import { ABOUT_YOU_LIMITS, AboutYouError, charactersForAi, goesToAi, type AboutYou, type AboutYouKind, type AboutYouLine } from "./aboutYouStore.js";

export interface NewLine { readonly kind: AboutYouKind; readonly text: string }

/** The lines that go along with a message, as far as the person decides it. The prompt, its signed record and the page read them here. */
export const linesForAi = (value: AboutYou): readonly AboutYouLine[] => value.on ? value.lines.filter(goesToAi) : [];

/** A random number: 32 hexadecimal digits that say nothing about the words. */
export const newNumber = (): string => randomBytes(16).toString("hex");

/** The words as AMC keeps them, or a refusal that says what to do. `which` names the line when there are several. */
export function keptText(typed: string, which = "This line"): string {
  const text = plainLine(typed);
  if (text === "") throw new AboutYouError("LINE_EMPTY", 400, `${which} has no words. Write one short sentence.`);
  if (text.length > ABOUT_YOU_LIMITS.lineCharacters) {
    throw new AboutYouError("LINE_TOO_LONG", 400,
      `${which} has ${text.length} characters. A line has at most ${ABOUT_YOU_LIMITS.lineCharacters}. Make it shorter.`);
  }
  const found = identifiersIn(text);
  if (found.length > 0) {
    throw new AboutYouError("IDENTIFIER_FOUND", 400, `${which} holds ${found.join(" and ")}. AMC does not keep that here. Say it in other words.`);
  }
  return text;
}

function withLines(value: AboutYou, lines: readonly AboutYouLine[]): AboutYou {
  if (lines.length > ABOUT_YOU_LIMITS.lines) {
    throw new AboutYouError("TOO_MANY_LINES", 409, `AMC keeps at most ${ABOUT_YOU_LIMITS.lines} lines about you. Delete one first.`);
  }
  if (charactersForAi(lines) > ABOUT_YOU_LIMITS.onCharacters) {
    throw new AboutYouError("TOO_MUCH_ON", 409,
      `The lines that go along with a message have at most ${ABOUT_YOU_LIMITS.onCharacters.toLocaleString("en-US")} characters together. Switch one off or make one shorter.`);
  }
  return { ...value, lines: [...lines] };
}

/** Adds the lines together or not at all. Words that are there already are switched on and not kept twice. When all of them count already, the value itself comes back. */
export function addLines(value: AboutYou, added: readonly NewLine[], from: AboutYouLine["from"], more: Partial<Pick<AboutYouLine, "because" | "assistant">> = {}): AboutYou {
  const at = new Date().toISOString();
  const { lines, lastNumber } = added.reduce<Pick<AboutYou, "lines" | "lastNumber">>((now, { kind, text: typed }, index) => {
    const text = keptText(typed, added.length === 1 ? undefined : `Line ${index + 1}`), number = now.lastNumber + 1, there = now.lines.find(line => line.text === text);
    if (there?.on) return now;
    return there !== undefined ? { ...now, lines: now.lines.map(line => line === there ? { ...line, on: true } : line) }
      : { lines: [...now.lines, { id: newNumber(), number, kind, text, on: true, from, because: null, at, ...more }], lastNumber: number };
  }, value);
  return lines === value.lines ? value : { ...withLines(value, lines), lastNumber };
}

/** A choice of an AI that came with a line goes when the line goes or says something else. */
const withoutChoiceOf = (value: AboutYou, id: string): AboutYou =>
  ({ ...value, work: Object.fromEntries(Object.entries(value.work).filter(([, choice]) => choice.line !== id)) });

const missing = (): AboutYouError => new AboutYouError("LINE_NOT_FOUND", 404, "This line is not there any more. Open the page again.");

export function changeLine(value: AboutYou, id: string, change: { readonly text?: string; readonly on?: boolean; readonly stillTrue?: true }): AboutYou {
  const before = value.lines.find(line => line.id === id);
  if (before === undefined) throw missing();
  const { assistant: _, checked: __, ...kept } = before, { on = before.on } = change, text = change.text === undefined ? before.text : keptText(change.text);
  if (text === before.text) return withLines(value, value.lines.map(line => line === before ? { ...line, on, ...(change.stillTrue ? { checked: new Date().toISOString() } : {}) } : line));
  if (value.lines.some(line => line.text === text)) {
    throw new AboutYouError("LINE_DOUBLE", 409, "You already have a line with these words. Delete this one, or write something else.");
  }
  // In other words it is the person's own line, from today.
  const after: AboutYouLine = { ...kept, text, on, from: "you", because: null, at: new Date().toISOString() };
  return withLines(withoutChoiceOf(value, id), value.lines.map(line => line === before ? after : line));
}

export function forgetLine(value: AboutYou, id: string): AboutYou {
  if (!value.lines.some(line => line.id === id)) throw missing();
  return withLines(withoutChoiceOf(value, id), value.lines.filter(line => line.id !== id));
}
