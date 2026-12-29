/**
 * What the signed record says about the answer to a step. AMC did not let it run: a person said no, nobody answered, or a
 * rule stopped it. Or it ran without a question, on a yes for the whole chat. This never comes from the text of a step,
 * because a command can print AMC's own sentences. For a command that ended with another number than 0 it says what that means.
 */
import { listApprovalDecisions } from "../approvals/approvalChainStore.js";
import { againMessage } from "../approvals/again.js";
import { denialWords } from "../approvals/seam/denialWords.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { ON_CHAT_YES, readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { commandEnds, valuesMissed } from "../setup/nativeInteractiveResults.js";
import type { CommandEnd } from "../tools/commandEnd.js";
import type { EvidenceEvent } from "../types.js";

export interface RefusedStep {
  readonly by: "person" | "nobody" | "rule";
  /** What the person wrote with the no, from the signed decision. */
  readonly words?: string;
  /** The message that asks the AI to send this step once more. A rule would stop it again, so then there is none. */
  readonly again?: string;
}

/** Who said "Yes, for this chat", and when. */
export interface AllowedStep {
  readonly by: string;
  readonly since: number;
}

export type StepAnswer = { readonly refused: RefusedStep } | { readonly allowed?: AllowedStep; readonly ended?: CommandEnd; readonly missed?: readonly string[] };

// An open chat is read again and again, and one look reads every signed answer of the folder. A settled answer does not change.
const settled = new Map<string, string | AllowedStep | null>();
const MAX_SETTLED = 1_000;

function once<T extends string | AllowedStep>(workspace: string, agentId: string, requestId: string, read: () => T | null): T | null {
  const key = JSON.stringify([workspace, agentId, requestId]);
  const known = settled.get(key);
  if (known !== undefined) return known as T | null;
  const found = read();
  settled.set(key, found);
  if (settled.size > MAX_SETTLED) settled.delete(settled.keys().next().value!);
  return found;
}

function chatYes(workspace: string, agentId: string, approvalRequestId: string): AllowedStep | null {
  try {
    const row = listApprovalDecisions({ workspace, agentId, approvalRequestId, includeUncounted: true }).find(({ standing }) => standing !== undefined);
    return row === undefined ? null : { by: row.username, since: row.standing!.since };
  } catch { return null; }
}

function againWords(workspace: string, call: EvidenceEvent | undefined): string {
  if (call === undefined) return againMessage("", null);
  const { toolName } = JSON.parse(call.meta_json) as { toolName?: unknown }, payload = readEventPayload(workspace, call);
  return againMessage(typeof toolName === "string" ? toolName : "", payload.status === "ok" ? payload.bytes.toString("utf8") : null);
}

const stepKey = (turn: unknown, step: unknown, toolCallId: unknown): string => JSON.stringify([turn, step, toolCallId]);

/** By the id of the signed result row. `rows` are authenticated and opened. */
export function stepAnswers(workspace: string, agentId: string, rows: readonly EvidenceEvent[]): ReadonlyMap<string, StepAnswer> {
  const asked = new Map<string, string>();
  const answered = new Map<string, RefusedStep & { readonly requestId: string | null }>();
  const onYes = new Map<string, string>();
  const answers = new Map<string, StepAnswer>();
  const calls = new Map<string, EvidenceEvent>(), ends = commandEnds(workspace), missing = valuesMissed(workspace);
  for (const row of rows) {
    const ended = ends(row), missed = missing(row);
    if (row.event_type === "tool/call") {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      calls.set(stepKey(meta.turn, meta.step, meta.toolCallId), row);
    } else if (row.event_type === "approval/request") {
      const question = readApprovalRequestMeta(row.meta_json);
      if (question) asked.set(question.approvalId, stepKey(question.turn, question.step, question.toolCallId));
    } else if (row.event_type === "approval/answer") {
      const answer = readApprovalAnswerMeta(row.meta_json), key = answer && asked.get(answer.approvalId);
      if (!answer || !key) continue;
      onYes.delete(key);
      if (answer.answer === "allow") {
        answered.delete(key);
        if (answer.reason === ON_CHAT_YES && answer.approvalRequestId !== null) onYes.set(key, answer.approvalRequestId);
      } else answered.set(key, { by: answer.answer === "deny" && answer.approvalRequestId !== null ? "person" : "nobody", requestId: answer.approvalRequestId });
    } else if (row.event_type === "tool/result") {
      const meta = JSON.parse(row.meta_json) as Record<string, unknown>;
      const key = stepKey(meta.turn, meta.step, meta.toolCallId), yes = onYes.get(key);
      if (meta.outcome !== "DENIED") {
        const allowed = yes === undefined ? null : once(workspace, agentId, yes, () => chatYes(workspace, agentId, yes));
        if (allowed !== null || ended !== null || missed.length > 0) answers.set(row.id, { ...(allowed !== null && { allowed }), ...(ended !== null && { ended }), ...(missed.length > 0 && { missed }) });
        continue;
      }
      const { by, requestId } = answered.get(key) ?? { by: "rule" as const, requestId: null };
      const words = by === "person" && requestId !== null ? once(workspace, agentId, requestId, () => denialWords(workspace, agentId, requestId)) : null;
      answers.set(row.id, { refused: { by, ...(words === null ? {} : { words: redactSdkText(words) }),
        ...(by === "rule" ? {} : { again: once(workspace, agentId, `again ${row.id}`, () => againWords(workspace, calls.get(key)))! }) } });
    }
  }
  return answers;
}
