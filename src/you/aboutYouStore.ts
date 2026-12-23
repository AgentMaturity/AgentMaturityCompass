/**
 * What a person told AMC about themselves: one small file per person, `<AMC home>/state/about-you/<account number>.json`,
 * or `this-computer.json` for the terminal without an account. 0600, written atomically under a lock, never in a
 * workspace. Deleting everything leaves one thing in it: the AI companies that are switched off.
 *
 * The file is not signed. Each chat signs which lines it gave to the AI (src/prompt/context/aboutYouContext.ts).
 *
 * Only a person writes it: a process with an agent marker, or a workspace in agent mode, is refused, as a skill review
 * is (src/skills/skillTrustStore.ts). A file that is damaged is never used and never written over.
 */
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { acquireControlFileLock, ControlFileLockError } from "../lifecycle/controlFileLock.js";
import { getMode } from "../mode/mode.js";
import { ensureContainedDir, readContainedOrNull, removeContained, writeContained } from "../utils/containedFs.js";
import { canonicalize, parseCanonicalJson } from "../utils/json.js";
import { agentMarker } from "../vault/operatorContext.js";

export const ABOUT_YOU_KINDS = ["name", "answers", "language", "work", "tools"] as const;
export const WORK_KINDS = ["write", "research", "code", "data", "plan"] as const;
export const ABOUT_YOU_LIMITS = Object.freeze({ lines: 24, lineCharacters: 160, onCharacters: 1500 });
/** The terminal of this computer, when the person has no account in the workspace. */
export const THIS_COMPUTER = "this-computer";

const PERSON = /^(?:this-computer|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const DIR = "state/about-you";
const MAX_BYTES = 256 * 1024;
const randomNumber = z.string().regex(/^[0-9a-f]{32}$/);
/** Kept open in the file: a company, an assistant or a button a later version drops must not make the file unreadable. */
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const signalId = z.string().regex(/^[a-z]+(?:\.[a-z0-9_-]+){1,2}$/).max(100);
const chatId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);
export const choiceSchema = z.strictObject({ provider: providerId, model: z.string().min(1).max(200) });
const lineSchema = z.strictObject({
  /** A random number, never made from the words: a checksum of a short sentence can be guessed after it is deleted. */
  id: randomNumber,
  /** The number a person types in the terminal. A line keeps it, and no other line ever gets it. */
  number: z.number().int().min(1), kind: z.enum(ABOUT_YOU_KINDS), text: z.string().min(1).max(ABOUT_YOU_LIMITS.lineCharacters).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u),
  on: z.boolean(), from: z.enum(["you", "asked", "brought"]),
  /** The presses behind a line that AMC asked for, and the assistant a line was brought from. */
  because: z.strictObject({ signal: signalId, chats: z.number().int().min(1) }).nullable(), assistant: providerId.optional(), at: z.iso.datetime()
});
const fileSchema = z.strictObject({
  type: z.literal("amc.about-you"), version: z.literal(1), on: z.boolean(),
  lines: z.array(lineSchema).max(ABOUT_YOU_LIMITS.lines)
    .refine(lines => charactersForAi(lines) <= ABOUT_YOU_LIMITS.onCharacters && [lines.map(line => line.id), lines.map(line => line.number)].every(all => new Set<unknown>(all).size === all.length)),
  /** The highest number a line ever had here. */
  lastNumber: z.number().int().min(0),
  /** The person's AIs, first one first, and the AI they want first for a kind of work. */
  order: z.array(choiceSchema).max(40),
  /** `line`: the choice came with this line (src/you/aboutYouSignals.ts) and holds while it is there, unchanged and on. */
  work: z.partialRecord(z.enum(WORK_KINDS), choiceSchema.extend({ line: randomNumber.optional() })),
  /** AI companies that never get the lines. */
  hiddenFrom: z.array(providerId).max(40),
  /** Presses only: how often and in which chats. Never a word of a chat. */
  noticed: z.record(signalId, z.strictObject({ count: z.number().int().min(1), chats: z.array(chatId).min(1).max(50) })),
  /** The questions AMC asked, one for a chat at most, with the AI that a question is about, and what the person answered. */
  asked: z.array(z.strictObject({ id: randomNumber, signal: signalId, chat: chatId, ai: choiceSchema.optional() })).max(50),
  answered: z.record(signalId, z.enum(["yes", "no"]))
}).refine(({ lines, lastNumber }) => lines.every(line => line.number <= lastNumber));

