import { localDayStart } from "../budgets/nativeBudgetUsage.js";
import { workSnapshot } from "./workSnapshot.js";

interface AgentDay {
  agentId: string;
  spans: { from: number; to: number; kind: "chat" | "observed" }[];
  changes: number;
  asked: number;
  refused: number;
  lastSeenTs: number;
}
interface Today {
  agents: AgentDay[];
  last: { ts: number; agentId: string; what: string; by: string }[];
  complete: boolean;
  problems: ReturnType<typeof workSnapshot>["problems"];
}

const words = new Map<string, string>([
  ["session/open", "Chat opened"], ["session/close", "Chat closed"], ["session/release", "Chat paused"],
  ["turn/start", "Work started"], ["turn/end", "Work ended"], ["turn/seal", "Work recorded"],
  ["step/start", "Step started"], ["step/end", "Step finished"], ["user/message", "Message recorded"],
  ["request/header", "Question prepared"], ["request/response", "Answer recorded"], ["request/failure", "Request failed"],
  ["llm_request", "Question sent"], ["llm_response", "Answer recorded"], ["tool/call", "Tool requested"],
  ["tool/result", "Tool result recorded"], ["tool_result", "Tool result recorded"],
  ["approval/request", "Approval requested"], ["approval/answer", "Decision recorded"],
  ["session/heartbeat", "Chat checked in"]
]);

/** One counted answer for each start time: Home asks for today and for the time since the last visit. */
const STARTS = 8;
const previous = new WeakMap<ReturnType<typeof workSnapshot>, Map<number, { until: number; data: Today }>>();

export function today(workspace: string, since = localDayStart(Date.now()), now = Date.now()): Today {
  const snapshot = workSnapshot(workspace);
  const { marks, runs, problems } = snapshot;
  const kept = previous.get(snapshot) ?? new Map<number, { until: number; data: Today }>();
  const cached = kept.get(since);
  if (cached && cached.until <= now) return cached.data;
  const agents = new Map<string, AgentDay>();
  const spans = new Map<string, AgentDay["spans"][number]>();
  const last: Today["last"] = [];
  for (const mark of marks) {
    const { ts, agentId, session } = mark;
    if (ts < since || ts > now) continue;
    const row: AgentDay = agents.get(agentId) ?? { agentId, spans: [], changes: 0, asked: 0, refused: 0, lastSeenTs: ts };
    row.lastSeenTs = ts;
    row.changes += Number(!!mark.change);
    row.asked += Number(!!mark.asked);
    row.refused += Number(!!mark.refused);
    agents.set(agentId, row);
    const key = JSON.stringify([agentId, session]);
    const span = spans.get(key);
    if (span) span.to = ts;
    else {
      const run = runs.get(session);
      const next = { from: Math.min(ts, Math.max(since, run?.startedTs ?? ts)), to: ts, kind: run ? "chat" as const : "observed" as const };
      spans.set(key, next);
      row.spans.push(next);
    }
    last.push({ ts, agentId, what: words.get(mark.kind) ?? "Record added", by: mark.by });
    if (last.length > 7) last.shift();
  }
  const data = { agents: [...agents.values()], last: last.reverse(), complete: problems.length === 0, problems };
  if ((marks.at(-1)?.ts ?? 0) <= now) {
    if (kept.size >= STARTS) kept.delete(kept.keys().next().value!);
    previous.set(snapshot, kept.set(since, { until: now, data }));
  }
  return data;
}
