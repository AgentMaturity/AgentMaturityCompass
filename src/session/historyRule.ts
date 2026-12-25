/**
 * The history rule a session's model requests are built under (HP-53, HP-54).
 *
 * Request bytes are re-derived from signed rows (src/llm/request/requestSources.ts), so any change to which rows become
 * history changes the bytes of requests already recorded. The change is therefore versioned: a `request/header` row
 * records `historyRule: 2` (absent means rule 1), `agent-loop verify` re-derives each header under the rule it recorded,
 * and every header of one session records the same rule as its first header (a session never mixes rules; a session
 * with no request yet starts on the current rule, and an older session resumed by a newer build stays on rule 1).
 *
 * Rule 1: every surface entry at the cutoff is history (the behaviour before this file).
 * Rule 2, over rule 1:
 *  - HP-54: an assistant block or tool call recorded by a failed request that the loop then asked again (a signed
 *    `loop/retry` with decision `retry`, or a HP-05 overflow recovery decision `retry`, naming that failure) is not
 *    history: the retry is built from the history before that attempt. The partial stays in the signed record. A tool
 *    call recorded by a failed request is never history, retried or not: it never ran, so it has no result.
 *  - HP-53: a thinking block from an `anthropic-messages` request is history only within the current turn, and goes
 *    back with its recorded signature (or redacted data); thinking from earlier turns is omitted.
 *  - Thinking that a copy took along (a signed row with `copiedThought` names it) belongs to an earlier turn. It goes back
 *    only to the provider whose model produced it, in a format that takes the whole text back (DeepSeek with tools, Ollama).
 *    Copies made before this mark existed carry none, and are read as before.
 * Under both rules: thinking recorded by an `openai-chat` request (any server that speaks that language) is never history,
 * and thinking recorded by a `deepseek-chat` request is no history for a DeepSeek request without tools. AMC refused such
 * a request before, so no recorded one changes (`leftOutThoughts` in src/llm/request/historyRuleTwo.ts).
 */
import { rowMetadata } from "../ledger/encryption/sameRow.js";
import type { EvidenceEvent } from "../types.js";
import { OVERFLOW_DECISION_AUDIT } from "./overflowRetryRule.js";
import { liveTextCommitProblems } from "./liveTextCommitRule.js";

export type HistoryRule = 1 | 2;
const CURRENT_HISTORY_RULE: HistoryRule = 2;

type Meta = Record<string, unknown>;
function metaOf(row: EvidenceEvent): Meta {
  try { return rowMetadata(row) as Meta; } catch { return {}; }
}

/** The rule one header's meta records: absent is rule 1. */
function headerHistoryRule(meta: Meta): HistoryRule {
  return meta.historyRule === 2 ? 2 : 1;
}

/** The rule a session's next request uses: its first header's rule, or the current rule when it has none. */
export function sessionHistoryRule(events: readonly EvidenceEvent[]): HistoryRule {
  const first = events.find(row => row.event_type === "request/header");
  return first === undefined ? CURRENT_HISTORY_RULE : headerHistoryRule(metaOf(first));
}

/** Every block recorded by a failed request, by event id, with whether the loop asked that request again. */
export function failedRequestBlocks(events: readonly EvidenceEvent[]): ReadonlyMap<string, boolean> {
  const retried = new Set<string>();
  for (const row of events) {
    const meta = metaOf(row);
    if (row.event_type === "loop/retry" && meta.decision === "retry" && typeof meta.outcomeEventId === "string") retried.add(meta.outcomeEventId);
    if (row.event_type === "audit" && meta.auditType === OVERFLOW_DECISION_AUDIT && meta.decision === "retry"
      && typeof meta.failureEventId === "string") retried.add(meta.failureEventId);
  }
  const blocks = new Map<string, boolean>();
  for (const row of events) {
    if (row.event_type !== "request/failure") continue;
    const recorded = metaOf(row).blocks;
    if (!Array.isArray(recorded)) continue;
    for (const block of recorded as { eventId?: unknown }[]) if (typeof block?.eventId === "string") blocks.set(block.eventId, retried.has(row.id));
  }
  return blocks;
}

/**
 * Sessions whose request headers record more than one history rule, or a rule this build does not know.
 * Also carries the HP-27 live text commitment check, which is not a history rule (those rows never become history) but
 * needs the same three verifier call sites; see ./liveTextCommitRule.ts.
 */
export function historyRuleProblems(events: readonly EvidenceEvent[]): string[] {
  const first = new Map<string, HistoryRule>(), problems: string[] = liveTextCommitProblems(events);
  for (const row of events) {
    if (row.event_type !== "request/header") continue;
    const meta = metaOf(row);
    if (meta.historyRule !== undefined && meta.historyRule !== 2) { problems.push(`request ${row.id} records an unknown history rule`); continue; }
    const rule = headerHistoryRule(meta), expected = first.get(row.session_id);
    if (expected === undefined) first.set(row.session_id, rule);
    else if (expected !== rule) problems.push(`request ${row.id} uses history rule ${rule}, but its session started on rule ${expected}`);
  }
  return problems;
}
