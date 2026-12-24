/**
 * Everything AMC does by itself, beside the questions of scheduleDesk.ts: the five plans that Studio looks at each minute,
 * the tests by plan of nightPlans.ts, and the online tests that a worker in a terminal runs. Reading changes nothing. A plan
 * whose file does not read, or whose signature does not fit, stands in the list as damaged.
 */
import { assuranceSchedulerEnableForApiAsync } from "../assurance/assuranceControlPlane.js";
import { loadAssuranceSchedulerState, verifyAssuranceSchedulerSignature } from "../assurance/assurancePolicyStore.js";
import { loadAuditSchedulerState, verifyAuditSchedulerSignature } from "../audit/auditPolicyStore.js";
import { auditSchedulerSetEnabledAsync } from "../audit/auditScheduler.js";
import { listOnlineSchedules } from "../eval/onlineProjectionSchedule.js";
import { loadAgentConfig } from "../fleet/registry.js";
import { forecastSchedulerSetEnabledForApiForAuthority } from "../forecast/forecastApi.js";
import { loadForecastSchedulerState, verifyForecastSchedulerSignature } from "../forecast/forecastStore.js";
import { nightLast, nightWaits, nextNight } from "../loop/nightRun.js";
import { readNightPlans } from "../loop/nightPlans.js";
import { promptSchedulerSetEnabledForApiAsync } from "../prompt/promptPackApi.js";
import { loadPromptSchedulerState, verifyPromptSchedulerStateSignature } from "../prompt/promptPolicyStore.js";
import { pathExists } from "../utils/fs.js";
import { valueSchedulerSetEnabledForApiAsync } from "../value/valueApi.js";
import { loadValueSchedulerState, verifyValueSchedulerSignature } from "../value/valueStore.js";

interface Times { readonly last: number | null; readonly next: number | null }
interface StudioPlan {
  read(workspace: string): Times & { readonly enabled: boolean; readonly lastOutcome: { readonly status: string; readonly reason: string } };
  /** An absent file counts as not signed yet, not as damaged: AMC then uses its start values. */
  signed(workspace: string): { readonly valid: boolean; readonly path?: string; readonly signatureExists: boolean };
  set(workspace: string, enabled: boolean, beforePublish: () => void): Promise<unknown>;
}

export const STUDIO_PLANS = {
  forecast: { read: workspace => { const { lastRefreshTs: last, nextRefreshTs: next, ...state } = loadForecastSchedulerState(workspace); return { ...state, last, next }; },
    signed: verifyForecastSchedulerSignature, set: (workspace, enabled, beforePublish) => forecastSchedulerSetEnabledForApiForAuthority({ workspace, enabled }, beforePublish) },
  prompt: { read: workspace => { const { lastRefreshTs: last, nextRefreshTs: next, ...state } = loadPromptSchedulerState(workspace); return { ...state, last, next }; },
    signed: verifyPromptSchedulerStateSignature, set: (workspace, enabled, beforePublish) => promptSchedulerSetEnabledForApiAsync({ workspace, enabled }, { beforePublish }) },
  assurance: { read: workspace => { const { lastRunTs: last, nextRunTs: next, ...state } = loadAssuranceSchedulerState(workspace); return { ...state, last, next }; },
    signed: verifyAssuranceSchedulerSignature, set: (workspace, enabled, beforePublish) => assuranceSchedulerEnableForApiAsync({ workspace, enabled }, { beforePublish }) },
  audit: { read: workspace => { const { lastRefreshTs: last, nextRefreshTs: next, ...state } = loadAuditSchedulerState(workspace); return { ...state, last, next }; },
    signed: verifyAuditSchedulerSignature, set: (workspace, enabled, beforePublish) => auditSchedulerSetEnabledAsync({ workspace, enabled }, { beforePublish }) },
  value: { read: workspace => { const { lastSnapshotTs: last, nextSnapshotTs: next, ...state } = loadValueSchedulerState(workspace); return { ...state, last, next }; },
    signed: verifyValueSchedulerSignature, set: (workspace, enabled, beforePublish) => valueSchedulerSetEnabledForApiAsync({ workspace, enabled }, { beforePublish }) }
} satisfies Record<string, StudioPlan>;
type StudioPlanId = keyof typeof STUDIO_PLANS;
export const STUDIO_PLAN_IDS = Object.keys(STUDIO_PLANS) as [StudioPlanId, ...StudioPlanId[]];

interface OwnPlan extends Times {
  readonly id: string; readonly state: "on" | "paused" | "over" | "damaged";
  /** How the last run ended, in AMC's own word, and what it said about it. */
  readonly result: string | null; readonly words: string;
}

function studioPlan(workspace: string, id: StudioPlanId): OwnPlan {
  const plan: StudioPlan = STUDIO_PLANS[id];
  try {
    const { path, valid, signatureExists } = plan.signed(workspace), { enabled, last, next, lastOutcome } = plan.read(workspace);
    if (!valid && (signatureExists || path === undefined || pathExists(path))) throw new Error("signature");
    return { id, state: enabled ? "on" : "paused", last, next: enabled ? next : null, result: last === null ? null : lastOutcome.status, words: last === null ? "" : lastOutcome.reason };
  } catch { return { id, state: "damaged", last: null, next: null, result: null, words: "" }; }
}

/** What people call the agent. Its inner name where its file does not read. */
function nameOf(workspace: string, agentId: string): string {
  try { return loadAgentConfig(workspace, agentId).agentName; } catch { return agentId; }
}

export function allPlans(workspace: string) {
  const night = readNightPlans(workspace);
  return {
    studio: STUDIO_PLAN_IDS.map(id => studioPlan(workspace, id)),
    /** `seen` is the fingerprint of the signed list of tests by plan. */
    tests: { damaged: night.damaged, seen: night.seen, plans: night.plans.map(plan => {
      const last = nightLast(workspace, plan);
      return { agentId: plan.agentId, name: nameOf(workspace, plan.agentId), on: plan.on, last, next: plan.on ? nextNight(plan, last ?? undefined) : null, waits: plan.on ? nightWaits(workspace, plan) : null };
    }) },
    online: listOnlineSchedules(workspace).map(({ id, state, lastMs, nextMs }): OwnPlan => ({ id, last: lastMs, next: nextMs, words: state === "retry-exhausted" ? "It got no result several times in a row." : "", result: null,
      state: state === null ? "damaged" : state === "running" ? "on" : state === "paused" ? "paused" : "over" }))
  };
}
