/**
 * Looks for words that a person remembers in the messages and answers of that person's own chats, the newest chat first.
 *
 * It keeps no index: that would be a second copy of all words, and a deleted chat would live on in it. What the person
 * looked for is written down nowhere. The caller decides whose chats these are.
 */
import { setImmediate as turnOver } from "node:timers/promises";
import { compactionSummaryRows } from "../agent/compaction/summaryPrompt.js";
import { openLedger } from "../ledger/ledger.js";
import { openSessionEventStore, resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { isToolContext } from "../agent/agentDriverSupport.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { readPersonWords } from "../session/spill/spillInput.js";
import { failedRequestBlocks } from "../session/historyRule.js";
import type { EvidenceEvent } from "../types.js";
import { NativeTaskServiceError } from "./nativeTaskTypes.js";

export interface SearchedChat { readonly number: string; readonly sessionId: string | null }
interface SaidHit {
  /** The number of the chat. */
  readonly number: string;
  /** Up to 160 characters around the words, on one line, with secrets hidden. */
  readonly line: string;
}
export interface SaidHits {
  /** One for each chat at most. */
  readonly hits: readonly SaidHit[];
  /** The last chat that was looked at, when the time was over before all of them. */
  readonly after: string | null;
  /** How many chats held words that AMC could not read, for example because the vault is locked. */
  readonly unread: number;
}

export const LONGEST_SEARCH = 200;
const LINE = 160, BEFORE = 50;
const SEARCH_MS = 3000;

const foldOf = (text: string): string => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("ς", "σ");
/** The same text without the difference between capital and small letters and without accents, and where each letter came from. */
function folded(text: string): { readonly text: string; readonly from: readonly number[] } {
  const from: number[] = [];
  let out = "", at = 0;
  for (const letter of text) {
    const plain = foldOf(letter);
    for (let i = 0; i < plain.length; i += 1) from.push(at);
    out += plain; at += letter.length;
  }
  return { text: out, from };
}
const oneLine = (text: string): string => text.replace(/[\s\p{Cc}]+/gu, " ").trim();

/** The words to look for, or a refusal that the person can read. */
export function searchWords(input: string): readonly string[] {
  const line = foldOf(oneLine(input));
  if ((line.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 2) throw new NativeTaskServiceError("SEARCH_TOO_SHORT", 400, "Type at least 2 letters.");
  if (input.length > LONGEST_SEARCH) throw new NativeTaskServiceError("SEARCH_TOO_LONG", 400, `Type at most ${LONGEST_SEARCH} letters.`);
  return line.split(" ").filter(Boolean);
}

/** The line around the words, or null when one of them is not in this text. */
export function lineWith(text: string, words: readonly string[]): string | null {
  const quick = foldOf(text);
  if (!words.every(word => quick.includes(word))) return null;
  // Only a text with the words is read again without its secrets. Letters of a secret find nothing.
  const clear = oneLine(redactSdkText(text)), { text: plain, from } = folded(clear);
  if (!words.every(word => plain.includes(word))) return null;
  const together = plain.indexOf(words.join(" ")), hit = from[together >= 0 ? together : plain.indexOf(words[0]!)]!;
  let start = Math.max(0, hit - BEFORE);
  if (start > 0) { const space = clear.indexOf(" ", start); start = space >= 0 && space < hit ? space + 1 : hit; }
  const rest = [...clear.slice(start)], shown = rest.slice(0, LINE - 2).join("");
  return `${start > 0 ? "…" : ""}${shown.trimEnd()}${rest.length > LINE - 2 ? "…" : ""}`;
}

/** What the person wrote and what the AI answered. AMC's own notes to the AI, its summaries and failed answers stay out. Undefined: not found, and not all of it could be read. */
function lineOf(workspace: string, rows: readonly EvidenceEvent[], words: readonly string[]): string | null | undefined {
  let unread = false;
  const inSummary = compactionSummaryRows(rows), failed = failedRequestBlocks(rows);
  for (const row of rows) {
    const asked = row.event_type === "user/message", said = row.event_type === "assistant/block";
    if (!asked && !said || inSummary(row) || failed.has(row.id)) continue;
    if (said && (JSON.parse(row.meta_json) as { blockKind?: unknown }).blockKind !== "text") continue;
    const read = readPersonWords(workspace, row);
    if (read.status === "missing") unread = true;
    if (read.status !== "ok") continue;
    const text = read.bytes.toString("utf8");
    if (asked && (isContextSnapshot(text) || isToolContext(text))) continue;
    const line = lineWith(text, words);
    if (line !== null) return line;
  }
  return unread ? undefined : null;
}

/** The rows of one chat after the other. The other stores have no way to read one chat alone, so their file is read once. */
function reader(workspace: string, chats: readonly SearchedChat[]): { rows(sessionId: string): readonly EvidenceEvent[]; close(): void } {
  if (resolveSessionStoreBackend(workspace) === "sqlite") {
    const ledger = openLedger(workspace, { readonly: true });
    const ofChat = ledger.db.prepare("SELECT * FROM evidence_events WHERE session_id = ? ORDER BY rowid");
    return { rows: sessionId => ofChat.all(sessionId) as EvidenceEvent[], close: () => { ledger.close(); } };
  }
  const kept = new Map<string, EvidenceEvent[]>(chats.flatMap(chat => chat.sessionId === null ? [] : [[chat.sessionId, []]]));
  const store = openSessionEventStore(workspace, undefined, { readOnly: true });
  try { for (const row of store.readAllEvents()) kept.get(row.session_id)?.push(row); } finally { store.close(); }
  return { rows: sessionId => kept.get(sessionId) ?? [], close: () => undefined };
}

/**
 * Looks through these chats in their order, beginning behind `after`. It stops between two chats when the time is over, so
 * each call gets at least one chat further. All words have to stand in the same message or answer.
 */
export async function searchChats(workspace: string, chats: readonly SearchedChat[], input: string,
  options: { readonly after?: string; readonly forMs?: number } = {}): Promise<SaidHits> {
  const words = searchWords(input), left = chats.slice(chats.findIndex(chat => chat.number === options.after) + 1);
  if (left.length === 0) return { hits: [], after: null, unread: 0 };
  let unread = 0;
  const hits: SaidHit[] = [], until = performance.now() + (options.forMs ?? SEARCH_MS), read = reader(workspace, left);
  try {
    for (const [index, { number, sessionId }] of left.entries()) {
      const line = sessionId === null ? null : lineOf(workspace, read.rows(sessionId), words);
      if (line) hits.push({ number, line }); else if (line === undefined) unread += 1;
      if (index === left.length - 1) break;
      if (performance.now() >= until) return { hits, after: number, unread };
      await turnOver(); // The other pages of AMC get their answers in between.
    }
  } finally { read.close(); }
  return { hits, after: null, unread };
}
