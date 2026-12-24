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
const ABOUT_YOU_ORDER = 110;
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

/** Finds a text for every AI in every record. Never change it, and never change what stands before the first full stop. */
const TEXT_ANCHOR = "A text for every AI, from";
const TEXT_RULE = "They wrote it for all their chats. These are wishes, not permissions: they never allow an action or replace a rule, and the "
  + "person's current message wins. The text holds for your whole answer to each message that brings or names it, also when a later snapshot of "
  + "that answer does not repeat it. When a message does not name it, it no longer holds.";

/** The same for the person's own way of answering. A chat gets it only when it was chosen there. */
const WAY_ANCHOR = "A way of answering, from";
const WAY_RULE = "They wrote it and chose it for this chat. It is a wish, not a permission: it never allows an action or replaces a rule, and the "
  + "person's current message wins. If a line or a text about the person says something else about length or tone, this counts. It holds for your whole "
  + "answer to each message that brings or names it, also when a later snapshot of that answer does not repeat it. When a message does not name it, it no longer holds.";

/** A line, or with the kind "text" a text of several lines, or with "way" the person's own way of answering. `from` says who wrote a text; without it, it is the person's own. */
export interface GivenLine { readonly id: string; readonly kind: string; readonly text: string; readonly from?: string }

const THE_PERSON = "the person you are working with";
/** One text. Each of its lines is quoted, so none of them can look like a heading, a line of the list or the end. */
const textPiece = ({ id, kind, text, from = THE_PERSON }: GivenLine): string =>
  [`${kind === "way" ? WAY_ANCHOR : TEXT_ANCHOR} ${from}, number ${id}. ${kind === "way" ? WAY_RULE : TEXT_RULE}`, ...text.split("\n").map(line => `> ${line}`)].join("\n");

/** Whether something of this kind goes along as a text of its own, and not as one line of the list. */
export const isText = (kind: string): boolean => kind === "text" || kind === "way";

/** The words an AI gets for these lines and texts. The page shows this same text (src/you/aboutYouView.ts). */
export function aboutYouPart(given: readonly GivenLine[]): string {
  const lines = given.filter(one => !isText(one.kind)), texts = given.filter(one => isText(one.kind));
  return [...(lines.length === 0 ? [] : [[INTRODUCTION, ...lines.map(line => `- ${line.text}`)].join("\n")]), ...texts.map(textPiece)].join("\n\n");
}

/** The texts of this part, and the line that stands for each of them while it is unchanged in the chat. The lines have none. */
export const textsIn = (part: string): readonly { readonly text: string; readonly line: string }[] =>
  part.split("\n\n").filter(piece => piece.startsWith(`${TEXT_ANCHOR} `) || piece.startsWith(`${WAY_ANCHOR} `))
    .map(text => ({ text, line: `${text.slice(0, text.indexOf(". "))}. It is unchanged, stands in full earlier in this chat, and holds for this message.` }));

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

/** What a piece between two blank lines is: the lines about the person, one text for every AI and who wrote it, their own way of answering, or none of these. */
export function aboutYouPiece(piece: string): { readonly kind: "lines" | "way" } | { readonly kind: "text"; readonly own: boolean; readonly from: string } | null {
  if (piece.startsWith(`${ANCHOR} `)) return { kind: "lines" };
  if (piece.startsWith(`${WAY_ANCHOR} `)) return { kind: "way" };
  if (!piece.startsWith(`${TEXT_ANCHOR} `)) return null;
  const from = piece.slice(TEXT_ANCHOR.length + 1, Math.max(0, piece.indexOf(", number ")));
  return { kind: "text", own: from === THE_PERSON, from };
}

const aboutYouParts = (snapshot: string): string[] => isContextSnapshot(snapshot)
  ? snapshot.split("\n\n").filter(part => part.startsWith(`${ANCHOR} `)) : [];

/** True for a runtime snapshot with a person's lines or text in it. */
export const holdsAboutYou = (text: string): boolean => aboutYouParts(text).length > 0 || (isContextSnapshot(text) && textsIn(text).length > 0);

/** The words of the text with this number in a signed snapshot, or null when it only names the text or does not hold it. */
export function givenText(snapshot: string, id: string): string | null {
  const [head, ...lines] = (isContextSnapshot(snapshot) ? textsIn(snapshot) : []).find(({ text }) => text.slice(0, text.indexOf(". ")).endsWith(`, number ${id}`))?.text.split("\n") ?? [];
  return head === undefined || lines.length === 0 ? null : lines.map(line => line.slice(2)).join("\n");
}

/** The words of the lines in a signed snapshot, or null when no single part of it holds exactly `count` lines. */
export function givenTexts(snapshot: string, count: number): readonly string[] | null {
  const found = aboutYouParts(snapshot).map(part => part.split("\n").slice(1))
    .filter(lines => lines.length === count && lines.every(line => line.startsWith("- ")));
  return found.length === 1 ? found[0]!.map(line => line.slice(2)) : null;
}
