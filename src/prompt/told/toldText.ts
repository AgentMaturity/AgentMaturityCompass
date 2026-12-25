/** What an AI was told for one answer, in words for a person: the same ones on the page, in the terminal and in the file. */
import type { Told, ToldPart } from "./toldInTurn.js";

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const question = (number: number): string => ORDINALS[number - 1] === undefined ? `your question ${number}` : `your ${ORDINALS[number - 1]} question`;
const some = (count: number, one: string, many: string): string[] => count === 0 ? [] : [count === 1 ? `one ${one}` : `${count} ${many}`];
const joined = (words: readonly string[]): string => words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

/** What AMC can say about the whole of it. The first sentence says what a check against the record gave. */
export function toldSentences({ check, parts, requests, before, results }: Told): readonly string[] {
  const deleted = parts.filter(({ missing }) => missing === "deleted"), first = requests === 1 ? "this request" : "the first one";
  const chat = joined([...some(before.questions, "earlier question with its answer", "earlier questions with their answers"), ...some(before.files, "picture or file", "pictures and files"), ...some(before.toolResults, "result of a tool", "results of tools")]);
  return [
    ...(requests === 1 ? [] : [`AMC asked the AI ${requests} times for this answer.`]),
    check === "same" ? `AMC built ${first} again from the record, and it is the same.`
      : check === "different" ? `AMC built ${first} again from the record, and it is not the same. So this list can be wrong.`
        : deleted.length > 0 ? "The words of this message were deleted. AMC still knows which parts there were."
          : check === "deleted" ? `Older words of this chat were deleted, so AMC cannot build ${first} again.` : `AMC could not build ${first} again from the record. So nothing checked this list.`,
    ...(chat === "" ? [] : [`The AI also got the chat so far: ${chat}.`]),
    ...(before.olderParts ? ["Parts of older messages went along with them."] : []),
    ...(results === 0 ? [] : [`While it worked, the AI also got ${joined(some(results, "result of a tool", "results of tools"))}. ${results === 1 ? "It stands" : "They stand"} in the record of the chat.`]),
    ...(parts.some(({ kind }) => ["file", "about-you", "skill"].includes(kind)) ? ["Around the words of a person or of a file, AMC wrote where they come from."] : []),
    ...(requests === 1 || !parts.some(({ kind }) => kind === "time") ? [] : ["Each later request had the time of its own moment."])
  ];
}

/** What a person should know about one part. */
export function partNotes({ message }: Told, { kind, since, step, hidden, missing }: ToldPart): readonly string[] {
  return [...(since < message ? [`The AI has had these words since ${question(since)}. This message only said that they still hold.`] : []),
    ...(step > 1 ? [`It came while the AI worked, with request ${step}.`] : []),
    ...(kind === "tools" ? ["The AI also got the exact form of each tool."] : []),
    ...(hidden ? ["Something in it looks like a key, so AMC shows a mark in its place."] : []),
    ...(missing === "deleted" ? ["The words were deleted."] : missing === "owner-only" ? ["An owner of this AMC can read these words."] : [])];
}

/** Whether what the person keeps about themselves stands in it. The page asks before it saves such a file. */
export const holdsAboutYou = ({ parts }: Told): boolean => parts.some(({ kind }) => kind === "about-you");

const ABOUT_YOU_IN_IT = "What AMC keeps about you stands in this text. Look at it before you pass it on.";
/** The words of a file or of a web page can hold the marks of Markdown. A fence that is longer than theirs keeps them inside. */
function fenced(text: string): string {
  const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([marks]) => marks.length + 1)));
  return `${fence}text\n${text}\n${fence}`;
}

export function toldMarkdown(told: Told): string {
  const { message, sessionId, ai, at, parts } = told;
  return `${[
    "# What this AI was told", `Question ${message} of the chat \`${sessionId}\`. ${ai.model} (${ai.provider}), ${new Date(at).toISOString()}.`,
    toldSentences(told).join("\n"), ...(holdsAboutYou(told) ? [ABOUT_YOU_IN_IT] : []),
    ...parts.flatMap(part => [`## ${part.title}`, `Written by: ${part.from}. It stands in signed row ${part.row.number} of the chat, \`${part.row.id}\`. The sha256 of everything in that row is \`${part.row.sha256}\`.`, ...partNotes(told, part), ...(part.text === null ? [] : [fenced(part.text)])]),
    "## How to check this", "This file is not signed. It says what went to the AI. It does not say that the AI followed it, or that the answer is right.",
    `The signed rows stand in the record of the chat. End the chat, then export and check it:\n\n    amc session export ${sessionId} --out chat.json\n    amc session verify-export chat.json --expect-monitor <fingerprint>`
  ].join("\n\n")}\n`;
}

/** Without `words` it is the list of the parts. */
export function toldLines(told: Told, words: boolean): readonly string[] {
  return [`Question ${told.message}, ${told.ai.model}`, ...toldSentences(told), "", ...told.parts.flatMap((part, index) => [
    `${index + 1}. ${part.title}${part.length === null ? "" : `, ${part.length.toLocaleString("en-US")} characters`}`, `   ${part.from}`, ...partNotes(told, part).map(note => `   ${note}`),
    ...(words && part.text !== null ? [...part.text.split("\n").map(line => `   | ${line}`), ""] : [])])];
}
export const toldFileName = ({ message, at }: Told): string => `told-question-${message}-${new Date(at).toISOString().slice(0, 10)}.md`;
