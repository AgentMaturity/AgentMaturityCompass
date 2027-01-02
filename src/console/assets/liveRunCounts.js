// Live runs counters: runtime runs recorded by connected agents, plus the agent sessions the Agent sessions card lists
// (console tasks and terminal chats). Both read the same sessions route, so the figures and the list cannot disagree.
import { emptyState, esc } from "./pageKit.js";

/** The largest page the sessions route returns; the open and finished split is computed over it. */
const SESSION_PAGE = 50;

export function sessionsCountPath(agentId) {
  return `/api/v1/evidence/sessions?agentId=${encodeURIComponent(agentId)}&limit=${SESSION_PAGE}`;
}

const count = (value) => Number(value || 0);

/**
 * The counters for one agent. `sessions` is the sessions route's payload, or `{ error }` when the read failed: then no
 * session figure is shown (never a zero) and `refused` carries the words. The route says only whether a session is
 * sealed, so an unsealed session is "open" (working or idle), never "running".
 */
export function liveRunCounts(status, sessions) {
  const runtime = status || {};
  const list = Array.isArray(sessions?.sessions) ? sessions.sessions : null;
  if (list === null) {
    const refused = typeof sessions?.error === "string" && sessions.error ? sessions.error : "the sessions list could not be read.";
    return { stats: [["running", count(runtime.running)], ["need a look", count(runtime.degraded)], ["finished", count(runtime.completed)], ["in all", count(runtime.total)]],
      sessions: null, refused };
  }
  const total = Math.max(count(sessions.total), list.length);
  const of = total > list.length ? `, of the newest ${list.length}` : "";
  const unreadable = list.filter((row) => row.unreadable).length;
  const sealed = list.filter((row) => !row.unreadable && row.sealed === true).length;
  const open = list.length - unreadable - sealed;
  return {
    stats: [["running", count(runtime.running)], [`open${of}`, open], ["need a look", count(runtime.degraded)], [`finished${of}`, count(runtime.completed) + sealed],
      ...(unreadable ? [[`could not be read${of}`, unreadable]] : []), ["in all", count(runtime.total) + total]],
    sessions: total, refused: null
  };
}

/** The sentence under the counters: what they count, or why the sessions are missing from them. */
export function liveRunNoteHtml(counted) {
  if (counted.refused !== null) {
    return `<p class="status-bad">Agent sessions could not be counted: ${esc(counted.refused)} The figures count only runs recorded by connected agents.</p>`;
  }
  return `<p class="muted">Counts runs recorded by connected agents and agent sessions from the console and the terminal. An open session has not been closed and sealed yet; it may be working or idle.</p>`;
}

/** The card under the counters when no runtime run exists: sessions are counted, the read was refused, or nothing yet. */
export function liveRunEmptyHtml(counted, agentId) {
  if (counted.sessions) return "<p>No run recorded by a connected agent yet. The agent sessions below are counted above.</p>";
  if (counted.refused !== null) return "<p>No run recorded by a connected agent yet.</p>";
  const command = `amc connect --agent='${String(agentId).replaceAll("'", "'\\''")}'`;
  return emptyState({ pictureName: "empty", line: "No live runs yet.", action: `<p class="muted">To connect an agent, run <code>${esc(command)}</code> in a terminal.</p>` });
}
