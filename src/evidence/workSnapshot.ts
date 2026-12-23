import { excludeFromLiveTraffic } from "../budgets/measuredUsage.js";
import { budgetMeta } from "../budgets/nativeBudgetUsage.js";
import { summarizeNativeSessions } from "../session/latestSession.js";
import { loadListableSessionHistory } from "../session/sessionEventHistory.js";
import { readSessionWriter, type SessionWriterState } from "../session/sessionOwnership.js";
import { agentActivity } from "./recordWords.js";
import { workMarks, type Mark } from "./workMarks.js";
import { storeKey } from "./sessionAudit.js";

interface Run {
  agentId: string;
  startedTs: number;
  updatedTs: number;
  sealed: boolean;
  turnOpen: boolean;
  writer: SessionWriterState | null;
  trial: boolean;
  provider?: string;
}
interface Snapshot {
  runs: Map<string, Run>;
  watched: Set<string>;
  marks: Mark[];
  problems: { sessionId: string; code: string; reason: string }[];
}
const cache = new Map<string, { stamp: string; snapshot: Snapshot }>();

/** Keep facts, never the answer to "alive?" or the identity of the caller. */
export function workSnapshot(workspace: string): Snapshot {
  const stamp = storeKey(workspace);
  const prior = cache.get(workspace);
  if (prior?.stamp === stamp) return prior.snapshot;
  const { history, unreadable } = loadListableSessionHistory(workspace);
  const runs = new Map<string, Run>();
  const watched = new Set<string>();
  for (const session of summarizeNativeSessions(workspace, "", history)) {
    if (session.source !== "native" || !session.agentId) continue;
    runs.set(session.sessionId, { agentId: session.agentId, startedTs: session.updatedAt, updatedTs: session.updatedAt,
      sealed: session.state === "sealed", turnOpen: false, writer: null, trial: false });
  }
  for (const row of history.events) {
    const run = runs.get(row.session_id);
    if (!run) {
      const meta = budgetMeta(row);
      if (typeof meta.agentId === "string" && agentActivity(row.event_type, meta) && !excludeFromLiveTraffic(row, meta)
        && (meta.sessionSha256 || meta.registration || meta.codexObservationSchemaVersion || meta.controlSchemaVersion || meta.approvalControlSchemaVersion)) watched.add(meta.agentId);
      continue;
    }
    if (row.event_type === "session/open") {
      run.startedTs = row.ts;
      run.trial = excludeFromLiveTraffic(row, budgetMeta(row));
    }
    if (row.event_type === "request/header" && !run.provider) {
      const provider = budgetMeta(row).providerId;
      if (typeof provider === "string") run.provider = provider;
    }
    if (row.event_type === "turn/start") run.turnOpen = true;
    if (row.event_type === "turn/seal") run.turnOpen = false;
    if (row.ts === run.updatedTs) run.writer = readSessionWriter(row);
  }
  const marks = workMarks(history.events, runs, workspace);
  const snapshot = { runs, watched, marks, problems: unreadable.map(({ sessionId, code, reason }) => ({ sessionId, code, reason })) };
  if (cache.size >= 8) cache.delete(cache.keys().next().value!);
  cache.set(workspace, { stamp, snapshot });
  return snapshot;
}
