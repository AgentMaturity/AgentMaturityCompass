/**
 * The numbers a new folder starts with. A long task meets no wall in them, and what a person has to allow still needs that
 * yes. `defaultBudgets` stays the careful set: rule packs, operating profiles and signed plans are built on it.
 */
import { isDeepStrictEqual } from "node:util";
import { defaultBudgets, type BudgetsConfig } from "./budgets.js";

export type AgentNumbers = BudgetsConfig["budgets"]["perAgent"][string];

// A step of a long chat sends 50,000 to 150,000 tokens, so 200 steps are about 20 million: a day holds five such tasks.
export function startingBudgets(agentId = "default"): BudgetsConfig {
  const config = defaultBudgets(agentId), first = config.budgets.perAgent[agentId]!;
  return { budgets: { ...config.budgets, perAgent: { [agentId]: { ...first,
    daily: { ...first.daily, maxLlmRequests: 5_000, maxLlmTokens: 100_000_000,
      maxToolExecutes: { ...first.daily.maxToolExecutes, WRITE_LOW: 1_000, WRITE_HIGH: 300, NETWORK_EXTERNAL: 200 } },
    perMinute: { maxLlmRequests: 120, maxLlmTokens: 10_000_000 } } } } };
}

/** Accepting an unknown use is an answer of an owner and no limit, so it does not count as a changed number. */
const numbersOf = ({ acceptUnknownUsageBefore: _accepted, ...numbers }: AgentNumbers): object => numbers;
/** Whether every agent in this file has exactly the numbers that AMC itself writes for it. */
export const holdsNumbersOf = (config: BudgetsConfig, first: (id: string) => BudgetsConfig): boolean => {
  const agents = Object.entries(config.budgets.perAgent);
  return agents.length > 0 && agents.every(([id, entry]) => isDeepStrictEqual(numbersOf(entry), numbersOf(first(id).budgets.perAgent[id]!)));
};
/** True only while nobody changed one of the small numbers AMC wrote first. */
export const stillFirstNumbers = (config: BudgetsConfig): boolean => holdsNumbersOf(config, defaultBudgets);
