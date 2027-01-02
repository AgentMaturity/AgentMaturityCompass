/**
 * What a person sees while no word has come: since when AMC waits for the AI, or when it asks again and how often it will.
 * The one place for the words: the page gets the sentence with the task, the chat in the terminal writes it beside its wheel.
 */
import { asksToThink } from "../llm/highestEffort.js";
import { LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import { readLoopRetryMeta } from "../session/loopEventMeta.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import type { EvidenceEvent } from "../types.js";
import { companyName } from "../you/aboutYouCompanies.js";

/** Why AMC asks again. `broken`: an answer began or ended in a way that AMC could not use. `minute`: AMC's own number for one minute. */
export const WAITING_REASONS = ["busy", "away", "silent", "broken", "minute"] as const;
type WaitingReason = (typeof WAITING_REASONS)[number];
/** `attempt` and `of` count what the company was asked. A wait for AMC's own number for one minute is no try. */
/** `thinks`: AMC let the AI think before it answers, the catalog says that this AI does, or it did so earlier in this chat. */
export type NativeTaskWaiting = { readonly since: number; readonly thinks?: true }
  | { readonly again: number; readonly reason: WaitingReason; readonly words: string; readonly attempt: number; readonly of: number | null };

export function waitingWords(reason: WaitingReason, provider: string): string {
  const company = companyName(provider);
  return { busy: `${company} is busy.`, away: `AMC did not reach ${company}.`, silent: `${company} stayed silent.`,
    broken: `The answer of ${company} broke off.`, minute: "Many requests in one minute." }[reason];
}

export function waitingReason(code: unknown): WaitingReason {
  switch (code) {
    case LLM_FAILURE_CODE.RATE_LIMIT: case LLM_FAILURE_CODE.SERVER: return "busy";
    case LLM_FAILURE_CODE.TRANSPORT: return "away";
    case LLM_FAILURE_CODE.TIMEOUT: return "silent";
    case "AMC_NATIVE_BUDGET_REFUSED": return "minute"; // the only refusal of AMC that it waits for (src/budgets/minuteWait.ts)
    default: return "broken";
  }
}

const failed = (rows: readonly EvidenceEvent[], id: string): WaitingReason => {
  const failure = rows.find(one => one.id === id);
  return waitingReason(failure && (JSON.parse(failure.meta_json) as { failure?: { code?: unknown } }).failure?.code);
};

/** Earlier waits for AMC's own number, in the same request. */
function minuteWaits(rows: readonly EvidenceEvent[], before: number): number {
  let waits = 0;
  for (let at = before - 1; at >= 0; at -= 1) {
    const { event_type: type, meta_json: meta } = rows[at]!;
    if (["step/start", "request/response", "turn/start"].includes(type)) break;
    const retry = type === "loop/retry" ? readLoopRetryMeta(meta) : null;
    if (retry !== null && failed(rows, retry.outcomeEventId) === "minute") waits += 1;
  }
  return waits;
}

const thoughtBefore = (rows: readonly EvidenceEvent[], before: number): boolean => rows.some((row, at) => at < before && row.event_type === "assistant/block"
  && (JSON.parse(row.meta_json) as { blockKind?: unknown }).blockKind === "thinking");

/** Reads the open answer from rows that are authenticated already. Undefined when AMC waits for no AI. */
export function waitingOf(rows: readonly EvidenceEvent[]): NativeTaskWaiting | undefined {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at]!;
    switch (row.event_type) {
      case "request/header": {
        const header = parseRequestHeaderMeta(row.meta_json);
        const thinks = header && (asksToThink(header.params, header.modelMetadata?.reasoning ?? null) ?? thoughtBefore(rows, at));
        return { since: row.ts, ...(thinks ? { thinks: true as const } : {}) };
      }
      case "loop/retry": {
        const retry = readLoopRetryMeta(row.meta_json);
        if (!retry || retry.decision !== "retry") return undefined;
        const reason = failed(rows, retry.outcomeEventId), attempt = Math.max(1, retry.attempt + 1 - minuteWaits(rows, at) - (reason === "minute" ? 1 : 0));
        const header = rows.find(one => one.id === retry.headerEventId), provider = header && parseRequestHeaderMeta(header.meta_json)?.providerId;
        return { again: row.ts + (retry.delayMs ?? 0), reason, words: waitingWords(reason, provider ?? "the AI"), attempt,
          of: retry.attemptsRemaining === null || reason === "minute" ? null : attempt + retry.attemptsRemaining };
      }
      case "request/response": case "request/failure": case "turn/start": case "turn/end": case "turn/seal": case "session/close": return undefined;
      default:
    }
  }
  return undefined;
}
