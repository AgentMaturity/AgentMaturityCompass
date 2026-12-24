/**
 * The questions of the helpers of a chat (`chat.helpers.may`). A helper asks in its own record, so the chat looks there.
 * Which records count says the checked record of the chat, and nobody else.
 */
import { redactSdkText } from "../sdk/amcEvidence.js";
import { readApprovalAnswerMeta, readApprovalRequestMeta, type ApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import type { EvidenceEvent } from "../types.js";
import { cleanLabel } from "../utils/untrustedFence.js";

/** A question that nobody has answered yet. `helper`: the name of the helper that asks, in the words of an AI. */
export type OpenQuestion = ApprovalRequestMeta & { readonly helper?: string };
export interface WorkingHelper { readonly name: string; readonly startedAt: number }

/** Reads one row of a record after the other and keeps what is open: questions, and helpers that have no end yet. */
export class StillOpen {
  readonly questions = new Map<string, OpenQuestion>();
  readonly helpers = new Map<string, WorkingHelper>();

  add(row: EvidenceEvent): void {
    if (row.event_type === "approval/request") { const asked = readApprovalRequestMeta(row.meta_json); if (asked) this.questions.set(asked.approvalId, asked); }
    else if (row.event_type === "approval/answer") { const answer = readApprovalAnswerMeta(row.meta_json); if (answer) this.questions.delete(answer.approvalId); }
    else if (row.event_type === "turn/start") this.helpers.clear();
    else if (row.event_type === "agent_delegation_started" || row.event_type === "agent_delegation_completed") {
      const { childSessionId, childRunAs } = JSON.parse(row.meta_json) as Record<string, unknown>;
      if (row.event_type === "agent_delegation_completed") this.helpers.delete(String(childSessionId));
      else this.helpers.set(String(childSessionId), { name: redactSdkText(cleanLabel(String(childRunAs))), startedAt: row.ts });
    }
  }

  /**
   * Adds what the working helpers ask. `newest` is when somebody last asked anything under this agent: before that a
   * helper has asked nothing, and its record need not be checked. `read` checks a record and gives its rows.
   */
  addHelpers(newest: number, read: (id: string) => readonly EvidenceEvent[]): void {
    for (const [id, { name, startedAt }] of this.helpers) {
      if (newest < startedAt) continue;
      const own = new StillOpen();
      try { for (const row of read(id)) own.add(row); }
      catch (error) {
        // It writes during the look, or has only just begun. The next look has it.
        if (error instanceof SessionHistoryRefused && (error.code === "CHANGED" || error.code === "MISSING")) continue;
        throw error;
      }
      for (const [approvalId, question] of own.questions) this.questions.set(approvalId, { ...question, helper: name });
    }
  }
}
