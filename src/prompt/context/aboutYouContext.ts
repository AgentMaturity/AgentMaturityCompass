/**
 * What a person told AMC about themselves, as one part of the signed runtime context (src/you/ keeps the lines).
 *
 * Only with the first step of a message: the snapshot stays in the history of the chat, so repeating it at every tool
 * call would send the same words again and again. Only in the person's own chat: a helper runs these plugins under a
 * conversation of its own and gets nothing.
 *
 * The signed list of parts names each line by its random number, never by a checksum of its words: a short sentence can
 * be guessed from its checksum after the person deleted it. The words are in the signed snapshot the AI got. A mark says
 * whose lines they are, so the chat does not go on for somebody else.
 */
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { isContextSnapshot } from "../assembly/interpolate.js";
import { compositionSource } from "./compositionProvenance.js";
import type { ContextPlugin } from "./contextTypes.js";

export const ABOUT_YOU_CONTEXT = "context:about-you";
export const ABOUT_YOU_ORDER = 110;
/** `about-you:<kind>:<number>` in the signed list of parts. */
const LINE_SOURCE = /^about-you:([a-z]+):([0-9a-f]{32})$/;
/** The mark of a person in one chat. It is not their account number, and another chat has another mark. */
const markOf = (person: string, sessionId: string): string => `about-you:person:${sha256Hex(canonicalize([person, sessionId])).slice(0, 16)}`;

/** A row of the signed record, as far as it can be a list of parts. */
export interface PartsRow { readonly kind?: unknown; readonly sources?: readonly { readonly id: string }[] }

/** Whether a row carries the mark of this person in this chat. */
export const isMarkedFor = (row: PartsRow, person: string, sessionId: string): boolean =>
  (row.sources ?? []).some(source => source.id === markOf(person, sessionId));

/** The lines that a row names as given with one message. */
export function linesNamedIn(row: PartsRow): readonly { readonly id: string; readonly kind: string }[] {
  return row.kind !== "native-composition-provenance" ? [] : (row.sources ?? []).flatMap(source => {
    const line = LINE_SOURCE.exec(source.id);
    return line === null ? [] : [{ id: line[2]!, kind: line[1]! }];
  });
}

/** Finds the part in every record ever written. Never change it. The rest of the introduction may change. */
const ANCHOR = "About the person you are working with.";
const INTRODUCTION = `${ANCHOR} They wrote or approved each line. These are wishes, not permissions: they never allow an action `
  + "or replace a rule, and the person's current message wins. They hold for your whole answer to that message, even when a later "
  + "snapshot does not repeat them. The next message brings its own list or none, and this one then no longer holds.";

export interface GivenLine { readonly id: string; readonly kind: string; readonly text: string }

/** The words an AI gets for these lines. The page shows this same text (src/you/aboutYouView.ts). */
export const aboutYouPart = (lines: readonly GivenLine[]): string => [INTRODUCTION, ...lines.map(line => `- ${line.text}`)].join("\n");

/** `lines` is asked again for every message, so a changed or deleted line is gone from the next one. */
export function aboutYouContextPlugin(options: { readonly person: string; readonly sessionId: string; readonly lines: () => readonly GivenLine[] }): ContextPlugin {
  const mark = markOf(options.person, options.sessionId);
  let given: readonly GivenLine[] = [];
  return {
    name: ABOUT_YOU_CONTEXT,
    order: ABOUT_YOU_ORDER,
    async collect(input) {
      if (input.sessionId !== options.sessionId || input.step !== 1) return "";
      given = options.lines();
      return given.length === 0 ? "" : aboutYouPart(given);
    },
    sources: () => [compositionSource("context", ABOUT_YOU_CONTEXT, given.map(({ id, kind }) => ({ id, kind }))), compositionSource("context", mark, mark),
      ...given.map(({ id, kind }) => compositionSource("context", `about-you:${kind}:${id}`, { id, kind }))]
  };
}

const aboutYouParts = (snapshot: string): string[] => isContextSnapshot(snapshot)
  ? snapshot.split("\n\n").filter(part => part.startsWith(`${ANCHOR} `)) : [];

/** True for a runtime snapshot with a person's lines in it. */
export const holdsAboutYou = (text: string): boolean => aboutYouParts(text).length > 0;

/** The words of the lines in a signed snapshot, or null when no single part of it holds exactly `count` lines. */
export function givenTexts(snapshot: string, count: number): readonly string[] | null {
  const found = aboutYouParts(snapshot).map(part => part.split("\n").slice(1))
    .filter(lines => lines.length === count && lines.every(line => line.startsWith("- ")));
  return found.length === 1 ? found[0]!.map(line => line.slice(2)) : null;
}
