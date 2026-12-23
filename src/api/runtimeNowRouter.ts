import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerAlive } from "../actions/actionJournal.js";
import { workSnapshot } from "../evidence/workSnapshot.js";
import { openLedger } from "../ledger/ledger.js";
import { DEFAULT_SESSION_LEASE_MS } from "../session/sessionOwnership.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { apiError, apiSuccess } from "./apiHelpers.js";

interface Task {
  agentId: string;
  state: "running" | "starting" | "idle" | "watched" | "released" | "unknown";
  startedTs: number | null;
  mine: boolean;
  alive: boolean | "unknown";
}
interface Action {
  agentId: string;
  toolName: string;
  actionClass: string;
  state: string;
  startedTs: number;
  heartbeatTs: number | null;
}

export function runtimeNow(workspace: string, principalId?: string, now?: number): {
  generatedTs: number; tasks: Task[]; actions: Action[]; unknownEnds: number; complete: boolean
} {
  const { runs, watched, problems } = workSnapshot(workspace);
  const tasks: Task[] = [];
  const descriptors = new NativeTaskDescriptors(workspace).list().filter(task => !task.closed);
  const generatedTs = now ?? Date.now();
  const chats = new Map(descriptors.map(task => [task.sessionId, task]));
  for (const [id, run] of runs) {
    if (run.sealed) continue;
    const chat = chats.get(id);
    if (!chat && !run.turnOpen) continue;
    const { writer } = run;
    const age = generatedTs - run.updatedTs;
    const fresh = writer && age >= 0 && age < Math.min(DEFAULT_SESSION_LEASE_MS, writer.leaseMs);
    const stopped = writer && (writer.state === "released" || ownerAlive(writer.pid, writer.hostId) === false);
    const alive = stopped ? false : fresh && run.turnOpen ? true : "unknown";
    tasks.push({ agentId: run.agentId, mine: !!chat && chat.principalId === principalId, startedTs: chat?.createdAt ?? run.startedTs,
      state: stopped ? "released" : alive === true ? "running" : run.turnOpen ? "unknown" : "idle", alive });
  }
  for (const chat of descriptors) {
    if (chat.sessionId && runs.has(chat.sessionId)) continue;
    tasks.push({ agentId: chat.agentId, state: chat.pendingTurn ? "starting" : "unknown", startedTs: chat.createdAt,
      mine: chat.principalId === principalId, alive: "unknown" });
  }
  for (const agentId of watched) tasks.push({ agentId, state: "watched", startedTs: null, mine: false, alive: "unknown" });

  // The journal's unsettled() omits the tool and class. Read its index without opening a recovery writer.
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare(`SELECT agent_id AS agentId, tool_name AS toolName, action_class AS actionClass,
      state, created_ts AS startedTs, heartbeat_ts AS heartbeatTs FROM action_executions
      WHERE state IN ('requested','authorized','started','outcome_unknown') ORDER BY created_ts`).all() as Action[];
    const actions = rows.filter(row => row.state !== "outcome_unknown");
    return { generatedTs, tasks, actions, unknownEnds: rows.length - actions.length, complete: problems.length === 0 };
  } finally { ledger.close(); }
}

export async function handleRuntimeNowRoute(pathname: string, method: string, req: IncomingMessage, res: ServerResponse,
  workspace: string, principalId?: string): Promise<boolean> {
  if (method !== "GET" || pathname !== "/api/v1/runtime/now") return false;
  if (new URL(req.url ?? "/", "http://localhost").search) apiError(res, 400, "Remove the extra options.", "INVALID_NOW_QUERY");
  else {
    try { apiSuccess(res, runtimeNow(workspace, principalId)); }
    catch { apiError(res, 503, "AMC could not check what is running. Try again.", "RUNTIME_UNAVAILABLE"); }
  }
  return true;
}
