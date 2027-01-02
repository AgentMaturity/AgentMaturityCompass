/**
 * Old chats of other programs that a person brought over (docs/CHATS.md): the list in `<AMC home>/state/old-chats/<account
 * number>.json` (src/you/personalFile.ts) and the words of each chat in a file of its own below it. AMC did not see these
 * chats happen, so they are no record of work: nothing here is signed, and no AI gets a word of them by itself.
 */
import { createHash } from "node:crypto";
import { z } from "zod";
import { PROGRAMS } from "../console/assets/oldChats/read.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { containedExists, ensureContainedDir, readContainedOrNull, removeContained, writeContained } from "../utils/containedFs.js";
import { canonicalize } from "../utils/json.js";
import { resolveAmcHome } from "../credentials/credentialsPaths.js";
import { PersonalFile, type PersonalFileOptions, type PersonalFileRefusal } from "../you/personalFile.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

export const oldChatId = z.string().regex(/^[a-f0-9]{32}$/);
const turn = z.strictObject({ who: z.enum(["you", "ai"]), text: z.string().min(1) });
const about = {
  program: z.enum(Object.keys(PROGRAMS) as [keyof typeof PROGRAMS, ...(keyof typeof PROGRAMS)[]]),
  title: z.string().min(1).max(400), at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), folder: z.string().max(400), cut: z.boolean()
};
/** A chat as src/console/assets/oldChats/read.js reads it out of a file. */
export const oldChatShape = z.strictObject({ ...about, source: z.string().min(1).max(200), turns: z.array(turn).min(1).max(20_000) });
const rowShape = z.strictObject({ ...about, id: oldChatId, turns: z.number().int().positive(), bytes: z.number().int().positive(), brought: z.number().int().nonnegative() });
export type OldChatRow = Readonly<z.infer<typeof rowShape>>;

export const MOST_OLD_CHATS = 1_000;
const MOST_CHAT_BYTES = 1024 * 1024, MOST_ALL_BYTES = 256 * 1024 * 1024;
const listShape = z.strictObject({ type: z.literal("amc.old-chats"), version: z.literal(1), chats: z.array(rowShape).max(MOST_OLD_CHATS) });
const wordsShape = z.strictObject({ type: z.literal("amc.old-chat"), version: z.literal(1), turns: z.array(turn) });

const FULL = `AMC keeps at most ${MOST_OLD_CHATS.toLocaleString("en-US")} old chats and 256 MB of them. Delete some that you do not need. Then try again.`;
const DAMAGED = "AMC cannot read the list of your old chats, so nothing changed.";
const REFUSED: Readonly<Record<PersonalFileRefusal, readonly [number, string]>> = {
  AGENT_PROCESS: [403, "Only a person can bring old chats over or delete them. Start AMC yourself and try again."],
  BUSY: [503, "Another AMC window is changing your old chats. Try again."],
  NO_ACCESS: [409, "AMC could not write into its own folder, so nothing changed."], DAMAGED: [409, DAMAGED], TOO_MUCH_KEPT: [409, FULL]
};
const refusal = (why: PersonalFileRefusal): NativeTaskServiceError => new NativeTaskServiceError(`OLD_CHATS_${why}`, ...REFUSED[why]);
const file = new PersonalFile<Readonly<z.infer<typeof listShape>>>({ folder: "old-chats", maxBytes: 4 * 1024 * 1024, schema: listShape,
  nothing: Object.freeze({ type: "amc.old-chats", version: 1, chats: [] }), refused: refusal });
const folderOf = (person: string): string => file.path(person).slice(0, -".json".length);
const pathOf = (person: string, id: string): string => `${folderOf(person)}/${oldChatId.parse(id)}.json`;

/** Newest first. `problem` says why AMC cannot show them. */
export function oldChats(person: string, options: PersonalFileOptions = {}): { readonly chats: readonly OldChatRow[]; readonly problem: string | null } {
  const kept = file.read(person, options);
  if (kept !== "damaged") return { chats: [...kept.chats].sort((a, b) => b.at - a.at), problem: null };
  return { chats: [], problem: file.trouble(person, options) === "newer" ? "A newer AMC keeps your old chats. Use the newer AMC to read them." : "AMC cannot read the list of your old chats." };
}

