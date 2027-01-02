import { statSync } from "node:fs";
import { budgetsPath, budgetsSigPath, fleetBudgetStatuses, type evaluateBudgetStatus } from "../budgets/budgets.js";
import { localDayStart } from "../budgets/nativeBudgetUsage.js";
import { storeKey } from "../evidence/sessionAudit.js";
import { readDisplayEvents } from "../budgets/displayEvents.js";
import type { EvidenceEvent } from "../types.js";

type Status = ReturnType<typeof evaluateBudgetStatus>;
interface Snapshot { at: number; policy: string; stamp: string; latestTs: number; statuses: Map<string, Status> }
const cache = new Map<string, Snapshot>();

/** For display only. Never carry a snapshot over local midnight, a clock reversal or a policy edit. */
export function limitSnapshot(workspace: string, agents: readonly string[], now: number, verifiedRows?: readonly EvidenceEvent[]): Snapshot {
  const policy = localDayStart(now) + ":" + [budgetsPath(workspace), budgetsSigPath(workspace)].map(path => {
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat ? [stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(":") : "-";
  }).join("|");
  const stamp = storeKey(workspace);
  const prior = cache.get(workspace);
  if (prior && prior.stamp === stamp && prior.policy === policy && prior.at <= now && prior.at >= localDayStart(now)
    && agents.every(id => prior.statuses.has(id))) {
    if (now - prior.at < 60_000) return prior;
    // Without future records or any activity still in the sliding minute, these counts stay exact until midnight.
    if (prior.latestTs <= prior.at && agents.every(id => {
      const minute = prior.statuses.get(id)!.usage.minute;
      return !Object.values(minute).some(value => typeof value === "number" && value !== 0);
    })) return { ...prior, at: now };
  }
  const rows = verifiedRows ?? readDisplayEvents(workspace);
  const snapshot = { at: now, policy, stamp, ...fleetBudgetStatuses(workspace, agents, now, rows) };
  if (cache.size >= 16) cache.delete(cache.keys().next().value!);
  cache.set(workspace, snapshot);
  return snapshot;
}
