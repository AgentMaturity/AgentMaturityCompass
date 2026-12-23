import { existsSync } from "node:fs";
import type { ActionClass } from "../types.js";
import { actionPolicyOutcomes } from "../tools/guards/actionPolicyGuard.js";
import type { ApprovalRequestRecord } from "./approvalSchemas.js";
import { ACTION_CLASSES } from "../governor/actionCatalog.js";

export type AfterYes = "runs" | "simulated" | "refused" | "unknown" | "next_step";
type Call = Pick<ApprovalRequestRecord, "intentId" | "effectiveMode" | "actionClass" | "agentId">;
type Forecast = (call: Call) => AfterYes | undefined;
type Outcome = { actionClass: ActionClass; afterYes: AfterYes };
type Rules = { governorOutcomes(workspace: string, agentId: string): { outcomes: readonly Outcome[] } };

/** One governor read per agent per response. Older workspaces built before the rules module use the original endpoint's verdict. */
export async function afterYesFor(workspace: string): Promise<Forecast> {
  const modulePath = "../governor/yesOutcomes.js";
  const rules: Rules | null | undefined = await import(modulePath).catch(() => {
    // A failed rules module must never be treated as permission to run.
    return existsSync(new URL(modulePath, import.meta.url)) || existsSync(new URL("../governor/yesOutcomes.ts", import.meta.url)) ? null : undefined;
  });
  const cache = new Map<string, readonly Outcome[]>();
  return call => {
    const native = call.intentId.startsWith("apr_");
    if (!native && !/^(hook-|intent_)/.test(call.intentId)) return undefined;
    if (call.effectiveMode === "SIMULATE") return "simulated";
    if (!native) return "next_step";
    if (rules === null) return "unknown";
    const { agentId } = call;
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
