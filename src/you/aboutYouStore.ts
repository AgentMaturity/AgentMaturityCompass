/**
 * What a person told AMC about themselves: one small file per person, `<AMC home>/state/about-you/<account number>.json`,
 * or `this-computer.json` for the person at this computer who has no account of their own. 0600, written atomically under a lock, never in a
 * workspace. Deleting everything leaves one thing in it: the AI companies that are switched off.
 *
 * The file is not signed. Each chat signs which lines it gave to the AI (src/prompt/context/aboutYouContext.ts).
 *
 * Only a person writes it: a process with an agent marker, or a workspace in agent mode, is refused, as a skill review
 * is (src/skills/skillTrustStore.ts). A file that is damaged is never used and never written over.
 */
import { z } from "zod";
import { removeContained } from "../utils/containedFs.js";
import { PersonalFile, THIS_COMPUTER, type PersonalFileOptions, type PersonalFileRefusal } from "./personalFile.js";

export const ABOUT_YOU_KINDS = ["name", "answers", "language", "work", "tools"] as const;
export const WORK_KINDS = ["write", "research", "code", "data", "plan"] as const;
export const ABOUT_YOU_LIMITS = Object.freeze({ lines: 24, lineCharacters: 160, onCharacters: 1500, textCharacters: 4000, wayNameCharacters: 40, wayCharacters: 1000 });
const DIR = "state/about-you";
const randomNumber = z.string().regex(/^[0-9a-f]{32}$/);
/** Kept open in the file: a company, an assistant or a button a later version drops must not make the file unreadable. */
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const signalId = z.string().regex(/^[a-z]+(?:\.[a-z0-9_-]+){1,2}$/).max(100);
const chatId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const choiceSchema = z.strictObject({ provider: providerId, model: z.string().min(1).max(200) });
/** `called`: the person's own name for this AI. It is for the pages only: no AI and no record of a chat ever gets it. */
export const menuSchema = choiceSchema.extend({ called: z.string().trim().min(1).max(40).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u).optional() });
const lineSchema = z.strictObject({
  /** A random number, never made from the words: a checksum of a short sentence can be guessed after it is deleted. */
  id: randomNumber,
  /** The number a person types in the terminal. A line keeps it, and no other line ever gets it. */
  number: z.number().int().min(1), kind: z.enum(ABOUT_YOU_KINDS), text: z.string().min(1).max(ABOUT_YOU_LIMITS.lineCharacters).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
  on: z.boolean(), from: z.enum(["you", "asked", "brought"]),
  /** The presses behind a line that AMC asked for, and the assistant a line was brought from. */
  because: z.strictObject({ signal: signalId, chats: z.number().int().min(1) }).nullable(), assistant: providerId.optional(), at: z.iso.datetime(),
  /** The last day on which the person said that the line is still true. */
  checked: z.iso.datetime().optional()
});
const alwaysSchema = z.strictObject({
  /** A random number, a new one for new words. */
  id: randomNumber, on: z.boolean(), at: z.iso.datetime(),
  text: z.string().min(1).max(ABOUT_YOU_LIMITS.textCharacters).regex(/^(?:[^\p{Cc}\p{Zl}\p{Zp}]|\n)+$/u)
});
const waySchema = z.strictObject({
  /** A random number, a new one for new words. The name goes to no AI and into no record. */
  id: randomNumber, name: z.string().min(1).max(ABOUT_YOU_LIMITS.wayNameCharacters).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u), at: z.iso.datetime(),
  text: z.string().min(1).max(ABOUT_YOU_LIMITS.wayCharacters).regex(/^(?:[^\p{Cc}\p{Zl}\p{Zp}]|\n)+$/u)
});
const fileSchema = z.strictObject({
  type: z.literal("amc.about-you"), version: z.literal(1), on: z.boolean(),
  lines: z.array(lineSchema).max(ABOUT_YOU_LIMITS.lines)
    .refine(lines => charactersForAi(lines) <= ABOUT_YOU_LIMITS.onCharacters && [lines.map(line => line.id), lines.map(line => line.number)].every(all => new Set<unknown>(all).size === all.length)),
  /** The person's own text for every AI (./alwaysText.ts). A file from an older AMC has none. */
  always: alwaysSchema.optional(),
  /** The person's own way of answering (./ownWay.ts). It goes along only in a chat that chose it. */
  way: waySchema.optional(),
  /** The highest number a line ever had here. */
  lastNumber: z.number().int().min(0),
  /** The person's AIs, first one first, and the AI they want first for a kind of work. */
  order: z.array(menuSchema).max(40),
  /** `line`: the choice came with this line (src/you/aboutYouSignals.ts) and holds while it is there, unchanged and on. */
  work: z.partialRecord(z.enum(WORK_KINDS), choiceSchema.extend({ line: randomNumber.optional() })),
  /** AI companies that never get the lines. */
  hiddenFrom: z.array(providerId).max(40),
  /** Presses only: how often and in which chats. Never a word of a chat. */
  noticed: z.record(signalId, z.strictObject({ count: z.number().int().min(1), chats: z.array(chatId).min(1).max(50) })),
  /** The questions AMC asked, one for a chat at most, with the AI that a question is about, and what the person answered. */
  asked: z.array(z.strictObject({ id: randomNumber, signal: signalId, chat: chatId, ai: choiceSchema.optional() })).max(50),
  answered: z.record(signalId, z.enum(["yes", "no"])),
  /** Only there when the person switched the counting off. What was counted before stays. */
  notice: z.literal(false).optional()
}).refine(({ lines, lastNumber }) => lines.every(line => line.number <= lastNumber));

