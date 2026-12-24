/**
 * Which steps of a chat AMC did not let run, and why: a person said no, nobody answered, or a rule stopped it. It comes
 * from the signed rows and never from the text of a step, because a command can print AMC's own sentences.
 */
import { denialWords } from "../approvals/seam/denialWords.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import type { EvidenceEvent } from "../types.js";

export interface RefusedStep {
  readonly by: "person" | "nobody" | "rule";
  /** What the person wrote with the no, from the signed decision. */
  readonly words?: string;
}

// An open chat is read again and again, and one look reads every signed answer of the folder. A settled no does not change.
const settled = new Map<string, string | null>();
const MAX_SETTLED = 1_000;

function wordsOf(workspace: string, agentId: string, requestId: string): string | null {
  const key = JSON.stringify([workspace, agentId, requestId]);
  const known = settled.get(key);
  if (known !== undefined) return known;
  const words = denialWords(workspace, agentId, requestId);
  settled.set(key, words);
  if (settled.size > MAX_SETTLED) settled.delete(settled.keys().next().value!);
  return words;
}

const stepKey = (turn: unknown, step: unknown, toolCallId: unknown): string => JSON.stringify([turn, step, toolCallId]);

/** By the id of the signed result row. `rows` are authenticated and opened. */
export function refusedSteps(workspace: string, agentId: string, rows: readonly EvidenceEvent[]): ReadonlyMap<string, RefusedStep> {
  const asked = new Map<string, string>();
  const answered = new Map<string, RefusedStep & { readonly requestId: string | null }>();
  const refused = new Map<string, RefusedStep>();
  for (const row of rows) {
    if (row.event_type === "approval/request") {
      const question = readApprovalRequestMeta(row.meta_json);
      if (question) asked.set(question.approvalId, stepKey(question.turn, question.step, question.toolCallId));
    } else if (row.event_type === "approval/answer") {
      const answer = readApprovalAnswerMeta(row.meta_json), key = answer && asked.get(answer.approvalId);
      if (!answer || !key) continue;
      if (answer.answer === "allow") answered.delete(key);
      else answered.set(key, { by: answer.answer === "deny" && answer.approvalRequestId !== null ? "person" : "nobody", requestId: answer.approvalRequestId });
    } else if (row.event_type === "tool/result") {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (meta.outcome !== "DENIED") continue;
      const { by, requestId } = answered.get(stepKey(meta.turn, meta.step, meta.toolCallId)) ?? { by: "rule" as const, requestId: null };
      const words = by === "person" && requestId !== null ? wordsOf(workspace, agentId, requestId) : null;
      refused.set(row.id, { by, ...(words === null ? {} : { words: redactSdkText(words) }) });
    }
  }
  return refused;
}
