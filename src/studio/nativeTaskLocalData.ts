/**
 * How a person sorts their own list of chats: `<AMC home>/state/chats/<account number>.json` (src/you/personalFile.ts).
 * It says nothing about the work, so it is not signed, and the signed entry of a chat does not know about it. One file
 * holds the chats of all folders on this computer: a chat's number is nowhere the same twice.
 */
import { z } from "zod";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { PersonalFile, type PersonalFileOptions, type PersonalFileRefusal } from "../you/personalFile.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

/** The number of a chat, of a chat with a program (`program:…`, as the page names it), or of a chat of the terminal. */
export const chatNumber = z.string().regex(/^(?:program:)?[a-zA-Z0-9_-]{8,128}$/);
const markShape = z.strictObject({
  /** The number of messages when the person put the chat away. A new message brings it back by itself. */
  away: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  /** The person keeps the chat at the top of the list. */
  pinned: z.literal(true).optional(),
  /** The number of messages whose answer the person had on the screen. It stands here from a question on until its answer was seen. */
  seen: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  /** The number of messages when the person brought an old chat back (list.put-away-after). It stays in the list until the next one. */
  back: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  /** The name of a chat of the terminal, with secrets hidden. A chat of the browser keeps its name in its own record. */
  name: z.string().min(1).max(6_000).optional(),
  /** The project that the person counts the chat to, with secrets hidden. */
  project: z.string().min(1).max(6_000).optional()
});
export type ChatMark = Readonly<z.infer<typeof markShape>>;
/** What the page may change. Null takes a mark off again. */
export const markChange = z.strictObject({ away: markShape.shape.away.unwrap().nullable().optional(), pinned: markShape.shape.pinned.unwrap().nullable().optional(),
  seen: markShape.shape.seen.unwrap().nullable().optional(), back: markShape.shape.back.unwrap().nullable().optional(), project: z.string().max(6_000).nullable().optional() });
export type ChatMarkChange = Readonly<z.infer<typeof markChange>> & { readonly name?: string | null };

export const MOST_MARKS = 2000;
const fileSchema = z.strictObject({ type: z.literal("amc.chats"), version: z.literal(1), chats: z.record(chatNumber, markShape) });
type StoredChats = Readonly<z.infer<typeof fileSchema>>;

const NOT_KEPT = "AMC could not keep this. The chat stands in the list as before.";
const FULL = `AMC keeps ${MOST_MARKS.toLocaleString("en-US")} marks at most. Close chats for good that you do not need. Then try again.`;
const REFUSED: Readonly<Record<PersonalFileRefusal, readonly [number, string]>> = {
  AGENT_PROCESS: [403, "Only a person can sort this list. Start AMC yourself and try again."],
  BUSY: [503, "Another AMC window is sorting your chats. Try again."],
  NO_ACCESS: [409, NOT_KEPT], DAMAGED: [409, NOT_KEPT], TOO_MUCH_KEPT: [409, FULL]
};
const refusal = (why: PersonalFileRefusal): NativeTaskServiceError => new NativeTaskServiceError(`MARKS_${why}`, ...REFUSED[why]);
const file = new PersonalFile<StoredChats>({ folder: "chats", maxBytes: 1024 * 1024, schema: fileSchema,
  nothing: Object.freeze({ type: "amc.chats", version: 1, chats: {} }), refused: refusal });

/** The person's marks by the number of the chat. `problem` says why AMC cannot use them. */
export function chatMarks(person: string, options: PersonalFileOptions = {}): { readonly marks: Readonly<Record<string, ChatMark>>; readonly problem: string | null } {
  const kept = file.read(person, options);
  if (kept !== "damaged") return { marks: kept.chats, problem: null };
  return { marks: {}, problem: file.trouble(person, options) === "newer"
    ? "A newer AMC sorted your chats. Use the newer AMC to see them in their places."
    : "AMC cannot read how you sorted your chats, so all of them stand in the list." };
}

const LONGEST_PROJECT = 80;
/** A project name on one line, as AMC keeps it. An empty one takes the project off. */
export function projectName(typed: string): string | null {
  const name = typed.replace(/[\s\p{Cc}]+/gu, " ").trim();
  if ([...name].length > LONGEST_PROJECT) throw new NativeTaskServiceError("MARKS_PROJECT", 400, `A project name can have up to ${LONGEST_PROJECT} letters.`);
  return name === "" ? null : redactSdkText(name);
}

/** Changes the marks of some chats and returns all marks. A chat without a mark has no entry. */
export function markChats(person: string, asked: Readonly<Record<string, ChatMarkChange>>, options: PersonalFileOptions = {}): Readonly<Record<string, ChatMark>> {
  const changes = Object.fromEntries(Object.entries(asked).map(([id, change]) => [id, change.project ? { ...change, project: projectName(change.project) } : change.project === "" ? { ...change, project: null } : change]));
  return file.change(person, kept => {
    const chats: Record<string, ChatMark> = { ...kept.chats };
    for (const [id, change] of Object.entries(changes)) {
      const mark = Object.fromEntries(Object.entries({ ...chats[id], ...change }).filter(([, value]) => value !== null && value !== undefined));
      if (Object.keys(mark).length > 0) chats[id] = mark; else delete chats[id];
    }
    if (Object.keys(chats).length > MOST_MARKS && Object.keys(chats).length > Object.keys(kept.chats).length) throw refusal("TOO_MUCH_KEPT");
    return { ...kept, chats };
  }, options).chats;
}
