/** How long until the next request fits into the signed numbers for one minute. Admission has the last word after the wait. */
import type { LlmFailure } from "../llm/llmFailure.js";
import type { SessionService } from "../session/sessionService.js";
import { workspaceSelfTrust } from "../trust/trustContext.js";
import { acceptUnknownOption, budgetForAgent, loadVerifiedBudgetsConfig } from "./budgets.js";
import { budgetSessionAgent, projectBudgetUsage, readBudgetEvents } from "./nativeBudgetUsage.js";

const MINUTE = 60_000;
/** Other chats can take the room again. After so many waits for one request the refusal stands. */
export const MOST_MINUTE_WAITS = 10;

/** AMC's own refusal for the last minute (nativeBudgetAdmission.ts), and no answer of a company. */
export const refusedForTheMinute = ({ code, message }: LlmFailure): boolean =>
  code === "AMC_NATIVE_BUDGET_REFUSED" && /^native model (request|token) budget exhausted: .* in the last minute/.test(message);

/** Milliseconds to wait, or null when waiting does not help: the day is used up too, or the number is zero. */
export function minuteWait({ workspace, sessionId }: Pick<SessionService, "workspace" | "sessionId">, now = Date.now()): number | null {
  try {
    const rows = readBudgetEvents(workspace, undefined, { trust: workspaceSelfTrust(workspace) });
    const agentId = budgetSessionAgent(rows, sessionId), budget = budgetForAgent(loadVerifiedBudgetsConfig(workspace), agentId);
    if (!budget) return null;
    const { daily, perMinute, unknownTokenUsage } = budget;
    const usageAt = (at: number) => projectBudgetUsage(rows, agentId, at, acceptUnknownOption(budget));
    const today = usageAt(now).daily;
    if (today.llmRequests >= daily.maxLlmRequests || today.llmTokens >= daily.maxLlmTokens
      || (unknownTokenUsage !== "ALLOW_WITH_WARNING" && today.blockingUnknownLlmTokenRequests > 0)) return null;
    const fits = (after: number): boolean => {
      const { minute } = usageAt(now + after);
      return minute.llmRequests < perMinute.maxLlmRequests && minute.llmTokens < perMinute.maxLlmTokens;
    };
    let short = 0, long = MINUTE + 1000;
    if (!fits(long)) return null;
    while (long - short > 250) {
      const middle = Math.floor((short + long) / 2);
      if (fits(middle)) long = middle; else short = middle;
    }
    return long;
  } catch { return null; } // evidence or numbers that AMC cannot check: the refusal stands and says so
}
