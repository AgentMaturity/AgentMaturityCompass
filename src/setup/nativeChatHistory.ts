import inquirer from "inquirer";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { readEventPayload } from "../session/eventPayload.js";
import { handoffDraftPrompt } from "../session/handoffDraft.js";
import { readLoopInboxMeta } from "../session/loopEventMeta.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import type { EvidenceEvent } from "../types.js";
import { pathExists } from "../utils/fs.js";
import { firstWordsOf } from "../studio/nativeTaskNames.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { wrapLine } from "../utils/terminalMarkdown.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

const NEWEST = 200;

/** The record of a terminal chat does not say who wrote it. So with several accounts only an owner sees the words of other chats. */
export function seesEveryChat(workspace: string): boolean {
  if (!pathExists(usersConfigPath(workspace))) return true;
  try {
    const active = listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE"), me = terminalPerson(workspace);
    return active.length < 2 || active.some(user => user.userId === me && user.roles.includes("OWNER"));
  } catch { return false; }
}

/** The question for a short form of a chat is AMC's own. */
const [SHORT_FORM] = handoffDraftPrompt().split("\n");

/** What the person sent with this row of a chat's signed queue: empty when AMC wrote the question itself, and null for any other row. */
export function sentWords(workspace: string, row: EvidenceEvent): string | null {
  if (row.event_type !== "loop/inbox") return null;
  const queued = readLoopInboxMeta(row.meta_json);
  if (queued?.op !== "insert" || (queued.origin !== "followup" && queued.origin !== "steer") || queued.payloadFormat !== undefined || extractSpillRef(row.meta_json) !== null) return null;
  const words = readEventPayload(workspace, row);
  // The text of an attached file stands behind the question (attachMentionedFiles).
  if (words.status !== "ok") return null;
  const text = words.bytes.toString("utf8");
  return text.startsWith(SHORT_FORM!) ? "" : text.split("\n\nAttached file ", 1)[0]!.trimEnd();
}

/** The recorded chats of this agent, without the chats of its helpers. */
export function chatsOf(events: readonly EvidenceEvent[], agentId: string): Set<string> {
  const mine = new Set<string>(), helpers = new Set<string>();
  for (const row of events) {
    const meta = JSON.parse(row.meta_json) as { readonly agentId?: unknown; readonly childSessionId?: unknown };
    if (row.event_type === "session/open" && row.runtime === "amc" && meta.agentId === agentId) mine.add(row.session_id);
    if (typeof meta.childSessionId === "string") helpers.add(meta.childSessionId);
  }
  return new Set([...mine].filter(id => !helpers.has(id)));
}

/**
 * The person's earlier questions in this folder to this agent, newest first, each once. They come from the signed record:
 * what a person sends goes in through the signed queue of its chat, so what AMC adds to a chat and what one agent asks
 * another never stands here. Throws when the record does not verify.
 * ponytail: reads the whole record once for a chat; an index when folders with very many chats feel it.
 */
export function earlierQuestions(workspace: string, agentId: string, chat: string | null): string[] {
  const { events } = loadSessionEventHistory({ workspace });
  const every = seesEveryChat(workspace), mine = chatsOf(events, agentId);
  const questions = new Set<string>();
  for (const row of [...events].reverse()) {
    if (questions.size >= NEWEST) break;
    if (!mine.has(row.session_id) || (!every && row.session_id !== chat)) continue;
    const words = sentWords(workspace, row);
    if (words !== null) questions.add(words);
  }
  questions.delete("");
  return [...questions];
}

/** Whether every word that the person looks for stands in this text. */
export const hasWords = (text: string, term: string): boolean => { const low = text.toLowerCase(); return term.toLowerCase().split(/\s+/).every(word => low.includes(word)); };

/** A list that gets shorter while the person types. It gives back the place of the line, or null when the person goes back without one. */
export async function searchList(message: string, lines: readonly string[], signal: AbortSignal): Promise<number | null> {
  const room = Math.max(20, (process.stdout.columns ?? 80) - 6);
  const rows = lines.map((words, value) => { const line = escapeTerminalControls(words.replace(/\s+/g, " ")); return { name: line.length > room ? `${line.slice(0, room - 3)}...` : line, value }; });
  try {
    return (await inquirer.createPromptModule({ signal })<{ taken: number }>([{ type: "search", name: "taken", message: `${message} (Esc goes back):`, pageSize: 10,
      source: (term?: string) => rows.filter(row => hasWords(lines[row.value]!, term ?? "")) }])).taken;
  } catch { return null; } // Esc or Ctrl+C
}

/** Lets the person look for one of these questions. Null when the person goes back without one. */
export const searchQuestions = async (questions: readonly string[], signal: AbortSignal): Promise<string | null> =>
  questions[await searchList("Earlier questions", questions, signal) ?? -1] ?? null;

/** The same without moving signs, for a screen reader: words first, then a number. */
export async function searchQuestionsInLines(questions: readonly string[], signal: AbortSignal): Promise<string | null> {
  const { createInterface } = await import("node:readline/promises"), asks = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const words = (await asks.question("Words of an earlier question (Enter shows the newest): ", { signal })).trim(), found = questions.filter(one => hasWords(one, words)).slice(0, 10);
    if (found.length === 0) { console.log("No question has these words."); return null; }
    found.forEach((one, at) => { console.log(wrapLine(`${at + 1}. ${escapeTerminalControls(firstWordsOf(one))}`, process.stdout.columns ?? null).join("\n")); });
    return found[Number((await asks.question("Take which one? Type a number (Enter leaves): ", { signal })).trim() || 0) - 1] ?? null;
  } catch { return null; } // Esc or Ctrl+C
  finally { asks.close(); }
}
