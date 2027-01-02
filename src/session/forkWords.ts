/**
 * The words of a chat, copied so that another AI can go on: what its person wrote, and the answers that were finished.
 *
 * `./forkConversation.ts` copies a conversation exactly, so it has to refuse what belongs to one AI. Google reads back its
 * own part of a Gemini answer only behind the request that made it, in the same session, and a copy has no such request. A
 * tool call of Ollama goes back only to the model that made it (src/llm/request/requestSources.ts). Words need none of
 * this: they go along as plain text, between any two AIs, without the thinking, the old instructions and the marks of the
 * old AI. A tool call, a file, a picture or a sound is no text, so a conversation that holds one is refused, unless the
 * person was told that these stay in the old chat (`stepsStay`).
 */
import { z } from "zod";
import { isToolContext } from "../agent/agentDriverSupport.js";
import { compactionSummaryRows } from "../agent/compaction/summaryPrompt.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import type { EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { readEventPayload } from "./eventPayload.js";
import { assertForkTurns, type ForkPart } from "./forkConversation.js";
import { failedRequestBlocks } from "./historyRule.js";
import { historyRefuse } from "./sessionHistoryReader.js";
import { extractEnvelope } from "./sessionTypes.js";
import { readPersonWords } from "./spill/spillInput.js";
import { extractSpillRef } from "./spill/spillTypes.js";
import { readTurnEndMeta } from "./turnLifecycleMeta.js";

/** `upTo`: only the messages up to this number, each with its answer. 0 takes none, and without it all are taken.
 * `stepsStay`: what is no text stays in the old chat, and the words go without it. */
export const forkWordsSchema = z.object({ upTo: z.number().int().min(0).max(1_000_000).optional(), stepsStay: z.literal(true).optional() }).strict();
export type ForkWords = z.infer<typeof forkWordsSchema>;

const turnOf = (row: EvidenceEvent): number | null => extractEnvelope(row.meta_json)?.turn ?? null;

/**
 * Gives a message of the person its number in the chat, counted from 1, and null to a row that belongs to the message
 * before it. In a turn only the first row of the person begins a message. A copied message stands outside a turn, so its
 * second part, for example a picture beside the words, says itself that it belongs to it (./forkConversation.ts).
 */
export function messageCounter(): (row: EvidenceEvent) => number | null {
  let count = 0, last: number | null = null;
  return row => {
    const turn = turnOf(row);
    if (turn === null ? (JSON.parse(row.meta_json) as { sameMessage?: unknown }).sameMessage === true : turn === last) return null;
    last = turn;
    return ++count;
  };
}

function textOf(workspace: string, row: EvidenceEvent): string {
  const meta = JSON.parse(row.meta_json) as Record<string, unknown>, long = row.event_type === "user/message" && extractSpillRef(row.meta_json) !== null;
  const read = long ? readPersonWords(workspace, row) : readEventPayload(workspace, row);
  if (!long && meta.spilled != null) historyRefuse("UNSUPPORTED_FORMAT", "A part of this chat is kept outside its record, so AMC cannot copy its words.");
  if (read.status === "pruned") return historyRefuse("UNSUPPORTED_FORMAT", "The words of this chat were removed, so AMC has nothing to copy.");
  if (read.status !== "ok" || (!long && sha256Hex(read.bytes) !== row.payload_sha256)) return historyRefuse("TAMPERED", "A message of this chat is missing or does not match its record.");
  const text = read.bytes.toString("utf8");
  return Buffer.from(text).equals(read.bytes) ? text : historyRefuse("TAMPERED", "A message of this chat is not valid text.");
}
const onlyWords = (): never => historyRefuse("UNSUPPORTED_FORMAT", "This part of the chat used tools, files, pictures or sound, and AMC can copy only words. Go on from an earlier message, or start a new chat.");

/** The endings after which every text of an answer is whole: its end, the length or the steps that the person allowed, and
 *  "blocked", where it hands the person a question or a plan (src/agent/handOver.ts). A stopped one can end in the middle of a word. */
const WHOLE_ANSWER: readonly string[] = ["complete", "max_tokens", "max_steps", "blocked"];
function finishedTurns(rows: readonly EvidenceEvent[]): ReadonlySet<number> {
  return new Set(rows.flatMap(row => {
    const ending = row.event_type === "turn/end" ? readTurnEndMeta(row.meta_json) : null;
    return ending !== null && WHOLE_ANSWER.includes(ending.reason) ? [ending.turn] : [];
  }));
}

export interface PreparedForkWords {
  /** The rows of the old session that the copy goes back to, and the last sealed turn in them. */
  readonly rows: readonly EvidenceEvent[]; readonly forkTurn: number;
  /** The last turn has no seal: its answer is being written, or its process ended in the middle of it. */
  readonly openTurn: boolean;
  readonly parts: readonly ForkPart[];
  /** How many messages of the person are copied. */
  readonly messages: number;
}

/**
 * Reads every word before a new chat or a writer exists. The rows a reader of the chat does not see stay out by the same
 * rules as in src/acp/acpProjection.ts: the runtime's own context, summary steps and replies that were asked again.
 */
export function prepareForkWords(workspace: string, all: readonly EvidenceEvent[], { upTo, stepsStay }: ForkWords): PreparedForkWords {
  if (!forkWordsSchema.safeParse({ upTo, stepsStay }).success) return historyRefuse("INVALID_INPUT", "The number of the last message to copy is a whole number from 0.");
  const inSummary = compactionSummaryRows(all), failed = failedRequestBlocks(all), finished = finishedTurns(all), numberOf = messageCounter();
  const parts: ForkPart[] = [];
  let messages = 0, turnStart = 0, end = all.length;
  for (const [index, row] of all.entries()) {
    const type = row.event_type, meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    if (type === "turn/start") turnStart = index;
    if (inSummary(row)) continue;
    if (type === "user/message" || type === "user/attachment") {
      const text = type === "user/message" ? textOf(workspace, row) : null;
      if (text !== null && (isContextSnapshot(text) || isToolContext(text))) continue;
      const number = numberOf(row);
      if (number !== null && upTo !== undefined && number > upTo) { end = turnOf(row) === null ? index : turnStart; break; }
      messages = number ?? messages;
      if (!stepsStay && (text === null || meta.sourceInputEventId !== undefined || meta.sourceInputFormat !== undefined)) return onlyWords();
      if (text !== null) parts.push({ source: row, copy: session => session.recordUserMessage(text) });
    } else if (type === "assistant/block" && meta.blockKind !== "thinking") {
      if (meta.blockKind !== "text") { if (stepsStay) continue; return onlyWords(); }
      if (parts.length === 0) continue; // the question was a picture alone, and no AI takes a chat that begins with an answer
      const turn = turnOf(row), text = textOf(workspace, row);
      if (failed.has(row.id) || (turn !== null && !finished.has(turn)) || !text.trim()) continue;
      const blockIndex = Number.isSafeInteger(meta.blockIndex) ? meta.blockIndex as number : parts.length;
      parts.push({ source: row, copy: session => session.recordAssistantBlock({ blockKind: "text", blockIndex, stopReason: null, content: text }) });
    } else if (!stepsStay && (type === "tool/call" || type === "tool/result")) return onlyWords();
  }
  const rows = all.slice(0, end);
  assertForkTurns(rows);
  const lastOf = (type: string): number => turnOf(rows.filter(row => row.event_type === type).at(-1) ?? rows[0]!) ?? 0;
  const forkTurn = lastOf("turn/seal");
  return { rows, forkTurn, openTurn: lastOf("turn/start") !== forkTurn, parts, messages };
}
