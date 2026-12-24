/** What a person sees while no word has come: since when AMC waits for the AI, or when it asks again and how often it will. */
import { LLM_FAILURE_CODE } from "../llm/llmFailure.js";
import { readLoopRetryMeta } from "../session/loopEventMeta.js";
import type { EvidenceEvent } from "../types.js";

/** Why AMC asks again. `broken`: an answer began or ended in a way that AMC could not use. `minute`: AMC's own number for one minute. */
export const WAITING_REASONS = ["busy", "away", "silent", "broken", "minute"] as const;
export type NativeTaskWaiting = { readonly since: number }
  | { readonly again: number; readonly reason: (typeof WAITING_REASONS)[number]; readonly attempt: number; readonly of: number | null };

function reasonOf(failure: EvidenceEvent | undefined): (typeof WAITING_REASONS)[number] {
  const code = failure && (JSON.parse(failure.meta_json) as { failure?: { code?: unknown } }).failure?.code;
  switch (code) {
    case LLM_FAILURE_CODE.RATE_LIMIT: case LLM_FAILURE_CODE.SERVER: return "busy";
    case LLM_FAILURE_CODE.TRANSPORT: return "away";
    case LLM_FAILURE_CODE.TIMEOUT: return "silent";
    case "AMC_NATIVE_BUDGET_REFUSED": return "minute"; // the only refusal of AMC that it waits for (src/budgets/minuteWait.ts)
    default: return "broken";
  }
}

/** Reads the open answer from rows that are authenticated already. Undefined when AMC waits for no AI. */
export function waitingOf(rows: readonly EvidenceEvent[]): NativeTaskWaiting | undefined {
  for (let at = rows.length - 1; at >= 0; at -= 1) {
    const row = rows[at]!;
    switch (row.event_type) {
      case "request/header": return { since: row.ts };
      case "loop/retry": {
        const retry = readLoopRetryMeta(row.meta_json);
        if (!retry || retry.decision !== "retry") return undefined;
        const attempt = retry.attempt + 1;
        return { again: row.ts + (retry.delayMs ?? 0), attempt, of: retry.attemptsRemaining === null ? null : attempt + retry.attemptsRemaining,
          reason: reasonOf(rows.find(one => one.id === retry.outcomeEventId)) };
      }
      case "request/response": case "request/failure": case "turn/start": case "turn/end": case "turn/seal": case "session/close": return undefined;
      default:
    }
  }
  return undefined;
}
