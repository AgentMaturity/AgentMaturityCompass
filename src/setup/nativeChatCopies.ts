/** A chat goes on with another AI in a copy of it. This says beforehand which copy works, and afterwards whether a refused one was sent anywhere. */
import { answerWriters } from "../session/answerWriters.js";
import { prepareForkConversation, selectForkPrefix } from "../session/forkConversation.js";
import { prepareForkWords } from "../session/forkWords.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import type { EvidenceEvent } from "../types.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";

/** `words`: what was written, which every AI can read. `whole`: every part as it is, with the steps of the tools. */
export type ChatCopy = "words" | "whole";

/** The reason in the way of a copy, null when it works. What is wrong with the record itself is for the program that copies to say. */
function inTheWay(prepare: () => unknown): string | null {
  try { prepare(); return null; }
  catch (error) { return error instanceof SessionHistoryRefused && error.code === "UNSUPPORTED_FORMAT" ? error.message : null; }
}

/** The copy in which this chat can go on with this AI. Throws words for the person when there is none. Writes nothing. */
export function chatCopyFor(workspace: string, sessionId: string, next: { readonly provider: string; readonly tools: string }): ChatCopy {
  let rows: readonly EvidenceEvent[];
  try { rows = loadSessionEventHistory({ workspace, sessionId }).events.map(row => evidenceWithOpenedMetadata(workspace, row)).filter(row => extractEnvelope(row.meta_json) !== null); }
  catch { return "whole"; } // The program that copies says what is wrong with the record.
  if (next.tools === "none" && inTheWay(() => prepareForkWords(workspace, rows, {})) === null) return "words";
  if (inTheWay(() => prepareForkConversation(workspace, selectForkPrefix(rows).rows)) !== null) {
    throw new Error("AMC cannot copy this chat yet: it holds a long result, a sound, or steps that only its own AI can read. Nothing was changed. /new starts a new chat, there every AI can be chosen.");
  }
  const others = [...answerWriters(rows).values()].some(writer => writer.provider !== next.provider);
  if (next.provider === "ollama" && others && rows.some(row => row.event_type === "tool/call")) throw new Error("Ollama cannot take over the steps of another AI. Nothing was changed. /new starts a new chat, there every AI can be chosen.");
  return "whole";
}

/** The words for a chat whose rows are not in the record any more (the file was moved, emptied or put back from an older copy), or null. */
export function recordGone(workspace: string, sessionId: string): string | null {
  try { loadSessionEventHistory({ workspace, sessionId }); return null; }
  catch (error) {
    return error instanceof SessionHistoryRefused && error.code === "MISSING"
      ? "AMC does not find the record of this chat, so it cannot go on, and nobody can tell whether the AI got this question. /new starts a new chat." : null;
  }
}

/** True only when the record shows that nothing went to an AI since then: no chat that began after it holds a request, and `opened`, an old chat that goes on, holds no new one. */
export function nothingWasSent(workspace: string, since: number, opened: string | null = null): boolean {
  try {
    const { events } = loadSessionEventHistory({ workspace }), old = new Set<string>(), begun = new Set<string>();
    for (const row of events) if (!old.has(row.session_id) && !begun.has(row.session_id)) (row.ts < since ? old : begun).add(row.session_id);
    return !events.some(row => row.event_type === "request/header" && (begun.has(row.session_id) || (row.session_id === opened && row.ts >= since)));
  } catch { return false; }
}
