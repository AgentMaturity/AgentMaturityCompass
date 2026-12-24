import { summarizeNativeSessions, type NativeSessionSummary } from "../session/latestSession.js";
import { loadListableSessionHistory, loadSessionEventHistory, type SessionEventHistory } from "../session/sessionEventHistory.js";
import { sessionWaits } from "../studio/handedOver.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";

/** Derived navigation only: selection never claims a writer or grants execution. */
export type NativeInteractiveSessionSummary = NativeSessionSummary & { readonly waits?: "plan" | "question" | undefined };

/** The words of the list of chats in the console. What the plan or the question says is not among them. */
const waiting = ({ waits }: NativeInteractiveSessionSummary): string => waits === undefined ? "" : waits === "plan" ? " · has a plan for you" : " · asks you something";
/** What the last answer of a session put in front of the person. A record that cannot be read says nothing here. */
function withWaits(workspace: string, history: SessionEventHistory, row: NativeSessionSummary): NativeInteractiveSessionSummary {
  if (row.source !== "native" || row.state === "sealed") return row;
  try { return { ...row, waits: sessionWaits(workspace, history.events.filter(event => event.session_id === row.sessionId)) }; } catch { return row; }
}

/** The 20 most recent sessions for the chat picker. The selector itself lives in src/session/latestSession.ts. */
export function listNativeInteractiveSessions(workspace: string, agentId: string): NativeInteractiveSessionSummary[] {
  const history = loadSessionEventHistory({ workspace });
  return summarizeNativeSessions(workspace, agentId, history).slice(0, 20).map(row => withWaits(workspace, history, row));
}

export function renderNativeInteractiveSession(row: NativeInteractiveSessionSummary): string {
  return escapeTerminalControls(`Session ${row.sessionId} · ${row.source} · ${row.state} · agent ${row.agentId ?? "unknown"} · ${row.turns} turns${waiting(row)}`
    + ` · parent ${row.parentSessionId ?? "none"} · head ${row.headEventId}`
    + ` · ${row.canResume ? "inspect, verify, resume or fork" : "inspect/verify; resume blocked (requires released native history for this agent)"}`);
}

/**
 * `amc sessions list` (smoke M-6): this agent's native agent-loop sessions, newest first, each with how to resume or
 * inspect it. Read-only derived navigation, like the chat picker. A session whose own record cannot be read is listed
 * first, for every agent, in words (HP-51): it is never dropped and never shown as a usable session.
 */
export function renderNativeSessionList(workspace: string, agentId: string, limit: number): string[] {
  const { history, unreadable } = loadListableSessionHistory(workspace);
  const broken = unreadable.map(entry => {
    const status = entry.disposition === "quarantined" ? "quarantined" : `cannot be read (${entry.code})`;
    return `${oneLineText(entry.sessionId)} · ${status} · ${oneLineText(entry.reason, 1024)}`;
  });
  return [...broken, ...summarizeNativeSessions(workspace, agentId, history).filter(row => row.source === "native" && row.agentId === agentId).slice(0, limit)
    .map(row => withWaits(workspace, history, row)).map(row => escapeTerminalControls(`${row.sessionId} · updated ${new Date(row.updatedAt).toISOString()} · ${row.state} · ${row.turns} turns${waiting(row)} · `
      + (row.canResume ? `resume: amc agent-loop chat --session ${row.sessionId} (with the original --provider/--model)`
        : `inspect: amc session show ${row.sessionId} · continue in a fork: amc agent-loop chat --fork-from ${row.sessionId}`)))];
}

/** Re-read authenticated metadata after inspection/confirmation and again before dispatch. */
export function assertNativeInteractiveSelection(workspace: string, agentId: string, selected: NativeInteractiveSessionSummary): NativeInteractiveSessionSummary {
  const current = listNativeInteractiveSessions(workspace, agentId).find(row => row.sessionId === selected.sessionId);
  if (!current || current.headEventHash !== selected.headEventHash) throw new Error("Session changed since selection. Use /resume to inspect it again; no task was sent.");
  if (current.source !== "native") throw new Error("Only native history may be resumed here; imported history remains browse-only.");
  if (current.agentId !== agentId) throw new Error("The session belongs to another agent; no writer was acquired.");
  if (!current.canResume) throw new Error("Resume selection requires released native history. Inspect the writer or recovery state; no writer was acquired.");
  return current;
}
