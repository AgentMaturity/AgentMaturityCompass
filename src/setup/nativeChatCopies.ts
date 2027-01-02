/** A chat goes on with another AI in a copy of it. This says beforehand which copy works, and afterwards whether a refused one was sent anywhere. */
import { OLLAMA_CALL_KEY_PREFIX } from "../llm/providers/ollamaToolIdentity.js";
import { answerWriters } from "../session/answerWriters.js";
import { lastFinishedTurn, prepareForkConversation, selectForkPrefix } from "../session/forkConversation.js";
import { prepareForkWords, type ForkWords } from "../session/forkWords.js";
import { RECORD_BROKEN_FIRST, RECORD_DOES_NOT_CHECK_OUT } from "../session/recordFaults.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { turnOf } from "../session/sessionRewind.js";
import { answerOf, chatHistory } from "../session/sessionRewindChanges.js";
import { rewindForFork } from "../session/sessionRewindEvidence.js";
import type { EvidenceEvent } from "../types.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import { ownSentence } from "../utils/terminalMarkdown.js";
import { BROKE_OFF_JUST_NOW, RECORD_BROKEN } from "./nativeChatDisplay.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";

/** `words`: what was written, which every AI can read. `whole`: every part as it is, with the steps of the tools. `written`: the words of a chat whose steps and pictures stay behind. The text of an attached file is a part of the words. */
export type ChatCopy = "words" | "whole" | "written";

/** The flags with which the program of an answer makes this copy. An answer that another window still waits for stays out. */
export const copyFlags = (copy: ChatCopy): readonly string[] => ["--fork-finished", ...(copy === "whole" ? [] : copy === "words" ? ["--fork-words"] : ["--fork-words", "--leave-steps"])];

/** The same for the plan of such a copy: the words that go along, null for every part. */
export const copyWords = (copy: ChatCopy): ForkWords | null => copy === "whole" ? null : copy === "words" ? {} : { stepsStay: true };

/** Whether an answer of this chat is finished. Without one there is nothing to copy. */
export function holdsAnswer(workspace: string, sessionId: string): boolean {
  try { return loadSessionEventHistory({ workspace, sessionId }).events.some(row => row.event_type === "turn/seal"); }
  catch { return true; } // The program that copies says what is wrong with the record.
}

/** The reason in the way of a copy, null when it works. What is wrong with the record itself is for the program that copies to say. */
function inTheWay(prepare: () => unknown): string | null {
  try { prepare(); return null; }
  catch (error) { return error instanceof SessionHistoryRefused && error.code === "UNSUPPORTED_FORMAT" ? error.message : null; }
}

/** The copy in which this chat can go on with this AI. Throws words for the person when there is none; `instead` is what can be done then. `model`: which one answers next, when it can be another one than until now. `written`: the caller tells the person when the steps stay behind. Writes nothing. */
export function chatCopyFor(workspace: string, sessionId: string, next: { readonly provider: string; readonly model?: string | null; readonly tools: string; readonly written?: true }, instead = "/new starts a new chat, there every AI can be chosen."): ChatCopy {
  let rows: readonly EvidenceEvent[];
  try { rows = loadSessionEventHistory({ workspace, sessionId }).events.map(row => evidenceWithOpenedMetadata(workspace, row)).filter(row => extractEnvelope(row.meta_json) !== null); }
  catch { return "whole"; } // The program that copies says what is wrong with the record.
  const end = lastFinishedTurn(rows);
  if (end === 0) throw new Error(`No answer of this chat is finished yet, so there is nothing to copy. Nothing was changed. ${instead}`);
  if (end !== undefined) rows = selectForkPrefix(rows, end).rows;
  if (next.tools === "none" && inTheWay(() => prepareForkWords(workspace, rows, {})) === null) return "words";
  const others = (): boolean => [...answerWriters(rows).values()].some(writer => writer.provider !== next.provider);
  const why = inTheWay(() => prepareForkConversation(workspace, selectForkPrefix(rows).rows, next)) !== null ? "AMC cannot copy this chat yet. A part of it cannot go along: for example sound, a picture that this AI did not answer, or a step that only its own AI can read."
    : next.provider === "ollama" && others() && rows.some(row => row.event_type === "tool/call" && !row.meta_json.includes(OLLAMA_CALL_KEY_PREFIX)) ? "Ollama cannot take over the steps of another AI." : null;
  if (why === null) return "whole";
  if (next.written && inTheWay(() => prepareForkWords(workspace, rows, { stepsStay: true })) === null) return "written";
  throw new Error(`${why} Nothing was changed. ${instead}`);
}

/** The answer after which the next copy ends, because the person went back to there with /rewind or /fork 2. Null when it takes the whole chat. */
export function endsEarlier(workspace: string, sessionId: string): { readonly at: number; readonly last: number; readonly filesStay: boolean } | null {
  const rows = chatHistory(workspace, sessionId), last = Math.max(0, ...rows.filter((row) => row.event_type === "turn/seal").map(turnOf)), cut = rewindForFork(workspace, sessionId, rows);
  return cut === null || cut.toTurn >= last ? null : { at: cut.toTurn, last, filesStay: cut.filesStay };
}

