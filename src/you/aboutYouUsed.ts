/**
 * Which lines the AI got for each answer of a browser chat, read from the signed record of the chat and never from
 * today's file. The signed list of parts gives the number and the kind of each line, the signed message to the AI gives
 * the words. Deleting a line does not change what is read here.
 */
import { givenText, givenTexts, isText, linesNamedIn } from "../prompt/context/aboutYouContext.js";
import { readEventPayload } from "../session/eventPayload.js";
import { NativeTaskDescriptors, type NativeTaskDescriptor } from "../studio/nativeTaskDescriptors.js";
import { authenticatedHistory } from "../studio/nativeTaskProjection.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { AboutYouError } from "./aboutYouStore.js";

/** `text` is null when the words of the record were removed, for example because the time to keep them is over. */
interface UsedLine { readonly id: string; readonly kind: string; readonly text: string | null }
export interface UsedTurn { readonly turn: number; readonly lines: readonly UsedLine[] }

interface PartsMeta {
  readonly kind?: string; readonly phase?: string; readonly turn?: number; readonly step?: number;
  readonly sources?: readonly { readonly id: string }[]; readonly contextEventId?: string;
}

const unreadable = (): AboutYouError => new AboutYouError("CHAT_UNREADABLE", 409,
  "AMC cannot confirm the record of this chat, so it does not say which lines the AI got.");

/** The chat, when it belongs to this person. Somebody else's chat looks like no chat at all. */
export function ownChat(workspace: string, principalId: string, chat: string): NativeTaskDescriptor {
  const missing = new AboutYouError("CHAT_NOT_FOUND", 404, "AMC does not find this chat. Open your chats again.");
  if (!/^[a-f0-9]{64}$/.test(chat)) throw missing;
  let found: NativeTaskDescriptor | null;
  try { found = new NativeTaskDescriptors(workspace).read(chat); } catch { throw unreadable(); }
  if (found === null || found.principalId !== principalId) throw missing;
  return found;
}

/**
 * The number a chat had first. Asking another AI, trying again and changing a message go on as a new record (`forkedFrom`),
 * and for the person it is the same chat.
 */
export function firstNumberOf(workspace: string, chat: NativeTaskDescriptor): string {
  const store = new NativeTaskDescriptors(workspace);
  let first = chat;
  // A record names one that was there before it, so this ends. The limit is for a file somebody made by hand.
  for (let step = 0; first.forkedFrom !== undefined && step < 1000; step++) {
    let before: NativeTaskDescriptor | null = null;
    try { before = store.read(first.forkedFrom.taskId); } catch { /* A record that does not verify is not followed. */ }
    if (before === null || before.principalId !== chat.principalId) break;
    first = before;
  }
  return first.taskId;
}

export function usedAboutYou(workspace: string, principalId: string, chat: string): readonly UsedTurn[] {
  const { sessionId, agentId } = ownChat(workspace, principalId, chat);
  if (sessionId === null) return [];
  let rows: readonly EvidenceEvent[];
  try { rows = authenticatedHistory(workspace, sessionId, agentId).events; } catch { throw unreadable(); }
  const metas = rows.map(row => JSON.parse(row.meta_json) as PartsMeta);
  const parts = new Map(metas.filter(meta => meta.kind === "native-composition-provenance" && meta.step === 1).map(meta => [`${meta.phase} ${meta.turn}`, meta]));
  /** The words of each text for every AI. It stands in full where it first went along, and later messages only name it. */
  const texts = new Map<string, string>();
  return rows.flatMap((row, index) => row.event_type === "turn/start" ? [metas[index]!.turn!] : []).map(turn => {
    const named = linesNamedIn(parts.get(`context ${turn}`) ?? {});
    const message = named.length === 0 ? null : messageOf(workspace, rows.find(row => row.id === parts.get(`context-delivery ${turn}`)?.contextEventId));
    const lines = named.filter(line => !isText(line.kind)), words = message === null || lines.length === 0 ? null : givenTexts(message, lines.length);
    return { turn, lines: named.map(line => {
      if (!isText(line.kind)) return { ...line, text: words?.[lines.indexOf(line)] ?? null };
      const whole = message === null ? null : givenText(message, line.id);
      if (whole !== null) texts.set(line.id, whole);
      return { ...line, text: message === null ? null : texts.get(line.id) ?? null };
    }) };
  });
}

/** Show only kinds, never the words or the titles of other chats. */
export function recentUses(workspace: string, principalId: string): { chat: string; at: number; kinds: string[] }[] {
  const chats = new NativeTaskDescriptors(workspace).list().filter(row => row.principalId === principalId && row.sessionId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const result: { chat: string; at: number; kinds: string[] }[] = [];
  const seen = new Set<string>();
  for (const row of chats) {
    const first = firstNumberOf(workspace, row);
    if (seen.has(first)) continue;
    const turns = usedAboutYou(workspace, principalId, row.taskId);
    const kinds = [...new Set(turns.flatMap(turn => turn.lines.map(line => line.kind)))];
    if (!kinds.length) continue;
    seen.add(first);
    result.push({ chat: row.taskId, at: row.updatedAt, kinds });
    if (result.length === 4) break;
  }
  return result;
}

/** The message to the AI as it was signed, or null when it cannot be read. */
function messageOf(workspace: string, message: EvidenceEvent | undefined): string | null {
  if (message?.event_type !== "user/message") return null;
  const payload = readEventPayload(workspace, message);
  return payload.status === "ok" && sha256Hex(payload.bytes) === message.payload_sha256 ? payload.bytes.toString("utf8") : null;
}
