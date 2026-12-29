/**
 * Deletes the words of one chat and leaves a signed note. The work is done by the engine of `amc retention run`, for this
 * chat alone and without asking for its age: the rows go into the signed archive, the words and their files go for good,
 * and `amc verify` still accepts the record. Legal holds, keeping times of the law or the organisation, and the rule that
 * AMC deletes nothing where it cannot sign count as they always do. docs/CHATS.md says what stays.
 */
import { endYesesOfChat } from "../approvals/standing/grant.js";
import { activeUserRecord, assertNoUsers, usersConfigPath } from "../auth/authApi.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../ledger/ledger.js";
import { getMode } from "../mode/mode.js";
import { appendOpsAuditEvent } from "../ops/audit.js";
import { regimeFloor } from "../ops/retention/regimeRetention.js";
import { RetentionPartialError, runRetentionForStudioAsync } from "../ops/retention/retentionRun.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { DeletionDenied } from "../residency/deletionGate.js";
import { holdVerdict } from "../residency/legalHoldRegistry.js";
import { reasoningItem } from "../session/openaiItemMeta.js";
import { assertSessionOwnerAvailable } from "../session/sessionOwnership.js";
import { SPILL_COMMITMENT_EVENT_TYPE, SPILL_INBOX_SUBJECT } from "../session/spill/spillInput.js";
import type { EvidenceEvent } from "../types.js";
import { pathExists } from "../utils/fs.js";
import { sha256Hex } from "../utils/hash.js";
import { vaultExists, vaultStatus } from "../vault/vault.js";
import { withName, type NativeTaskDescriptor, type NativeTaskDescriptors } from "./nativeTaskDescriptors.js";
import { WORDS_DELETED } from "./nativeTaskNames.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

const DAY = 86_400_000;
const KINDS = ["evidence-payloads", "blobs", "spills"] as const;

/** The chat as its person sees it. A chat that went on with another AI has the records of its earlier parts too. */
export interface ChatToDelete { readonly number: string; readonly agentId: string; readonly sessionId: string; readonly earlier: readonly NativeTaskDescriptor[] }

const refuse = (code: string, message: string): never => { throw new NativeTaskServiceError(code, 409, message); };
const HELD = "This chat is kept because of a legal hold. AMC deleted nothing.";
const HOLD_UNKNOWN = "AMC cannot check whether a legal hold counts for this chat, so it deleted nothing.";
const keptPart = (what: string): never => refuse("DELETE_SIGNED_WORDS", `This chat holds ${what}. AMC keeps them in its signed record and cannot take them out yet. You can close the chat for good.`);
const sessionsOf = (chat: ChatToDelete): string[] => [chat.sessionId, ...chat.earlier.flatMap(part => part.sessionId ?? [])];

/** The parts of a chat before it went on with another AI, which the page does not show. */
export function earlierParts(chats: readonly NativeTaskDescriptor[], number: string): NativeTaskDescriptor[] {
  const before = chats.filter(chat => chat.continuedBy === number && chat.taskId !== number);
  return before.flatMap(chat => [chat, ...earlierParts(chats, chat.taskId)]);
}