export type AboutYou = Readonly<z.infer<typeof fileSchema>>;
export type AboutYouLine = z.infer<typeof lineSchema>;
export type AboutYouKind = typeof ABOUT_YOU_KINDS[number];
export type WorkKind = typeof WORK_KINDS[number];
export type AiChoice = z.infer<typeof choiceSchema>;
export type MenuAi = z.infer<typeof menuSchema>;
export type AboutYouOptions = PersonalFileOptions;

/** A refusal with a sentence for the person. The words of a line are never part of it. */
export class AboutYouError extends Error {
  constructor(readonly code: string, readonly statusCode: 400 | 403 | 404 | 409 | 503, message: string) {
    super(message);
    this.name = "AboutYouError";
  }
}

export const DAMAGED = "AMC cannot read the file with your lines, so no AI gets them. Delete everything to start over. Then check which AI companies are switched off.";
const NEWER = "A newer AMC wrote the file with your lines, so no AI gets them here. Use the newer AMC.";
const LOOK = `Look at the folder ${DIR} in the AMC home folder. The computer account that runs AMC must be able to read and write there. Neither the folder nor your file can be a link.`;
export const NOTHING_KEPT: AboutYou = Object.freeze({ type: "amc.about-you", version: 1, on: true, lines: [], lastNumber: 0, order: [], work: {}, hiddenFrom: [],
  noticed: {}, asked: [], answered: {} });

/** Whether a line goes along with a message. A line about tools, for example which AI to ask first, is for AMC itself. */
export const goesToAi = (line: Pick<AboutYouLine, "on" | "kind">): boolean => line.on && line.kind !== "tools";

/** What counts for the limit: the characters of the lines that go along. */
export function charactersForAi(lines: readonly Pick<AboutYouLine, "on" | "kind" | "text">[]): number {
  return lines.reduce((sum, line) => sum + (goesToAi(line) ? line.text.length : 0), 0);
}

const REFUSED: Readonly<Record<Exclude<PersonalFileRefusal, "DAMAGED">, readonly [403 | 409 | 503, string]>> = {
  AGENT_PROCESS: [403, "An AI started this AMC, so AMC does not change what it keeps about you. Start AMC yourself and try again."],
  BUSY: [503, "Another AMC window is saving your lines. Try again."],
  NO_ACCESS: [409, `AMC could not change the file with your lines. ${LOOK}`],
  TOO_MUCH_KEPT: [409, "AMC cannot keep more about you here. Delete everything to start over."]
};
const file = new PersonalFile<AboutYou>({ folder: "about-you", maxBytes: 256 * 1024, schema: fileSchema, nothing: NOTHING_KEPT,
  refused: (why, person, options) => why === "DAMAGED" ? new AboutYouError(why, 409, whyDamaged(person!, options)) : new AboutYouError(why, ...REFUSED[why]) });

/** The person's file, {@link NOTHING_KEPT} itself when there is none, or "damaged": then nothing in it is used. */
export const readAboutYou = (person: string, options: AboutYouOptions = {}): AboutYou | "damaged" => file.read(person, options);

/** Whether these lines count in every folder of this computer, and not for one account only. */
export const aboutYouEverywhere = (person: string, options: AboutYouOptions = {}): boolean => file.everywhere(person, options);

/** What stands in the way when {@link readAboutYou} says "damaged", and what helps. */
export function whyDamaged(person: string, options: AboutYouOptions = {}): string {
  return { closed: `AMC cannot open the file with your lines, so no AI gets them. ${LOOK}`, damaged: DAMAGED, newer: NEWER }[file.trouble(person, options)];
}

/** Change the person's file and return what it holds now. A change that returns its own argument writes nothing. */
export const changeAboutYou = (person: string, change: (value: AboutYou) => AboutYou, options: AboutYouOptions = {}): AboutYou => file.change(person, change, options);

/** The person at this computer gave their account a name, so it begins with what they wrote before. It never writes over a file of the account. */
export function keepForAccount(account: string, options: AboutYouOptions = {}): void {
  const had = readAboutYou(THIS_COMPUTER, options);
  if (had === "damaged") throw new AboutYouError("DAMAGED", 409, whyDamaged(THIS_COMPUTER, options));
  if (had !== NOTHING_KEPT) changeAboutYou(account, own => own === NOTHING_KEPT ? had : own, options);
}

/**
 * Delete everything AMC keeps about the person here, and return what is left: the companies that are switched off. None of
 * them may read again without a new yes. An empty list is left as well, so AMC can tell it from a file that got lost. Old
 * chats keep the words they were given.
 */
export function removeAboutYou(person: string, options: AboutYouOptions = {}): AboutYou {
  const path = file.path(person, options);
  return file.locked(options, home => {
    const closed = file.part(person, z.object({ hiddenFrom: fileSchema.shape.hiddenFrom }), options);
    if (closed === null) { file.onDisk(() => removeContained(home, path)); return NOTHING_KEPT; }
    const left = { ...NOTHING_KEPT, ...closed };
    file.write(home, person, left);
    return left;
  });
}
