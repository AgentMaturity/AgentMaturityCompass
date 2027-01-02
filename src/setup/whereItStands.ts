/** Where the work of a chat stands, from its record and without an AI: `/recap`, and the first line when an old chat goes on. */
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { chatHistory, filesTouched, otherStepsIn } from "../session/sessionRewindChanges.js";
import { sessionWaits } from "../studio/handedOver.js";
import { readSessionTodo } from "../tools/builtin/todoTool.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { seesEveryChat, sentWords } from "./nativeChatHistory.js";
import { fileWords, NOT_COUNTED } from "./nativeChatReceipt.js";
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
function filesLine(workspace: string, sessionId: string): string {
  try {
    const rows = chatHistory(workspace, sessionId), left = fileWords(filesTouched(workspace, rows), false);
    return `${left.length === 0 ? "no file changed" : left.join(", ")}${otherStepsIn(rows) > 0 ? NOT_COUNTED : ""}`;
  } catch { return "AMC cannot say which files changed"; }
}

/** What /recap more asks the AI. The same words stand on the page (src/console/assets/chat/stands.js). */
export const MORE = "What happened here? In at most five short lines: what I wanted, what is done, and what is still open.";

/** `Yesterday 18:20: you asked "Run the tests". 3 files changed, 2 of 5 steps are left.` Null when AMC cannot show the words. */
export function whereItStands(workspace: string, sessionId: string, now = Date.now()): { readonly line: string; readonly away: boolean } | null {
  if (!seesEveryChat(workspace)) return null;
  const { events } = loadSessionEventHistory({ workspace, sessionId });
  const asked = events.flatMap(row => { const words = sentWords(workspace, row); return words === null ? [] : [{ words, ts: row.ts }]; });
  const last = asked.filter(({ words }) => words !== "" && words !== MORE).at(-1) ?? asked.at(-1); // a question of AMC is none of the person's
  if (last === undefined) return null;
  const day = when(last.ts, now), waits = sessionWaits(workspace, events);
  const facts = [filesLine(workspace, sessionId), listWords(workspace, sessionId)].filter(Boolean).join(", ");
  return { away: now - last.ts > AWAY,
    line: [`${day[0]!.toUpperCase()}${day.slice(1)}: you asked "${escapeTerminalControls(last.words.replace(/\s+/g, " ").slice(0, 100))}".`, `${facts[0]!.toUpperCase()}${facts.slice(1)}.`, ...(waits === undefined ? [] : [WAITING[waits]])].join(" ") };
}