function recordOf(workspace: string, sessionId: string): EvidenceEvent[] {
  try {
    const ledger = openLedger(workspace, { readonly: true });
    try {
      return (ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid").all(sessionId) as EvidenceEvent[])
        .map(row => evidenceWithOpenedMetadata(workspace, row));
    } finally { ledger.close(); }
  } catch { return refuse("DELETE_UNREADABLE", "AMC cannot read the record of this chat, so it deleted nothing."); }
}

/** The signed rows hold these words themselves, where no clean-up reaches them. */
function assertNoWordsInRows(rows: readonly EvidenceEvent[]): void {
  for (const row of rows) {
    if (row.payload_inline) keptPart("words that stand in its signed rows");
    if (row.event_type !== "assistant/block") continue;
    const { gemini, openai } = JSON.parse(row.meta_json) as { gemini?: unknown; openai?: { item?: unknown } };
    if (gemini !== undefined) keptPart("answers of Gemini");
    const thought = typeof openai?.item === "string" ? reasoningItem(openai.item) : null;
    if (thought && [...thought.summary, ...thought.content ?? []].some(part => part.text !== "")) keptPart("notes that the AI of OpenAI wrote while it was thinking");
  }
}

/** The signed note about a long message or a large file of the person. The words themselves stand in the locked store, and the clean-up takes them out there. */
const isLargeInput = (row: EvidenceEvent): boolean => row.event_type === SPILL_COMMITMENT_EVENT_TYPE
  && ["user/message", "user/attachment", SPILL_INBOX_SUBJECT].includes((JSON.parse(row.meta_json) as { subject?: string }).subject ?? "");

function assertAnswered(rows: readonly EvidenceEvent[]): void {
  const last = (type: EvidenceEvent["event_type"]): number => rows.map(row => row.event_type).lastIndexOf(type);
  if (last("turn/start") <= last("turn/end")) return;
  try { assertSessionOwnerAvailable(rows.at(-1)!); }
  catch { refuse("DELETE_BUSY", "An answer is still being written. Stop it first."); }
  refuse("DELETE_BROKE_OFF", "The last answer of this chat did not end. Go on with the chat once, then delete it.");
}

/** How long the rules of the folder keep chats. The longer of the two times counts, as for a privacy request (src/vault/dsarErasure.ts). */
export const keptDays = (workspace: string): number => Math.max(regimeFloor(workspace, "payloads")?.days ?? 0, regimeFloor(workspace, "logs")?.days ?? 0);
export const cannotSign = (workspace: string): boolean =>
  process.env.AMC_NO_SIGN === "1" || getMode(workspace) === "agent" || (vaultExists(workspace) && !vaultStatus(workspace).unlocked);
/** Whether a legal hold counts for every chat of this folder, or AMC cannot tell. */
export const isHeld = (workspace: string): boolean => KINDS.some(kind => holdVerdict({ workspace, target: { kind, sessionHashes: ["0".repeat(64)] } }).verdict !== "clear");

function assertKeptLongEnough(workspace: string, rows: readonly EvidenceEvent[]): void {
  const newest = Math.max(...rows.filter(row => row.payload_path !== null).map(row => row.ts)); // none: -Infinity
  let days = 0;
  try { days = keptDays(workspace); }
  catch { refuse("DELETE_RULES_UNKNOWN", "AMC cannot read how long the rules of this folder keep chats, so it deleted nothing."); }
  const end = newest + days * DAY;
  if (days > 0 && Date.now() < end) refuse("DELETE_TOO_SOON", `The rules of this folder keep chats for at least ${days} days. You can delete this one after ${
    new Date(end).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.`);
}

function assertNotHeld(workspace: string, sessionIds: readonly string[]): void {
  for (const kind of KINDS) {
    const { verdict } = holdVerdict({ workspace, target: { kind, sessionHashes: sessionIds.map(id => sha256Hex(Buffer.from(id))) } });
    if (verdict !== "clear") refuse(verdict === "held" ? "DELETE_HELD" : "DELETE_HOLD_UNKNOWN", verdict === "held" ? HELD : HOLD_UNKNOWN);
  }
}

/** Every reason against, before anything changes: a chat that is closed for good cannot be opened again. */
export function assertDeletable(workspace: string, chat: ChatToDelete): void {
  if (resolveSessionStoreBackend(workspace) !== "sqlite")
    refuse("DELETE_STORE", "This folder keeps its chats in files or in a shared database. There, AMC cannot delete a single chat yet.");
  if (cannotSign(workspace))
    refuse("DELETE_NO_SIGN", "AMC cannot sign in this folder now, so it deleted nothing.");
  const sessionIds = sessionsOf(chat), records = sessionIds.map(id => recordOf(workspace, id)), rows = records.flat();
  if (records[0]!.length === 0) refuse("DELETE_UNREADABLE", "AMC cannot read the record of this chat, so it deleted nothing.");
  for (const record of records) if (record.length > 0) assertAnswered(record);
  if (rows.some(row => row.event_type.startsWith("tool/") && !isLargeInput(row)) || chat.earlier.some(part => part.tools !== "none"))
    refuse("DELETE_WORKED", "This chat worked in a folder or on the web. Its words are part of the record of that work, so AMC keeps them.");
  // Two chats with the same message share one such file, and the clean-up finds a file only by its blob_ref.
  if (rows.some(row => !row.blob_ref && (row.payload_path ?? row.canonical_payload_path)))
    refuse("DELETE_NOT_LOCKED", "This folder kept words of this chat in files without a lock, and AMC cannot take those out yet. You can close the chat for good.");
  assertNoWordsInRows(rows);
  assertKeptLongEnough(workspace, rows);
  assertNotHeld(workspace, sessionIds);
}

/** What the person reads before the words go. It promises what AMC can keep, and the page takes it from here as well. */
export const deleteQuestion = (copies: readonly string[], unlisted = false): string =>
  "Its words go from this computer and from your list. AMC keeps a record that a chat took place, without the words. "
  + "When the AI runs at a company, that company may still have them, and so may a backup or a copy that you saved."
  + (copies.length === 0 ? "" : ` These chats can hold the same words, because one was copied from the other: ${copies.map(name => `“${name}”`).join(", ")}. AMC does not touch them.`)
  + (unlisted ? ` ${copies.length === 0 ? "A" : "Another"} copy that is not in this list can hold the same words, for example one that was opened in the terminal. AMC does not touch it.` : "");

/** Whether one of the copies is a chat of its own that the person does not see in the list where they delete. */
export const unlistedCopy = (copies: ReadonlySet<string>, named: readonly (string | null)[], all: readonly NativeTaskDescriptor[]): boolean => {
  const known = new Set([...named, ...all.filter(chat => chat.continuedBy !== undefined).map(chat => chat.sessionId)]);
  return [...copies].some(id => !known.has(id));
};

/** Records that can hold the same words, because one chat was copied from the other, and that still have words. */
export function copiesOf(workspace: string, chat: ChatToDelete): ReadonlySet<string> {
  const own = sessionsOf(chat), family = new Set(own), ledger = openLedger(workspace, { readonly: true });
  try {
    const opened = ledger.db.prepare("SELECT * FROM evidence_events WHERE event_type = 'session/open' ORDER BY rowid").all() as EvidenceEvent[];
    const pairs = opened.flatMap(row => {
      const { parentSession } = JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as { parentSession?: { sessionId?: string } };
      return parentSession?.sessionId === undefined ? [] : [[row.session_id, parentSession.sessionId] as const];
    });
    for (let before = 0; before !== family.size;) {
      before = family.size;
      for (const [child, parent] of pairs) if (family.has(child) || family.has(parent)) { family.add(child); family.add(parent); }
    }
    const words = ledger.db.prepare("SELECT 1 FROM evidence_events WHERE session_id = ? AND event_type = 'user/message' AND COALESCE(payload_pruned, 0) = 0 LIMIT 1");
    return new Set([...family].filter(id => !own.includes(id) && words.get(id) !== undefined));
  } finally { ledger.close(); }
}

function failure(error: unknown): NativeTaskServiceError {
  const partial = error instanceof RetentionPartialError ? error : null, cause: unknown = partial?.cause ?? error;
  if (["payload-prune", "spill-erasure"].some(stage => partial?.progress.attemptedStages.includes(stage))) return new NativeTaskServiceError("DELETE_NOT_FINISHED", 500,
    "AMC did not get to the end, so some words can still be there. Delete the chat once more.");
  if (cause instanceof DeletionDenied) return new NativeTaskServiceError("DELETE_HELD", 409, cause.verdict.verdict === "held" ? HELD : HOLD_UNKNOWN);
  return new NativeTaskServiceError("DELETE_FAILED", 500, "AMC could not delete this chat now, so its words are all still there. Try again in a moment.");
}

/**
 * Deletes the words of a chat that is closed for good. After a failure the same call goes on where the last one ended.
 * `still` runs before each step and throws when the person may not go on.
 */
export async function deleteChatWords(workspace: string, chat: ChatToDelete, options: { readonly account: string; readonly descriptors: NativeTaskDescriptors; readonly still?: () => void }): Promise<{ readonly messages: number }> {
  assertDeletable(workspace, chat);
  const own = recordOf(workspace, chat.sessionId), messages = own.filter(row => row.event_type === "turn/start").length;
  if (own.at(-1)!.event_type !== "session/close") refuse("DELETE_NOT_CLOSED", "This chat is still open. Close it for good first. AMC deleted nothing.");
  let endedBy = options.account;
  if (pathExists(usersConfigPath(workspace))) endedBy = activeUserRecord(workspace, options.account)?.username ?? options.account;
  else assertNoUsers(workspace);
  try { await runRetentionForStudioAsync({ workspace, dryRun: false, sessionIds: sessionsOf(chat) }, options.still ?? (() => undefined)); }
  catch (error) { throw failure(error); }
  for (const sessionId of sessionsOf(chat)) await endYesesOfChat(workspace, sessionId, endedBy);
  appendOpsAuditEvent({ workspace, auditType: WORDS_DELETED, agentId: chat.agentId, subjectId: chat.number,
    payload: { chat: chat.number, messages, account: options.account } });
  const { descriptors } = options, deleted = [chat.number, ...chat.earlier.map(part => part.taskId)];
  descriptors.lock(() => {
    for (const number of deleted) {
      const kept = /^[a-f0-9]{64}$/.test(number) ? descriptors.read(number) : null; // a chat of the terminal has no entry
      if (kept) descriptors.write({ ...withName(kept, undefined), wordsDeletedAt: Date.now() });
    }
  });
  return { messages };
}
