/**
 * What a chat on the page changed in the files, for its person: the files with their lines, and who stands behind each
 * answer. That is the AI that wrote it, the person who said yes, and the result of the checks. Whatever the record does not
 * say is left out. The page counts the messages of the chat, the record counts its turns; a copied chat has messages without a turn.
 */
import { compactionSummaryRows } from "../agent/compaction/summaryPrompt.js";
import { projectTurnChecks } from "../agent/turnVerification.js";
import { newestSignedRows } from "../governor/newestSignedRow.js";
import { insideWorkspaceNoLinks } from "../tools/builtin/workspacePath.js";
import { listApprovalDecisions } from "../approvals/approvalChainStore.js";
import { isContextSnapshot } from "../prompt/assembly/interpolate.js";
import { answerWriters } from "../session/answerWriters.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { messageCounter } from "../session/forkWords.js";
import { changesOf, chatHistory, ChangesRefused, filesOfAnswer, type ChangedFile } from "../session/sessionRewindChanges.js";
import { changesIn, currentDigest, FILE_TOOLS, metaOf, payloadOf, REWIND_FINISHED_AUDIT, turnOf, wordsOf } from "../session/sessionRewind.js";
import type { EvidenceEvent } from "../types.js";
import type { NativeTaskDescriptor } from "./nativeTaskDescriptors.js";

const MAX_FILES = 300, MAX_CHARS = 100_000, MAX_ALL_CHARS = 2_000_000, MAX_LINES = 5_000;
export const TOO_LONG = "Too long to show here. Open the file.";

export interface Yes { readonly name: string; readonly at: number }
export interface PageFile extends Omit<ChangedFile, "calls"> { readonly yes: readonly Yes[] }
export interface AnswerFacts {
  readonly answer: number;
  readonly at: number | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly checks: "passed" | "failed" | null;
}
export interface ChatChanges {
  readonly answer: number | null;
  /** `back`: since when the file holds again what it held before this answer or chat, because somebody put it back; else null. */
  readonly files: readonly (PageFile & { readonly back: number | null })[];
  readonly otherSteps: number;
  readonly facts: readonly AnswerFacts[];
  /** The AI still works in this chat, so the list can grow. */
  readonly working: boolean;
  /** The newest row of the record that this list was made from. */
  readonly head: string | null;
  /** For `amc session rewind`: the chat in the record, and the last turn that stays. */
  readonly back: { readonly session: string; readonly toTurn: number } | null;
}

/** The page shows a list. What is too long for it keeps its name and loses its lines. */
export function forPage(files: readonly ChangedFile[], yes: (file: ChangedFile) => readonly Yes[] = () => []): PageFile[] {
  let all = 0;
  return files.map(({ calls, ...file }, at) => {
    const length = file.text?.length ?? 0, fits = at < MAX_FILES && length <= MAX_CHARS && all + length <= MAX_ALL_CHARS;
    if (fits) all += length;
    return { ...file, ...(fits ? {} : { text: null, cut: false, why: file.why ?? TOO_LONG }), yes: yes({ ...file, ...(calls && { calls }) }) };
  });
}

/** The turn of the record behind each message of the page, as src/studio/nativeTaskProjection.ts counts them. */
function messagesOf(workspace: string, rows: readonly EvidenceEvent[]): ReadonlyMap<number, number> {
  const inSummary = compactionSummaryRows(rows), numberOf = messageCounter(), turns = new Map<number, number>();
  for (const row of rows) {
    if ((row.event_type !== "user/message" && row.event_type !== "user/attachment") || inSummary(row)) continue;
    if (row.event_type === "user/message" && isContextSnapshot(wordsOf(workspace, row))) continue;
    const number = numberOf(row);
    if (number !== null) turns.set(number, turnOf(row));
  }
  return turns;
}

/** An answer that AMC refused or that failed keeps `pendingTurn`, but nobody works any more. */
export const stillWorking = (chat: NativeTaskDescriptor): boolean => chat.pendingTurn && chat.lastFailure?.revision !== chat.revision;

/** The turn behind the message with this number, as the page counts them. Undefined when no message has it. */
export const turnOfMessage = (workspace: string, sessionId: string, message: number): number | undefined =>
  messagesOf(workspace, chatHistory(workspace, sessionId)).get(message);

function saidYes(workspace: string, agentId: string, rows: readonly EvidenceEvent[]): (file: ChangedFile) => readonly Yes[] {
  const asked = new Map<string, string>(), given = new Map<string, string>();
  for (const row of rows) {
    if (row.event_type === "approval/request") { const request = readApprovalRequestMeta(row.meta_json); if (request) asked.set(request.toolCallId, request.approvalId); }
    if (row.event_type === "approval/answer") {
      const answer = readApprovalAnswerMeta(row.meta_json);
      if (answer?.answer === "allow" && answer.approvalRequestId !== null) given.set(answer.approvalId, answer.approvalRequestId);
    }
  }
  if (given.size === 0) return () => [];
  const decisions = listApprovalDecisions({ workspace, agentId }).filter((one) => one.decision === "APPROVE_EXECUTE");
  return ({ calls = [] }) => {
    const requests = new Set(calls.map((call) => given.get(asked.get(call) ?? "")));
    return decisions.filter((one) => requests.has(one.approvalRequestId)).map((one) => ({ name: one.username, at: one.decisionTs }));
  };
}

