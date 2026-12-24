import inquirer from "inquirer";
import { listVerifiedUsers, usersConfigPath } from "../auth/authApi.js";
import { readEventPayload } from "../session/eventPayload.js";
import { readLoopInboxMeta } from "../session/loopEventMeta.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { extractSpillRef } from "../session/spill/spillTypes.js";
import { pathExists } from "../utils/fs.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { terminalPerson } from "../you/aboutYouPerson.js";

const NEWEST = 200;

/** The record of a terminal chat does not say who wrote it. So with several accounts only an owner sees the words of other chats. */
function seesEveryChat(workspace: string): boolean {
  if (!pathExists(usersConfigPath(workspace))) return true;
  try {
    const active = listVerifiedUsers(workspace).users.filter(user => user.status === "ACTIVE"), me = terminalPerson(workspace);
    return active.length < 2 || active.some(user => user.userId === me && user.roles.includes("OWNER"));
  } catch { return false; }
}

/**
 * The person's earlier questions in this folder to this agent, newest first, each once. They come from the signed record:
 * what a person sends goes in through the signed queue of its chat, so what AMC adds to a chat and what one agent asks
 * another never stands here. Throws when the record does not verify.
 * ponytail: reads the whole record once for a chat; an index when folders with very many chats feel it.
 */
export function earlierQuestions(workspace: string, agentId: string, chat: string | null): string[] {
  const { events } = loadSessionEventHistory({ workspace });
  const every = seesEveryChat(workspace), mine = new Set<string>(), helpers = new Set<string>();
  for (const row of events) {
    const meta = JSON.parse(row.meta_json) as { readonly agentId?: unknown; readonly childSessionId?: unknown };
    if (row.event_type === "session/open" && row.runtime === "amc" && meta.agentId === agentId && (every || row.session_id === chat)) mine.add(row.session_id);
    if (typeof meta.childSessionId === "string") helpers.add(meta.childSessionId);
  }
  const questions = new Set<string>();
  for (const row of [...events].reverse()) {
    if (questions.size >= NEWEST) break;
    if (row.event_type !== "loop/inbox" || !mine.has(row.session_id) || helpers.has(row.session_id)) continue;
    const queued = readLoopInboxMeta(row.meta_json);
    if (queued?.op !== "insert" || (queued.origin !== "followup" && queued.origin !== "steer") || queued.payloadFormat !== undefined
      || extractSpillRef(row.meta_json) !== null) continue;
    const words = readEventPayload(workspace, row);
    // The text of an attached file stands behind the question (attachMentionedFiles).
    if (words.status === "ok") questions.add(words.bytes.toString("utf8").split("\n\nAttached file ", 1)[0]!.trimEnd());
  }
  questions.delete("");
  return [...questions];
}

/** Lets the person look for one of these questions. Null when the person goes back without one. */
export async function searchQuestions(questions: readonly string[], signal: AbortSignal): Promise<string | null> {
  const room = Math.max(20, (process.stdout.columns ?? 80) - 6);
  const rows = questions.map((words, value) => { const line = escapeTerminalControls(words.replace(/\s+/g, " ")); return { name: line.length > room ? `${line.slice(0, room - 3)}...` : line, value }; });
  try {
    const { taken } = await inquirer.createPromptModule({ signal })<{ taken: number }>([{ type: "search", name: "taken", message: "Earlier questions (Esc goes back):", pageSize: 10,
      source: (term?: string) => rows.filter(row => questions[row.value]!.toLowerCase().includes((term ?? "").toLowerCase())) }]);
    return questions[taken] ?? null;
  } catch { return null; } // Esc or Ctrl+C
}
