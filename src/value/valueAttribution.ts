import { sha256Hex } from "../utils/hash.js";
import type { ValueContract } from "./valueContracts.js";
import type { ValueEvent } from "./valueEventSchema.js";

export interface AttributionEntry {
  agentIdHash: string;
  share: number;
  runIds: string[];
  evidenceRefs: string[];
}

export interface AttributionResult {
  kpiId: string;
  window: {
    startTs: number;
    endTs: number;
  };
  status: "OK" | "INSUFFICIENT_EVIDENCE";
  attributedTo: AttributionEntry[];
  reasons: string[];
}

function normalizeShares(rows: AttributionEntry[]): AttributionEntry[] {
  const total = rows.reduce((sum, row) => sum + row.share, 0);
  if (total <= 0) {
    return rows;
  }
  return rows.map((row) => ({
    ...row,
    share: Number((row.share / total).toFixed(6))
  }));
}

function hashAgentId(agentId: string): string {
  return sha256Hex(agentId).slice(0, 16);
}

const UNKNOWN_AGENT = "unknown";

/** A run id reads "agent:run#time" and a correlation id reads "agent@detail". Both can leave the agent out. */
function agentNamedIn(id: string, separator: ":" | "@"): string[] {
  const end = id.indexOf(separator);
  return end > 0 ? [id.slice(0, end)] : [];
}

/**
 * Every agent that an event names, with that agent's own runs. Correlation ids count only when no run names an agent.
 * A run that names nobody belongs to the only named agent. With several agents, or none, nobody knows whose it is.
 */
function runsByAgent({ evidenceRefs }: ValueEvent): Map<string, string[]> {
  const runIds = evidenceRefs.runIds ?? [];
  const inRuns = runIds.flatMap((id) => agentNamedIn(id, ":"));
  const inCorrelations = (evidenceRefs.correlationIds ?? []).flatMap((id) => agentNamedIn(id, "@"));
  const named = [...new Set(inRuns.length > 0 ? inRuns : inCorrelations)];
  const otherwise = named.length === 1 ? named[0]! : UNKNOWN_AGENT;
  const runs = new Map<string, string[]>((named.length > 0 ? named : [UNKNOWN_AGENT]).map((agent) => [agent, []]));
  for (const id of runIds) {
    const agent = agentNamedIn(id, ":")[0] ?? otherwise;
    runs.set(agent, [...(runs.get(agent) ?? []), id]);
  }
  return runs;
}

/** The time at the end of a run id, or 0 when the id has none. */
function runTime(runId: string): number {
  const time = Number(runId.split("#").at(-1));
  return Number.isFinite(time) ? time : 0;
}

/** An event counts in full for a run shortly before it. Without such a run it counts half, because the link is weaker. */
function lastTouch(eventTs: number, runIds: string[], windowMs: number): { weight: number; reason?: string } {
  const times = runIds.map(runTime).filter((time) => time > 0);
  if (times.some((time) => time <= eventTs && eventTs - time <= windowMs)) {
    return { weight: 1 };
  }
  // A run after the event cannot have caused it.
  const later = times.some((time) => time > eventTs);
  return { weight: 0.5, reason: later ? "some runs are dated after their event" : "some events lacked fresh run correlation" };
}

export function attributeValue(params: {
  contract: ValueContract;
  kpiId: string;
  events: ValueEvent[];
  startTs: number;
  endTs: number;
}): AttributionResult {
  const method = params.contract.valueContract.constraints.attributionMethod;
  const attributionWindowMs = params.contract.valueContract.constraints.attributionWindowHours * 60 * 60 * 1000;
  const scoped = params.events.filter((event) => event.kpiId === params.kpiId && event.ts >= params.startTs && event.ts <= params.endTs);
  if (scoped.length === 0) {
    return {
      kpiId: params.kpiId,
      window: {
        startTs: params.startTs,
        endTs: params.endTs
      },
      status: "INSUFFICIENT_EVIDENCE",
      attributedTo: [],
      reasons: ["no kpi events in window"]
    };
  }

  const rows = new Map<string, AttributionEntry>();
  const reasons: string[] = [];

  for (const event of scoped) {
    const refs = [...(event.evidenceRefs.eventHashes ?? []), ...(event.evidenceRefs.receiptIds ?? [])];
    const agents = runsByAgent(event);
    for (const [agent, runIds] of agents) {
      let share: number;
      if (method === "LAST_TOUCH") {
        const touch = lastTouch(event.ts, runIds, attributionWindowMs);
        // The event counts once, so the agents that it names share it evenly.
        share = touch.weight / agents.size;
        if (touch.reason) {
          reasons.push(touch.reason);
        }
      } else {
        share = Math.max(1, runIds.length);
        if (runIds.length === 0) {
          reasons.push("events missing run correlation IDs");
        }
      }
      const agentIdHash = hashAgentId(agent);
      const row = rows.get(agentIdHash) ?? { agentIdHash, share: 0, runIds: [], evidenceRefs: [] };
      rows.set(agentIdHash, {
        agentIdHash,
        share: row.share + share,
        runIds: [...new Set([...row.runIds, ...runIds])],
        evidenceRefs: [...new Set([...row.evidenceRefs, ...refs])]
      });
    }
  }

  const attributedTo = normalizeShares([...rows.values()].sort((a, b) => a.agentIdHash.localeCompare(b.agentIdHash)));
  const insufficient = attributedTo.length === 0 || attributedTo.every((row) => row.agentIdHash === hashAgentId(UNKNOWN_AGENT));

  return {
    kpiId: params.kpiId,
    window: {
      startTs: params.startTs,
      endTs: params.endTs
    },
    status: insufficient ? "INSUFFICIENT_EVIDENCE" : "OK",
    attributedTo,
    reasons: insufficient ? ["missing usable correlation IDs"] : [...new Set(reasons)]
  };
}
