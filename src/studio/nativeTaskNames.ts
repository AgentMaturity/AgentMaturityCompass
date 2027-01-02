/**
 * The name of a chat: the one that its person gave, or else the first words of the first message.
 *
 * The automatic name is not kept. It is read from the recorded message, so it is protected like that message and goes with
 * it. A given name is kept in the chat's signed descriptor, sealed with the key that seals the messages. When the words of
 * the chat were removed, its given name is not shown any more, and the next list of chats takes it out of the descriptor.
 */
import { z } from "zod";
import { protectedLedgerEnabled } from "../ledger/encryption/protectedProfile.js";
import { openLedger } from "../ledger/ledger.js";
import { openSessionEventStore, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { isHandoffNote } from "../session/handoffNote.js";
import { messageCounter } from "../session/forkWords.js";
import { readPersonWords } from "../session/spill/spillInput.js";
import { decodeBlobV1, decryptBlobV1, encodeBlobV1, encryptBlobV1 } from "../storage/blobs/blobEncryptor.js";
import { ensureBlobKey, readBlobKeyMaterial } from "../storage/blobs/blobKeys.js";
import type { EvidenceEvent } from "../types.js";
import { withName, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import type { Entry } from "./nativeTaskEntry.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

const AUTOMATIC_LENGTH = 60;
/** The signed note of a chat whose words its person had deleted (nativeTaskDelete.ts). */
export const WORDS_DELETED = "CHAT_WORDS_DELETED";
export const REMOVED = "The words of this chat were removed";
export const UNREADABLE = "AMC cannot read the words of this chat";
const NEW = "New chat";

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
function validTitle(title: string): boolean {
  if (!title) return true;
  // Leave room for the encryption envelope within the sealed name’s base64 limit.
  if (Buffer.byteLength(title, "utf8") > 6_000 || !/[^\p{Default_Ignorable_Code_Point}\p{Z}\p{C}\p{M}]/u.test(title)
    || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(title)) return false;
  let count = 0;
  for (const { segment } of characters.segment(title)) {
    // Persian, Hindi and other scripts join or part their letters with U+200C and U+200D.
    const letters = segment.replace(/(?<=[\p{L}\p{M}])[\u200c\u200d]+/gu, "");
    if (++count > 80 || (/\p{Cf}/u.test(letters) && !/^\p{Extended_Pictographic}.*\u200d\p{Extended_Pictographic}/u.test(segment))) return false;
  }
  return true;
}

const nativeTaskTitleSchema = z.object({ title: z.string().refine(validTitle).transform(title => title.trim()) }).strict();

/** What a person says for the whole chat stands behind the first question (src/console/assets/chat/forThisChat.js). It is no name. */
export const WHOLE_CHAT = "\n\nFor this whole chat:\n";
const questionIn = (text: string): string => text.split(WHOLE_CHAT, 1)[0] || text;
/** A name as a person may give it, with secrets hidden as in a message. An empty one brings back the first words of the chat. */
export function nameOf(input: unknown): string {
  const parsed = nativeTaskTitleSchema.safeParse(input);
  if (!parsed.success) throw new NativeTaskServiceError("NAME_INVALID", 400, "A name has 1 to 80 characters on one line. An empty name brings back the first words of the chat.");
  return redactSdkText(parsed.data.title);
}

/** What the recorded messages say about the name. `eventId` is the message it comes from, or null when there is none to read. */
export interface FirstWords { readonly eventId: string | null; readonly title: string }
/** A chat, as far as its name needs it. */
type Named = Pick<Entry, "descriptor" | "words">;

const FILES = "\n\nAttached UTF-8 text (reference data included in this prompt, not separate uploaded objects):\n";
/** What the person wrote, without the files that Chat put behind it. */
export function withoutFiles(text: string): string {
  const at = text.lastIndexOf(FILES);
  if (at < 0) return text;
  try { return Array.isArray(JSON.parse(text.slice(at + FILES.length))) ? text.slice(0, at) : text; }
  catch { return text; /* The person typed this line. */ }
}

const words = new Intl.Segmenter("en", { granularity: "word" });
/** The first lines of a message name the chat better than what stands below them. A short greeting is no name. */
const beginningOf = (text: string): string => { const first = text.trim().split(/\n[ \t]*\n/u, 1)[0]!; return first.length >= 20 ? first : text; };
/** What the terminal put behind the words of the person: a file, or what a tool program offered. */
const ADDED = /\n\n(?:\[amc: |Attached file [^\n]+:\n[`~]{3})/;
/** The first words that a person wrote, on one line, at most 60 characters, never cut inside a word unless one word is longer than that. */
export function firstWordsOf(text: string): string {
  const written = withoutFiles(text).split(ADDED, 1)[0]!, line = beginningOf(written.trim() ? written : text).replace(/[\s\p{Cc}]+/gu, " ").trim();
  let name = "", length = 0;
  for (const { segment } of words.segment(line)) {
    length += [...segment].length;
    if (length > AUTOMATIC_LENGTH) break;
    name += segment;
  }
  return name.trimEnd() || [...line].slice(0, AUTOMATIC_LENGTH).join("");
}

/** The words of this chat were removed. A message can say the same, but then there is a message to read. */
export const noWordsLeft = (found: FirstWords | undefined): boolean => found?.eventId === null && found.title === REMOVED;
const wordsRemoved = (entry: Named): boolean => noWordsLeft(entry.words);
export const WORDS_REMOVED = "The words of this chat were removed, so AMC keeps no name for it either.";

/** The automatic name from the rows of a chat that hold its person's messages, in their order. `after`: the first message after this
 *  number names it (`named` in ./nativeTaskDescriptors.ts), and until there is one the first of all. */
export function firstWordsIn(workspace: string, messages: Iterable<EvidenceEvent>, after = 0): FirstWords {
  const numberOf = messageCounter();
  let removed = false, earlier = "";
  for (const row of messages) {
    const read = readPersonWords(workspace, row);
    if (read.status === "pruned") { removed = true; continue; }
    if (read.status !== "ok") return { eventId: null, title: UNREADABLE };
    const text = read.bytes.toString("utf8"), own = !isContextSnapshot(text) && !isHandoffNote(text), number = own ? numberOf(row) : null;
    const title = own ? firstWordsOf(questionIn(redactSdkText(text))) : "";
    if (title && (after === 0 || (number ?? 0) > after)) return { eventId: row.id, title };
    earlier ||= title;
  }
  return { eventId: null, title: earlier || (removed ? REMOVED : NEW) };
}

/** Ties a sealed name to its own chat, so it cannot be put into the record of another one. */
const place = (taskId: string): string => `chat-name:${taskId}`;

export function nativeTaskNames(workspace: string, descriptors: NativeTaskDescriptors) {
  /** The words of a message can be removed at any time, so a known name is used again only while its message is there. */
  function readSqlite(chats: readonly Named[]): void {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      const there = ledger.db.prepare("SELECT 1 FROM evidence_events WHERE id = ? AND COALESCE(payload_pruned, 0) = 0");
      const messages = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? AND event_type = 'user/message' ORDER BY rowid");
      for (const chat of chats) if (!chat.words?.eventId || !there.get(chat.words.eventId))
        chat.words = firstWordsIn(workspace, messages.iterate(chat.descriptor.sessionId) as Iterable<EvidenceEvent>, chat.descriptor.forkedFrom?.named);
    } finally { ledger.close(); }
  }

  /** The other stores never remove words. ponytail: one pass over the whole file while a chat has no name yet; an index when such a store grows large. */
  function readOther(chats: readonly Named[]): void {
    const unknown = new Map(chats.filter(chat => !chat.words?.eventId).map(chat => [chat.descriptor.sessionId, { chat, rows: [] as EvidenceEvent[] }]));
    if (!unknown.size) return;
    const store = openSessionEventStore(workspace, undefined, { readOnly: true });
    try { for (const row of store.readAllEvents()) if (row.event_type === "user/message") unknown.get(row.session_id)?.rows.push(row); }
    finally { store.close(); }
    for (const { chat, rows } of unknown.values()) chat.words = firstWordsIn(workspace, rows, chat.descriptor.forkedFrom?.named);
  }

  function rename(entry: Named, name: string | undefined): void {
    descriptors.lock(() => {
      const current = descriptors.read(entry.descriptor.taskId);
      if (!current) throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "This chat was not found.");
      descriptors.write(withName(current, name));
      entry.descriptor = withName(entry.descriptor, name);
    });
  }

  /** Looks up what these chats are called. It never stops a list or a chat from being shown. */
  function look(entries: readonly Named[]): void {
    const recorded = entries.filter(entry => entry.descriptor.sessionId !== null);
    if (!recorded.length) return;
    try { if (resolveSessionStoreBackend(workspace) === "sqlite") readSqlite(recorded); else readOther(recorded); }
    catch { for (const entry of recorded) entry.words = { eventId: null, title: UNREADABLE }; }
  }
  function lookForList(entries: readonly Named[]): void {
    look(entries);
    for (const entry of entries) if (wordsRemoved(entry) && entry.descriptor.name !== undefined)
      try { rename(entry, undefined); } catch { /* It is not shown, and the next list tries again. */ }
  }

  /** The name that a person gave, while the words of the chat are there and the key of the name is neither locked nor gone. */
  function given(entry: Named): string | undefined {
    const { taskId, name } = entry.descriptor;
    if (name !== undefined && !wordsRemoved(entry)) try {
      const envelope = decodeBlobV1(Buffer.from(name, "base64"), place(taskId));
      return decryptBlobV1({ blobId: place(taskId), key: readBlobKeyMaterial(workspace, envelope.keyVersion), envelope }).toString("utf8");
    } catch { /* The first words, or what is said instead of them, still tell the chats apart. */ }
    return undefined;
  }
  function sealed(taskId: string, name: string): string {
    try {
      const { keyVersion } = ensureBlobKey(workspace);
      if (keyVersion === 0 && protectedLedgerEnabled(workspace)) throw new Error("a protected record needs a key from the vault");
      return encodeBlobV1(encryptBlobV1({ blobId: place(taskId), keyVersion, key: readBlobKeyMaterial(workspace, keyVersion),
        plaintext: Buffer.from(name, "utf8") })).toString("base64");
    } catch { throw new NativeTaskServiceError("NAME_NOT_SAVED", 409, "AMC could not lock this name away like your messages, so it did not save it. Unlock the vault, then try again."); }
  }

  /** The name to show, from the last look. */
  function title(entry: Named): string {
    return given(entry) ?? entry.words?.title ?? NEW;
  }
  /** Whether that name is one that the person gave. A notice of the computer never shows the words of a chat. */
  function named(entry: Entry): boolean { return given(entry) !== undefined; }

  /** Sets the name that a person gave. Secrets in it are hidden, as in a message, and an empty one brings the automatic name back. */
  function give(entry: Named, input: unknown): void {
    const text = nameOf(input);
    if (!text) return rename(entry, undefined);
    look([entry]);
    if (wordsRemoved(entry)) throw new NativeTaskServiceError("WORDS_REMOVED", 409, WORDS_REMOVED);
    rename(entry, sealed(entry.descriptor.taskId, text));
  }

  /** A chat that goes on in place of another one keeps the name that its person gave. */
  function carry(from: Named, to: Named): void {
    look([from]);
    const name = given(from);
    if (name !== undefined) rename(to, sealed(to.descriptor.taskId, name));
  }
  return { look, lookForList, title, named, give, carry };
}