/** The same for the sentence about a copy that another command makes. The program that copies says what is wrong with a record that AMC cannot read. */
export function copyEnd(workspace: string, sessionId: string): string {
  try { const early = endsEarlier(workspace, sessionId); return early === null ? "" : ` that ends before answer ${early.at + 1}, because you went back to there`; }
  catch { return ""; }
}

const BROKEN_HERE = `${RECORD_BROKEN_FIRST} /exit and then: amc session check`;
/** Says to the person at the shell that no chat opens, because the record does not check out. False for every other cause: that one keeps its own way. */
export function recordBroken(io: { readonly error: (line: string) => void; readonly fail: () => void }, error: unknown): boolean {
  if (!(error instanceof SessionHistoryRefused) || error.code !== "TAMPERED") return false;
  io.error(ownSentence(RECORD_DOES_NOT_CHECK_OUT));
  io.fail();
  return true;
}

/** The words for a chat whose rows are not in the record any more (the file was moved, emptied or put back from an older copy) or do not check out, or null. */
export function recordGone(workspace: string, sessionId: string): string | null {
  try { loadSessionEventHistory({ workspace, sessionId }); return null; }
  catch (error) {
    if (error instanceof SessionHistoryRefused && error.code === "TAMPERED") return BROKEN_HERE;
    return error instanceof SessionHistoryRefused && error.code === "MISSING"
      ? "AMC does not find the record of this chat, so it cannot go on, and nobody can tell whether the AI got this question. /new starts a new chat." : null;
  }
}

/** Why the program of an answer did not begin, for the person. `code`: what the program named. `other`: the person is about to go back to another chat. */
export function refusedInWords(workspace: string, sessionId: string | null, code: string | null, other: boolean): string {
  const gone = sessionId === null ? null : recordGone(workspace, sessionId), copy = other ? "" : " /fork goes on in a copy of it.";
  if (gone !== null) return gone;
  if (code === RECORD_BROKEN) return BROKEN_HERE;
  if (code === "LIVE_WRITER") return `This chat is still open somewhere else: in a terminal, in the browser, or in a program that has not ended yet. Nothing was sent to an AI. Close it there and ask again.${copy}`;
  if (code === "CONFIGURATION_MISMATCH") return `This chat was begun with other settings, for example another address of the AI, another way of asking or other rules of this folder, and a chat keeps what it began with. Nothing was sent to an AI.${copy}`;
  if (code === "SEALED") return `This chat is finished. Nothing was sent to an AI.${copy}`;
  if (code === BROKE_OFF_JUST_NOW) return "This chat broke off a moment ago, and its program may still be at work. AMC waits one minute. Nothing was sent to an AI. Ask again then.";
  return `AMC could not ${sessionId === null ? "begin" : "go on with"} this chat. Nothing was sent to an AI.`;
}

/** With these the program of an answer refuses before it writes or sends anything. */
const BEFORE_ANYTHING: ReadonlySet<string | null> = new Set(["CONFIGURATION_MISMATCH", "LIVE_WRITER", "SEALED", RECORD_BROKEN]);

/** True only when the program refused at the start, or when the record shows that nothing went to an AI since then: no chat that began after it holds a request, and `opened`, an old chat that goes on, holds no new one. */
export function nothingWasSent(workspace: string, since: number, opened: string | null = null, refused: string | null = null): boolean {
  if (BEFORE_ANYTHING.has(refused)) return true;
  try {
    const { events } = loadSessionEventHistory({ workspace }), old = new Set<string>(), begun = new Set<string>();
    for (const row of events) if (!old.has(row.session_id) && !begun.has(row.session_id)) (row.ts < since ? old : begun).add(row.session_id);
    return !events.some(row => row.event_type === "request/header" && (begun.has(row.session_id) || (row.session_id === opened && row.ts >= since)));
  } catch { return false; }
}

/** The chat that this copy began from, with its number of answers and the way there. Null when this chat is no copy, or AMC cannot read that one. */
function chatBefore(workspace: string, sessionId: string): string | null {
  try {
    const open = chatHistory(workspace, sessionId).find(row => row.event_type === "session/open")!, { parentSession: from } = JSON.parse(open.meta_json) as { readonly parentSession?: { readonly sessionId: string } };
    if (from === undefined) return null;
    const { answers } = answerOf(chatHistory(workspace, from.sessionId), undefined);
    return `The chat before it has ${answers === 1 ? "1 answer" : `${answers} answers`}. To go back in that one, first type: /resume ${from.sessionId.slice(0, 8)}`;
  } catch { return null; }
}

/** A copy counts only its own answers. When it has not what the person asks for, this names the chat before it. */
export function orInChatBefore<T>(workspace: string, sessionId: string, look: () => T): T {
  try { return look(); }
  catch (error) {
    const before = chatBefore(workspace, sessionId);
    if (before === null || !(error instanceof Error)) throw error;
    throw new Error(`${error.message} ${before}`, { cause: error });
  }
}