/** One chat with its words. */
export function oldChat(person: string, id: string, options: PersonalFileOptions = {}): { readonly chat: OldChatRow; readonly turns: z.infer<typeof wordsShape>["turns"] } {
  const chat = oldChats(person, options).chats.find(one => one.id === id);
  if (chat === undefined) throw new NativeTaskServiceError("OLD_CHAT_NOT_FOUND", 404, "This old chat is not here any more.");
  const turns = words(person, id, options);
  if (turns === null) throw new NativeTaskServiceError("OLD_CHAT_UNREADABLE", 409, "AMC cannot read the words of this chat. Bring it over again.");
  return { chat, turns };
}
function words(person: string, id: string, options: PersonalFileOptions): z.infer<typeof wordsShape>["turns"] | null {
  try { return wordsShape.parse(JSON.parse(String(readContainedOrNull(options.amcHome ?? resolveAmcHome(), pathOf(person, id), MOST_CHAT_BYTES)))).turns; } catch { return null; }
}

/** Keeps these chats, with keys and passwords hidden that AMC recognizes. A chat that is here already is replaced, so nothing stands here twice. */
export function bringOldChats(person: string, brought: readonly z.infer<typeof oldChatShape>[], options: PersonalFileOptions = {}): readonly OldChatRow[] {
  const now = Date.now(), fresh = brought.map(({ source, turns, title, folder, ...rest }) => {
    const kept = canonicalize({ type: "amc.old-chat", version: 1, turns: turns.map(one => ({ ...one, text: redactSdkText(one.text) })) });
    if (Buffer.byteLength(kept) > MOST_CHAT_BYTES) throw new NativeTaskServiceError("OLD_CHAT_TOO_LONG", 413, "One of these chats is too long for AMC.");
    const row: OldChatRow = { ...rest, title: redactSdkText(title).slice(0, 400), folder: redactSdkText(folder).slice(0, 400), id: createHash("sha256").update(`${rest.program}\0${source}`).digest("hex").slice(0, 32),
      turns: turns.length, bytes: Buffer.byteLength(kept), brought: now };
    return { row, kept };
  });
  const byId = new Map(fresh.map(one => [one.row.id, one]));
  file.locked(options, home => {
    const current = file.read(person, options);
    if (current === "damaged") throw refusal("DAMAGED");
    const chats = [...current.chats.filter(({ id }) => !byId.has(id)), ...[...byId.values()].map(({ row }) => row)];
    if (chats.length > MOST_OLD_CHATS || chats.reduce((sum, { bytes }) => sum + bytes, 0) > MOST_ALL_BYTES) throw refusal("TOO_MUCH_KEPT");
    file.onDisk(() => {
      ensureContainedDir(home, folderOf(person));
      for (const { row, kept } of byId.values()) writeContained(home, pathOf(person, row.id), kept, 0o600);
    });
    file.write(home, person, { ...current, chats });
  });
  return [...byId.values()].map(({ row }) => row);
}

/** Deletes these chats with their words. The list goes last: a chat whose words are left stays in it. */
export function deleteOldChats(person: string, ids: readonly string[], options: PersonalFileOptions = {}): number {
  return file.locked(options, home => {
    const current = file.read(person, options);
    if (current === "damaged") throw refusal("DAMAGED");
    const gone = current.chats.filter(({ id }) => ids.includes(id));
    if (gone.length === 0) return 0;
    file.onDisk(() => { for (const { id } of gone) if (containedExists(home, pathOf(person, id))) removeContained(home, pathOf(person, id)); });
    file.write(home, person, { ...current, chats: current.chats.filter(({ id }) => !ids.includes(id)) });
    return gone.length;
  });
}

/** The chats that hold all of these words, with the place where the first one stands. */
export function searchOldChats(person: string, asked: string, options: PersonalFileOptions = {}): readonly { readonly id: string; readonly said: string }[] {
  const wanted = asked.toLowerCase().split(/\s+/).filter(Boolean);
  if (wanted.length === 0) return [];
  return oldChats(person, options).chats.flatMap(({ id, title, folder }) => {
    const all = (words(person, id, options) ?? []).map(({ text }) => text), whole = [title, folder, ...all].join("\n").toLowerCase();
    if (!wanted.every(word => whole.includes(word))) return [];
    const place = all.map(text => ({ text, at: text.toLowerCase().indexOf(wanted[0]!) })).find(({ at }) => at >= 0);
    return [{ id, said: place === undefined ? "" : `${place.at > 60 ? "… " : ""}${place.text.slice(Math.max(0, place.at - 60), place.at + 120).replace(/\s+/g, " ").trim()} …` }];
  });
}
