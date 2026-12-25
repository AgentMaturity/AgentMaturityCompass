import type { IncomingMessage, ServerResponse } from "node:http";
import { ownerAlive } from "../actions/actionJournal.js";
import { DEFAULT_ACTION_STALE_AFTER_MS } from "../actions/actionRecovery.js";
import { workSnapshot } from "../evidence/workSnapshot.js";
import { openLedger } from "../ledger/ledger.js";
import { DEFAULT_SESSION_LEASE_MS } from "../session/sessionOwnership.js";
import { NativeTaskDescriptors } from "../studio/nativeTaskDescriptors.js";
import { apiError, apiSuccess } from "./apiHelpers.js";

interface Helper { startedTs: number; id?: string; name?: string }
interface Task {
  agentId: string;
  state: "running" | "starting" | "idle" | "watched" | "released" | "unknown";
  startedTs: number | null;
  /** When its present answer began, or null. */
  sinceTs: number | null;
  mine: boolean;
  alive: boolean | "unknown";
  /** A chat of the pages. Without it, a terminal or another program started this run. */
  chat: boolean;
  /** The helpers that work for it now. */
  helpers: Helper[];
  /** Only for the person whose chat it is: its number, and whether it works without its page. */
  taskId?: string;
  detached?: true;
}
interface Action {
  agentId: string;
  toolName: string;
  actionClass: string;
  state: string;
  startedTs: number;
  heartbeatTs: number | null;
  alive: boolean | "unknown";
  /** A command that goes on while its AI does something else. */
  command: boolean;
  /** Only for the person whose chat started it. */
  taskId?: string;
}
type ActionRow = Omit<Action, "alive" | "command"> & { sessionId: string | null; callId: string | null; pid: number | null; host: string | null };

/** A chat that has no record so long after its question is not said to start. */
const START_MS = 5 * 60_000;

/** A command in the background is a step of its own with such a number (src/agent/nativeBackground.ts). */
const inBackground = (row: ActionRow): boolean => row.toolName === "bash" && row.callId?.startsWith("job-") === true;

export function runtimeNow(workspace: string, principalId?: string, now?: number): {
  generatedTs: number; tasks: Task[]; actions: Action[]; working: number; unknownEnds: number; complete: boolean
} {
  const { runs, watched, problems } = workSnapshot(workspace);
  const tasks: Task[] = [];
  const descriptors = new NativeTaskDescriptors(workspace).list().filter(task => !task.closed);
  const generatedTs = now ?? Date.now();
  const chats = new Map(descriptors.map(task => [task.sessionId, task]));
  const own = (chat: (typeof descriptors)[number] | undefined): Pick<Task, "taskId" | "detached"> => chat && chat.principalId === principalId
    ? { taskId: chat.taskId, ...(chat.detached ? { detached: true } : {}) } : {};
  const listed = new Map<string, Task>(), helpers: { id: string; of: string; row: Task; name: string }[] = [];
  for (const [id, run] of runs) {
    if (run.sealed) continue;
    const chat = chats.get(id);
    if (!chat && !run.turnOpen) continue;
    const { writer } = run;
    const age = generatedTs - run.updatedTs;
    const fresh = writer && age >= 0 && age < Math.min(DEFAULT_SESSION_LEASE_MS, writer.leaseMs);
    const stopped = writer && (writer.state === "released" || ownerAlive(writer.pid, writer.hostId) === false);
    const alive = stopped ? false : fresh && run.turnOpen ? true : "unknown";
    const row: Task = { agentId: run.agentId, mine: !!chat && chat.principalId === principalId, startedTs: chat?.createdAt ?? run.startedTs,
      sinceTs: run.turnOpen ? run.turnTs ?? null : null, chat: !!chat, helpers: [], ...own(chat),
      state: stopped ? "released" : alive === true ? "running" : run.turnOpen ? "unknown" : "idle", alive };
    if (run.helperOf && !chat) helpers.push({ id, of: run.helperOf, row, name: run.helperName ?? "" });
    else { listed.set(id, row); tasks.push(row); }
  }
  // A helper stands with the run that sent it out. Without that run in the list it stands alone.
  for (const { id, of, row, name } of helpers) {
    const sender = listed.get(of);
    if (!sender) tasks.push(row);
    else if (row.alive === true) sender.helpers.push({ startedTs: row.sinceTs ?? row.startedTs!, ...(sender.mine ? { id, name } : {}) });
  }
  for (const chat of descriptors) {
    if (chat.sessionId && runs.has(chat.sessionId)) continue;
    tasks.push({ agentId: chat.agentId, startedTs: chat.createdAt, sinceTs: chat.pendingTurn ? chat.updatedAt : null,
      state: !chat.pendingTurn ? chat.sessionId ? "unknown" : "idle" : generatedTs - chat.updatedAt < START_MS ? "starting" : "unknown",
      mine: chat.principalId === principalId, chat: true, helpers: [], ...own(chat), alive: "unknown" });
  }
  for (const agentId of watched) tasks.push({ agentId, state: "watched", startedTs: null, sinceTs: null, mine: false, chat: false, helpers: [], alive: "unknown" });

  // The journal's unsettled() omits the tool and class. Read its index without opening a recovery writer.
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const rows = ledger.db.prepare(`SELECT agent_id AS agentId, tool_name AS toolName, action_class AS actionClass,
      state, created_ts AS startedTs, heartbeat_ts AS heartbeatTs, session_id AS sessionId, call_id AS callId, owner_pid AS pid, owner_host AS host
      FROM action_executions
      WHERE state IN ('requested','authorized','started','outcome_unknown') ORDER BY created_ts`).all() as ActionRow[];
    const actions = rows.filter(row => row.state !== "outcome_unknown").map((row): Action => {
      const { sessionId, callId, pid, host, ...rest } = row, taskId = own(chats.get(sessionId)).taskId;
      const age = row.heartbeatTs === null ? NaN : generatedTs - row.heartbeatTs;
      return { ...rest, command: inBackground(row), ...(taskId ? { taskId } : {}),
        alive: ownerAlive(pid, host) === false ? false : age >= 0 && age < DEFAULT_ACTION_STALE_AFTER_MS ? true : "unknown" };
    });
    const working = tasks.reduce((sum, row) => sum + row.helpers.length + (row.alive === true || row.state === "starting" ? 1 : 0), 0)
      + actions.filter(row => row.command && row.alive === true).length;
    return { generatedTs, tasks, actions, working, unknownEnds: rows.length - actions.length, complete: problems.length === 0 };
  } finally { ledger.close(); }
}

/** One line for `amc status`. Words of a chat stay out of a terminal that others may see. */
export function workingNowLine(workspace: string): string {
  try {
    const { working, complete } = runtimeNow(workspace);
    return `Working now: ${working === 0 ? "nothing" : `${working} ${working === 1 ? "chat, helper or command" : "chats, helpers and commands"}`}${complete ? "" : ", and AMC could not read every record"}`;
  } catch { return "Working now: AMC could not check"; }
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
