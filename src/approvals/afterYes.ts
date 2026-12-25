import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { governorOutcomes, type KindOutcome } from "../governor/yesOutcomes.js";
import type { AfterYes as KindAfterYes } from "../tools/guards/actionPolicyGuard.js";
import type { ApprovalRequestRecord } from "./approvalSchemas.js";

export type AfterYes = KindAfterYes | "next_step";
type Call = Pick<ApprovalRequestRecord, "intentId" | "effectiveMode" | "actionClass" | "agentId">;
type Forecast = (call: Call) => AfterYes | undefined;

/** ToolHub alone may simulate a stopped call. */
export function stoppedCall(call: Call, stops: readonly string[]): boolean {
  return stops.includes(call.actionClass) && !(call.effectiveMode === "SIMULATE" && call.intentId.startsWith("intent_"));
}

/** For the list of open requests: one read of the rules per agent per response. One request alone gets the full answer (approvalOutcome.ts). */
export function afterYesFor(workspace: string): Forecast {
  const cache = new Map<string, readonly KindOutcome[]>();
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
    if (stoppedCall(call, stopped)) return "refused";
    if (call.effectiveMode === "SIMULATE") return "simulated";
    if (!native) return "next_step";
    if (!cache.has(agentId)) {
      try { cache.set(agentId, governorOutcomes(workspace, agentId).outcomes); } catch { cache.set(agentId, []); }
    }
    return cache.get(agentId)?.find(row => row.actionClass === call.actionClass)?.afterYes ?? "unknown";
  };
}
