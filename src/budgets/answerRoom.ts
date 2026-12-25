/** What the signed numbers of a folder say about one answer, before a question is asked. Admission checks every request again. */
import { budgetForAgent, loadVerifiedBudgetsConfig, type BudgetsConfig } from "./budgets.js";

type Budget = BudgetsConfig["budgets"]["perAgent"][string];

function budgetHere(workspace: string, agentId: string): Budget | null {
  // Without numbers that AMC can check, admission refuses the question itself and says why.
  try { return budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId); } catch { return null; }
}

/** The signed prices that count today for this agent and model, or null in a folder without a limit in dollars. */
function prices(budget: Budget | null, model: string) {
  if (budget === null || budget.daily.maxCostUsd === null) return null;
  return (budget.nativeUsdBounds ?? []).filter(bound => bound.model === model && Date.parse(bound.expiresAt) > Date.now());
}

/** Is there a signed limit in dollars for this agent? Then AMC asks only for what the signed prices cover. */
export const limitInDollars = (workspace: string, agentId: string): boolean => (budgetHere(workspace, agentId)?.daily.maxCostUsd ?? null) !== null;

/** Every question holds its whole room until the answer is there, and four chats can work at the same time. */
const ANSWERS_AT_ONCE = 4;

/**
 * The most tokens this folder leaves for one answer. A signed price names its longest answer. The tokens of a minute
 * count only above `usual`: a small number there makes no answer shorter than it was.
 */
export function roomInFolder(workspace: string, agentId: string, ai: { readonly provider: string; readonly model: string }, usual: number): number {
  const budget = budgetHere(workspace, agentId);
  if (budget === null) return Infinity;
  const priced = prices(budget, ai.model)?.filter(bound => bound.providerId === ai.provider).map(bound => bound.maxOutputTokens) ?? [];
  return Math.min(Math.max(usual, Math.floor(budget.perMinute.maxLlmTokens / ANSWERS_AT_ONCE)), ...priced);
}

/** The models whose signed price in this folder names only OpenAI's older way. A new chat with one of them stays with it. */
export function pricedOlderWay(workspace: string, agentId: string): string[] {
  const budget = budgetHere(workspace, agentId);
  if (budget === null || budget.daily.maxCostUsd === null) return [];
  const here = [...new Set((budget.nativeUsdBounds ?? []).map(bound => bound.model))];
  return here.filter(model => {
    const ways = prices(budget, model)?.map(bound => bound.providerId) ?? [];
    return ways.includes("openai") && !ways.includes("openai-responses");
  });
}
