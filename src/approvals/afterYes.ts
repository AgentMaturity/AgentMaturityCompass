import { existsSync } from "node:fs";
import type { ActionClass } from "../types.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { actionPolicyOutcomes } from "../tools/guards/actionPolicyGuard.js";
import type { ApprovalRequestRecord } from "./approvalSchemas.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";

export type AfterYes = "runs" | "simulated" | "refused" | "unknown" | "next_step";
type Call = Pick<ApprovalRequestRecord, "intentId" | "effectiveMode" | "actionClass" | "agentId">;
type Forecast = (call: Call) => AfterYes | undefined;
type Outcome = { actionClass: ActionClass; afterYes: AfterYes };
type Rules = { governorOutcomes(workspace: string, agentId: string): { outcomes: readonly Outcome[] } };

/** One read per agent per response. A build without the rules module uses the verdict of the governor directly. */
export async function afterYesFor(workspace: string): Promise<Forecast> {
  const modulePath = "../governor/yesOutcomes.js";
  const rules: Rules | null | undefined = await import(modulePath).catch(() => {
    // A failed rules module must never be treated as permission to run.
    return existsSync(new URL(modulePath, import.meta.url)) || existsSync(new URL("../governor/yesOutcomes.ts", import.meta.url)) ? null : undefined;
  });
  const cache = new Map<string, readonly Outcome[]>();
  const stops = new Map<string, readonly string[] | null>();
  return call => {
    const native = call.intentId.startsWith("apr_");
    if (!native && !/^(hook-|intent_)/.test(call.intentId)) return undefined;
    const { agentId } = call;
    if (!stops.has(agentId)) {
      try { stops.set(agentId, activeFreezeStatus(workspace, agentId).actionClasses); } catch { stops.set(agentId, null); }
    }
    const stopped = stops.get(agentId);
    if (!stopped) return "unknown";
    const simulated = call.effectiveMode === "SIMULATE";
    // A stop refuses native and hook calls in either mode. ToolHub still runs a simulation under it.
    if (stopped.includes(call.actionClass) && !(simulated && call.intentId.startsWith("intent_"))) return "refused";
    if (simulated) return "simulated";
    if (!native) return "next_step";
    if (rules === null) return "unknown";
    if (!cache.has(agentId)) {
      try {
        const rows = rules ? rules.governorOutcomes(workspace, agentId).outcomes :
          actionPolicyOutcomes(workspace, agentId, ACTION_CLASSES).map(({ actionClass, outcome }): Outcome => ({
            actionClass, afterYes: outcome === "blocked" ? "refused" : outcome === "dry run" ? "simulated"
              : outcome === "runs" || outcome === "asks a person" ? "runs" : "unknown"
          }));
        cache.set(agentId, rows);
      } catch { cache.set(agentId, []); }
    }
    return cache.get(agentId)?.find(row => row.actionClass === call.actionClass)?.afterYes ?? "unknown";
  };
}
