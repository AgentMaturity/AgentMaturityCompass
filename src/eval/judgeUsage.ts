/**
 * HL-17: the judge's tokens, cost and time, read from its sessions' signed receipts (collectTrialReceipts, as an
 * attempt's usage is) and its session rows (runTimingOf). A figure the provider did not report is null, never zero:
 * the stub's requests are synthetic, so a stub judge's tokens and cost are null and `complete` is false.
 */
import { collectTrialReceipts } from "../experiments/trialReceipts.js";
import type { CaseExecutionRef } from "../casebooks/casebookRunner.js";
import type { EvidenceEvent } from "../types.js";
import { runTimingOf } from "./runTiming.js";

export interface JudgeUsage { readonly sessions: number; readonly tokens: number | null; readonly costUsd: number | null; readonly complete: boolean }

const TOKEN_FIELDS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;

/** One judge session's usage, selected by its session id (a calibration retry shares its first session's stamp). */
export function judgeSessionUsage(workspace: string, stamp: { readonly agentId: string; readonly caseExecution: CaseExecutionRef }, sessionId: string | null): JudgeUsage {
  const unreported = { sessions: sessionId === null ? 0 : 1, tokens: null, costUsd: null, complete: false };
  if (sessionId === null) return unreported;
  let own;
  // ponytail: a receipt that does not read (invalid usage rows) counts as unreported, not as a check error; a verdict never waits on its bill.
  try { own = collectTrialReceipts(workspace, stamp).sessions.find((session) => session.sessionId === sessionId); } catch { return unreported; }
  if (own === undefined) return unreported;
  const { usage, cost } = own;
  const reported = usage.requests > 0 && usage.syntheticRequests === 0 && TOKEN_FIELDS.every((field) => usage.totals[field].reportedRequests === usage.requests);
  const tokens = reported ? TOKEN_FIELDS.reduce((sum, field) => sum + (usage.totals[field].observedTokens ?? 0), 0) : null;
  const costUsd = cost !== null && cost.status === "complete" && cost.attributedSubtotalUsd !== null ? cost.attributedSubtotalUsd : null;
  return { sessions: 1, tokens, costUsd, complete: tokens !== null && costUsd !== null };
}

/** A judge session's wall time from its signed turn rows; null when they do not add up. */
export const judgeSessionMs = (rows: readonly EvidenceEvent[]): number | null => runTimingOf(rows).wallMs;

/** Two usages summed: a null figure on either side makes the sum null. */
export function addJudgeUsage(a: JudgeUsage, b: JudgeUsage): JudgeUsage {
  const sum = (x: number | null, y: number | null) => x === null || y === null ? null : x + y;
  return { sessions: a.sessions + b.sessions, tokens: sum(a.tokens, b.tokens), costUsd: sum(a.costUsd, b.costUsd), complete: a.complete && b.complete };
}

/** What a judge call spent: its usage and wall time. */
interface JudgeSpend { readonly usage: JudgeUsage; readonly durationMs: number | null }

/** The spend a check keeps: nothing when no judge session opened (a check that ran no session records no usage). */
export function judgeSpend(spend: JudgeSpend): Partial<JudgeSpend> {
  return spend.usage.sessions === 0 ? {} : { usage: spend.usage, durationMs: spend.durationMs };
}

/** A first judge session and its retry: usage summed, and the time summed only when both are known. */
export function retrySpend(first: JudgeSpend, second: JudgeSpend): JudgeSpend {
  return { usage: addJudgeUsage(first.usage, second.usage), durationMs: first.durationMs === null || second.durationMs === null ? null : first.durationMs + second.durationMs };
}
