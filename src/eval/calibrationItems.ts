/**
 * HP-36 second review (lead decision on calibration items): an item's verdict counts only when its judge session exists
 * in the verified ledger, is sealed, belongs to this calibration run (its case stamp names the run and the item), used
 * the exact judge configuration (judge agent, judge contract, rubric, provider and model), and is used by no other item.
 * The verdict is then recounted from that session's own reply with the item's one-time code; the verdict the record
 * states is never used.
 */
import { harnessRowsOf } from "../harness/harnessRows.js";
import type { EvidenceEvent } from "../types.js";
import { finalAssistantText } from "./evaluatorChecks.js";
import { parseJudgeReply } from "./judgeGrader.js";

export interface CalibrationItemRef { readonly id: string; readonly sessionId: string; readonly nonce: string }
export interface ItemKey { readonly providerId: string; readonly model: string; readonly contractSha256: string; readonly rubricSha256: string }
type Verdict = "pass" | "fail" | "error";

export const calibrationCasebook = (runId: string): string => `eval-judge-calibration:${runId}`;

function metaOf(row: EvidenceEvent): Record<string, unknown> {
  try { return JSON.parse(row.meta_json) as Record<string, unknown>; } catch { return {}; } // an unreadable row matches no stamp below
}

/** Whether a judge session was run for this run and item under exactly this judge configuration. */
function sessionMatches(rows: readonly EvidenceEvent[], runId: string, item: CalibrationItemRef, key: ItemKey): boolean {
  const open = rows.find((row) => row.event_type === "session/open");
  if (open === undefined) return false;
  const meta = metaOf(open);
  const stamp = meta.caseExecution as Record<string, unknown> | undefined;
  if (meta.agentId !== "eval-judge" || stamp?.casebookId !== calibrationCasebook(runId) || stamp.trialId !== item.id
    || stamp.caseSha256 !== key.rubricSha256 || stamp.configDigest !== key.contractSha256) return false;
  const harness = harnessRowsOf(rows);
  const model = harness.length === 1 ? harness[0]!.record?.run?.model : undefined;
  return model?.providerId === key.providerId && model.model === key.model;
}

/** Each item's verdict recounted from its own sealed judge session, or the first reason the items do not stand. */
export function sessionVerdicts(input: { workspace: string; runId: string; items: readonly CalibrationItemRef[]; key: ItemKey; rows: readonly EvidenceEvent[];
  sealed: ReadonlySet<string> }): { verdicts: Verdict[] } | { problem: string } {
  const bySession = new Map<string, EvidenceEvent[]>();
  for (const row of input.rows) (bySession.get(row.session_id) ?? bySession.set(row.session_id, []).get(row.session_id)!).push(row);
  const used = new Set<string>();
  const verdicts: Verdict[] = [];
  for (const item of input.items) {
    if (used.has(item.sessionId)) return { problem: `item ${item.id} reuses the judge session of another item` };
    used.add(item.sessionId);
    const rows = bySession.get(item.sessionId);
    if (rows === undefined || !input.sealed.has(item.sessionId)) return { problem: `the judge session of item ${item.id} is missing from the ledger or not sealed` };
    if (!sessionMatches(rows, input.runId, item, input.key)) return { problem: `the judge session of item ${item.id} does not belong to this calibration run or used another judge configuration` };
    const { text } = finalAssistantText(input.workspace, rows);
    verdicts.push(text === null ? "error" : parseJudgeReply(text, item.nonce) ?? "error");
  }
  return { verdicts };
}
