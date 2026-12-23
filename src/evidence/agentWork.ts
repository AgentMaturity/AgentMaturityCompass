import { readA4Store } from "../a4/a4Store.js";
import { openLedger } from "../ledger/ledger.js";
import { workSnapshot } from "./workSnapshot.js";

interface Day {
  marks: { ts: number; kind: string }[];
  strengths: string[];
  first: number | null;
  last: number | null;
  count: number;
  complete: boolean;
}

/** Filter by agent before imposing a response bound. Count and endpoints cover the entire interval. */
export function agentDay(workspace: string, agentId: string, from: number, to: number): Day {
  const snapshot = workSnapshot(workspace);
  const result: Day = { marks: [], strengths: [], first: null, last: null, count: 0, complete: !snapshot.problems.length };
  for (const { agentId: id, ts, kind, strength } of snapshot.marks) {
    if (id !== agentId || ts < from || ts > to) continue;
    result.first ??= ts;
    result.last = ts;
    result.count++;
    if (result.marks.length < 20_000) {
      result.marks.push({ ts, kind });
      if (!result.strengths.includes(strength)) result.strengths.push(strength);
    } else result.complete = false;
  }
  return result;
}

interface Counts {
  since: number;
  sessions: number;
  actions: number;
  asked: number;
  refused: number;
  unknownEnds: number;
  complete: boolean;
}

/** "Live" is the operator's recorded production deployment, including a successful rollback. */
function releaseStart(ledger: ReturnType<typeof openLedger>, agentId: string): number | null {
  const store = readA4Store(ledger);
  const project = store.listProjects().find(row => row.agent_id === agentId && row.stage !== "retired");
  if (!project?.deployed_release_id) return null;
  const { head, rows } = store.snapshot(project.project_id);
  if (!head.deployed_release_id || head.stage === "retired") return null;
  const latest = rows.a4_deployments.filter(row => row.environment === "production" && row.recorded_status === "succeeded"
    && (row.kind === "deploy" || row.kind === "rollback")).sort((a, b) => Number(b.ts) - Number(a.ts))[0];
  if (!latest || typeof latest.ts !== "number" || (latest.kind === "deploy" && latest.release_id !== head.deployed_release_id)) return null;
  return latest.ts;
}

export function countsSinceRelease(workspace: string, agentId: string, now = Date.now()): Counts | null {
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const since = releaseStart(ledger, agentId);
    if (since === null || since > now) return null;
    const { marks, problems } = workSnapshot(workspace);
    const runs = new Set<string>();
    const unknown = new Set<string>();
    let actions = 0, asked = 0, refused = 0;
    for (const mark of marks) {
      if (mark.agentId !== agentId || mark.ts < since || mark.ts > now) continue;
      if ((mark.by === "program" && !mark.controlOnly) || mark.kind === "session/open") runs.add(mark.session);
      if (mark.action) actions++;
      if (mark.asked) asked++;
      if (mark.refused) refused++;
      if (mark.unknownEnd) unknown.add(mark.unknownEnd);
    }
    const unsettled = ledger.db.prepare(`SELECT session_id, call_id, execution_id FROM action_executions
      WHERE state='outcome_unknown' AND agent_id=? AND created_ts BETWEEN ? AND ?`).all(agentId, since, now) as
      { session_id: string | null; call_id: string | null; execution_id: string }[];
    for (const row of unsettled) unknown.add(row.session_id && row.call_id ? JSON.stringify([row.session_id, row.call_id]) : row.execution_id);
    return { since, sessions: runs.size, actions, asked, refused, unknownEnds: unknown.size, complete: !problems.length };
  } finally { ledger.close(); }
}