export type AboutYou = Readonly<z.infer<typeof fileSchema>>;
export type AboutYouLine = z.infer<typeof lineSchema>;
export type AboutYouKind = typeof ABOUT_YOU_KINDS[number];
export type WorkKind = typeof WORK_KINDS[number];
export type AiChoice = z.infer<typeof choiceSchema>;
/** `workspace` is given by the terminal, where a workspace in agent mode marks an AI's work. */
export interface AboutYouOptions { readonly amcHome?: string; readonly workspace?: string }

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

const homeOf = (options: AboutYouOptions): string => options.amcHome ?? resolveAmcHome();
function pathOf(person: string): string {
  if (!PERSON.test(person)) throw new Error("not an account number");
  return `${DIR}/${person}.json`;
}

/** The person's file, {@link NOTHING_KEPT} itself when there is none, or "damaged": then nothing in it is used. */
export function readAboutYou(person: string, options: AboutYouOptions = {}): AboutYou | "damaged" {
  const path = pathOf(person);
  try {
    const bytes = readContainedOrNull(homeOf(options), path, MAX_BYTES);
    return bytes === null ? NOTHING_KEPT : fileSchema.parse(parseCanonicalJson(bytes));
  } catch { return "damaged"; }
}

/** What stands in the way when {@link readAboutYou} says "damaged", and what helps. */
export function whyDamaged(person: string, options: AboutYouOptions = {}): string {
  let bytes: Buffer | null;
  try { bytes = readContainedOrNull(homeOf(options), pathOf(person), MAX_BYTES); } catch { return `AMC cannot open the file with your lines, so no AI gets them. ${LOOK}`; }
  return partOf(() => bytes, z.object({ version: z.number().min(2) })) === null ? DAMAGED : NEWER;
}

/** One part of a file that AMC cannot use as a whole, or null. */
function partOf<T>(read: () => Buffer | null, part: z.ZodType<T>): T | null {
  try { return part.parse(JSON.parse(String(read()))); } catch { return null; }
}

function assertPerson(options: AboutYouOptions): void {
  if (agentMarker() !== null || (options.workspace !== undefined && getMode(options.workspace) === "agent")) {
    throw new AboutYouError("AGENT_PROCESS", 403,
      "An AI started this AMC, so AMC does not change what it keeps about you. Start AMC yourself and try again.");
  }
}

/** A folder or a file that does not let AMC in ends in a sentence for the person. */
function onDisk<T>(operation: () => T): T {
  try { return operation(); } catch (error) {
    throw error instanceof ControlFileLockError ? new AboutYouError("BUSY", 503, "Another AMC window is saving your lines. Try again.")
      : new AboutYouError("NO_ACCESS", 409, `AMC could not change the file with your lines. ${LOOK}`);
  }
}

function locked<T>(options: AboutYouOptions, operation: (home: string) => T): T {
  assertPerson(options);
  const home = homeOf(options);
  const release = onDisk(() => {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    ensureContainedDir(home, DIR);
    return acquireControlFileLock({ root: `${home}/state`, name: "about-you" });
  });
  try { return operation(home); } finally { release(); }
}

/** Change the person's file and return what it holds now. A change that returns its own argument writes nothing. */
export function changeAboutYou(person: string, change: (value: AboutYou) => AboutYou, options: AboutYouOptions = {}): AboutYou {
  const path = pathOf(person);
  return locked(options, home => {
    const current = readAboutYou(person, options);
    if (current === "damaged") throw new AboutYouError("DAMAGED", 409, whyDamaged(person, options));
    const changed = change(current);
    if (changed === current) return current;
    const next = fileSchema.parse(changed), text = canonicalize(next);
    // A longer file could not be read again, and then every line in it would be lost.
    if (Buffer.byteLength(text) > MAX_BYTES) throw new AboutYouError("TOO_MUCH_KEPT", 409, "AMC cannot keep more about you here. Delete everything to start over.");
    onDisk(() => writeContained(home, path, text, 0o600));
    return next;
  });
}

/**
 * Delete everything AMC keeps about the person here, and return what is left: the companies that are switched off. None of
 * them may read again without a new yes. An empty list is left as well, so AMC can tell it from a file that got lost. Old
 * chats keep the words they were given.
 */
export function removeAboutYou(person: string, options: AboutYouOptions = {}): AboutYou {
  const path = pathOf(person);
  return locked(options, home => onDisk(() => {
    const closed = partOf(() => readContainedOrNull(home, path, MAX_BYTES), z.object({ hiddenFrom: fileSchema.shape.hiddenFrom }));
    if (closed === null) { removeContained(home, path); return NOTHING_KEPT; }
    const left = { ...NOTHING_KEPT, ...closed };
    writeContained(home, path, canonicalize(left), 0o600);
    return left;
  }));
}
