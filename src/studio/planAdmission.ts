/**
 * What stops a signed plan (src/studio/nativeWorkflow.ts), in words that a person can act on. The page Schedules asks before
 * an owner signs, and Studio asks again before each question. The box "Keep working after I leave" has a switch of its own.
 */
import { activeUserRecord } from "../auth/authApi.js";
import { acceptUnknownOption, budgetForAgent, budgetUsageSnapshot, loadVerifiedBudgetsConfig } from "../budgets/budgets.js";
import { activeFreezeStatus } from "../drift/freezeEngine.js";
import { aiWords } from "../llm/aiFailures.js";
import { resolveSessionStoreBackend } from "../persistence/openSessionEventStore.js";
import { killSwitchDenial } from "../runtime/killSwitch.js";
import { monitorPinStatus } from "../trust/monitorPin.js";
import { verifyTrustConfigSignature } from "../trust/trustConfig.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { isPersonOnlyProvider, NativeTaskServiceError } from "./nativeTaskTypes.js";
import { assertMonth } from "./personMonth.js";

export interface PlanAsk { readonly ownerUserId: string; readonly agentId: string; readonly provider: string }

/** The first reason why no plan starts in this workspace, whoever signed it, or null. */
export function plansOff(workspace: string, unfencedCommands: boolean): string | null {
  if (process.env.AMC_NO_SIGN === "1") return "AMC runs without signatures, so it cannot keep a record of a plan.";
  if (unfencedCommands) return "Commands run without a fence here. AMC starts nothing by itself in such a workspace.";
  if (resolveSessionStoreBackend(workspace) !== "sqlite") return "This workspace keeps one record at a time. Plans need the usual store.";
  if (!verifyTrustConfigSignature(workspace).valid) return "The signature of the trust settings does not fit. An owner has to look at it.";
  // Without this check the record of each answer stays unconfirmed. AMC counts that as a failure and would stop the plan after three paid answers.
  if (!monitorPinStatus(workspace).pinned)
    return "AMC cannot check the record of an answer yet, because nobody confirmed the key of this workspace. In a terminal in this folder, type amc trust pin-monitor.";
  return null;
}

/** Why this plan may not ask now, or null. Read again before each question: an owner can stop the work at any time. */
export function planRefusal(workspace: string, unfencedCommands: boolean, { ownerUserId, agentId, provider }: PlanAsk): string | null {
  const off = plansOff(workspace, unfencedCommands);
  if (off) return off;
  if (isPersonOnlyProvider(provider)) return "This AI answers only while you are here. Choose an AI with a key, or one on this computer.";
  const owner = activeUserRecord(workspace, ownerUserId);
  if (!owner?.roles.includes("OWNER") || owner.roles.includes("AGENT")) return "The person who signed this plan is not an owner here now. Another owner can sign it again.";
  if (killSwitchDenial(workspace, { kind: "model", agentId, providerId: provider })) return "Work is stopped here. An owner can open it again.";
  if (activeFreezeStatus(workspace, agentId).active) return `Work under the name ${agentId} is stopped. An owner can open it again on the page Agents.`;
  return null;
}

/** The limit in dollars that the person who signed the plan has for a month, when nothing is left of it, or null. */
export function planMonth(workspace: string, principal: string, provider: string): string | null {
  try { assertMonth(workspace, browserPerson(principal), provider); return null; }
  catch (error) { if (error instanceof NativeTaskServiceError) return error.message; throw error; }
}

/** A limit that is used up already. The question waits, and AMC does not count it as a run that failed. */
export function planLimit(workspace: string, agentId: string): string | null {
  const budget = budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId);
  if (!budget) return "This workspace has no signed limit for chats. An owner can set one in House rules.";
  const { daily, minute } = budgetUsageSnapshot(workspace, agentId, Date.now(), { trust: workspaceSelfTrust(workspace), ...acceptUnknownOption(budget) });
  if (daily.llmRequests >= budget.daily.maxLlmRequests || daily.llmTokens >= budget.daily.maxLlmTokens) return aiWords({ code: "DAY_LIMIT" }, false);
  if (minute.llmRequests >= budget.perMinute.maxLlmRequests || minute.llmTokens >= budget.perMinute.maxLlmTokens) return "This minute reached its limit. AMC asks a little later.";
  return null;
}