const noAnswer = (message: number): ChangesRefused => new ChangesRefused("ANSWER_UNKNOWN", `This chat has no answer ${message}. Open the chat again.`);

/** The files of one answer, or of the whole chat, with the turn before it: what "Put back" goes back to. `onward`: every file since then. */
export function filesToPutBack(workspace: string, chat: NativeTaskDescriptor, message?: number, onward = false): { readonly toTurn: number; readonly files: readonly { readonly path: string; readonly later: readonly number[] }[] } {
  if (chat.sessionId === null) return { toTurn: 0, files: [] };
  const rows = chatHistory(workspace, chat.sessionId), messages = messagesOf(workspace, rows), turn = message === undefined ? null : messages.get(message);
  if (turn === undefined) throw noAnswer(message!);
  const files = turn === 0 ? [] : filesOfAnswer(workspace, rows, turn, onward);
  return { toTurn: turn ? turn - 1 : 0, files: files.map(({ path, later }) => ({ path, later: [...messages].filter(([, of]) => later.includes(of)).map(([number]) => number) })) };
}

/** Which files somebody put back and nobody changed since, with the time. The signed row of the put-back must be newer than the last change. */
function putBackSince(workspace: string, sessionId: string, rows: readonly EvidenceEvent[], toTurn: number): (path: string) => number | null {
  let done: EvidenceEvent[] = [];
  // ponytail: the newest 200 of the folder; an older one only loses its sentence.
  try { done = newestSignedRows(workspace, [REWIND_FINISHED_AUDIT], 200).filter((row) => metaOf(row).subjectId === sessionId && payloadOf(workspace, row).filesStay !== true); } catch { /* without a row that verifies the page says nothing */ }
  if (done.length === 0) return () => null;
  const changes = changesIn(workspace, rows.filter((row) => turnOf(row) > toTurn)).filter((change) => FILE_TOOLS.has(change.tool));
  return (path) => {
    const mine = changes.filter((change) => change.path === path), since = done.filter((row) => row.ts >= (mine.at(-1)?.row.ts ?? Infinity)).at(-1)?.ts;
    try { return since !== undefined && currentDigest(insideWorkspaceNoLinks(workspace, path).full) === mine[0]!.beforeSha256 ? since : null; } catch { return null; }
  };
}

export function chatChanges(workspace: string, chat: NativeTaskDescriptor, message?: number): ChatChanges {
  const working = stillWorking(chat);
  if (chat.sessionId === null) return { answer: message ?? null, files: [], otherSteps: 0, facts: [], working, head: null, back: null };
  const rows = chatHistory(workspace, chat.sessionId), messages = messagesOf(workspace, rows);
  const turn = message === undefined ? undefined : messages.get(message);
  if (message !== undefined && turn === undefined) throw noAnswer(message);
  const head = rows.at(-1)?.event_hash ?? null;
  // Turn 0: these words were copied from another chat, and no work came along with them.
  if (turn === 0) return { answer: message ?? null, files: [], otherSteps: 0, facts: [], working, head, back: null };
  const changes = changesOf(workspace, chat.sessionId, rows, { lines: MAX_LINES, ...(turn === undefined ? {} : { answer: turn }) });
  const numbers = new Map([...messages].map(([number, of]) => [of, number])), writers = answerWriters(rows), checks = projectTurnChecks(rows);
  const toTurn = turn ? turn - 1 : 0, backSince = putBackSince(workspace, chat.sessionId, rows, toTurn);
  const files = forPage(changes.files, saidYes(workspace, chat.agentId, rows)).map((file) => ({ ...file, back: backSince(file.path), answers: file.answers.map((of) => numbers.get(of) ?? of) }));
  const facts = [...new Set(changes.files.flatMap((file) => file.answers))].map((of): AnswerFacts => {
    const writer = rows.filter((row) => row.event_type === "assistant/block" && turnOf(row) === of).map((row) => writers.get(row.id)).filter(Boolean).at(-1);
    const status = checks.find((one) => one.turn === of)?.status;
    return { answer: numbers.get(of) ?? of, at: rows.find((row) => row.event_type === "turn/end" && turnOf(row) === of)?.ts ?? null,
      provider: writer?.provider ?? null, model: writer?.model ?? null,
      checks: status === "changed-and-checked-pass" ? "passed" : status === "changed-and-checked-fail" ? "failed" : null };
  });
  return { answer: message ?? null, files, otherSteps: changes.otherSteps, facts, working, head, back: { session: chat.sessionId, toTurn } };
}
