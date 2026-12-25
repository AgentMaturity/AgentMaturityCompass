/** Where the work of a chat stands, from its record and without an AI: `/recap`, and the first line when an old chat goes on. */
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { sessionChanges } from "../session/sessionRewindChanges.js";
import { sessionWaits } from "../studio/handedOver.js";
import { readSessionTodo } from "../tools/builtin/todoTool.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { seesEveryChat, sentWords } from "./nativeChatHistory.js";
import { when } from "./nativeInteractiveNavigation.js";

const AWAY = 3 * 3_600_000; // milliseconds: a person who comes back later than this hears where the work stands
/** What waits for the person in this chat, as the list of chats knows it. */
const WAITING = { plan: "A plan waits for your yes.", question: "The AI waits for your answer." } as const;

/** The list of the AI, when AMC can check it. */
function listWords(workspace: string, sessionId: string): string {
  try {
    const items = readSessionTodo(workspace, sessionId)?.items ?? [], left = items.filter(({ status }) => status !== "completed").length;
    return items.length === 0 ? "" : left === 0 ? "the list of the AI is done" : `${left} of ${items.length} steps ${left === 1 ? "is" : "are"} left`;
  } catch { return "AMC cannot check the list of the AI"; }
}
function fileWords(workspace: string, sessionId: string): string {
  try {
    const { files: { length: count }, otherSteps } = sessionChanges(workspace, sessionId, { lines: 0 });
    const files = `${count === 0 ? "no file" : count === 1 ? "1 file" : `${count} files`} changed`;
    return otherSteps === 0 ? files : `${files} by the file tools`;
  } catch { return "AMC cannot say which files changed"; }
}

/** `Yesterday 18:20: you asked "Run the tests". 3 files changed, 2 of 5 steps are left.` Null when AMC cannot show the words. */
export function whereItStands(workspace: string, sessionId: string, now = Date.now()): { readonly line: string; readonly away: boolean } | null {
  if (!seesEveryChat(workspace)) return null;
  const { events } = loadSessionEventHistory({ workspace, sessionId });
  const last = events.flatMap(row => { const words = sentWords(workspace, row); return words === null ? [] : [{ words, ts: row.ts }]; }).at(-1);
  if (last === undefined) return null;
  const day = when(last.ts, now), waits = sessionWaits(workspace, events);
  const facts = [fileWords(workspace, sessionId), listWords(workspace, sessionId)].filter(Boolean).join(", ");
  return { away: now - last.ts > AWAY,
    line: [`${day[0]!.toUpperCase()}${day.slice(1)}: you asked "${oneLineText(last.words, 100)}".`, `${facts[0]!.toUpperCase()}${facts.slice(1)}.`, ...(waits === undefined ? [] : [WAITING[waits]])].join(" ") };
}
