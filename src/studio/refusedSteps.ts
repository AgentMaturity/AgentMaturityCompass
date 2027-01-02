/**
 * What the signed record says about the answer to a step. AMC did not let it run: a person said no, nobody answered, or a
 * rule stopped it. Or it ran without a question, on a yes for the whole chat. This never comes from the text of a step,
 * because a command can print AMC's own sentences. For a command that ended with another number than 0 it says what that means.
 */
import { basename, isAbsolute, resolve } from "node:path";
import { listApprovalDecisions } from "../approvals/approvalChainStore.js";
import { againMessage } from "../approvals/again.js";
import { denialWords } from "../approvals/seam/denialWords.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { redactSdkText } from "../sdk/amcEvidence.js";
import { ON_CHAT_YES, readApprovalAnswerMeta, readApprovalRequestMeta } from "../session/approvalEventMeta.js";
import { readEventPayload } from "../session/eventPayload.js";
import { callArguments, commandEnds, valuesMissed } from "../setup/nativeInteractiveResults.js";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import { openFoldersNow } from "../toolhub/openFolders.js";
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

export type StepAnswer = { readonly refused: RefusedStep } | { readonly allowed?: AllowedStep; readonly ended?: CommandEnd; readonly missed?: readonly string[]; readonly readFolder?: string };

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

// A call can leave out its folder. Today's list cannot say which one it was then.
function folderReader(workspace: string, onFolders?: (paths: readonly string[]) => void) {
  const open = new Map<string, readonly string[]>();
  return (agentId: string, call: EvidenceEvent | undefined): string | undefined => {
    if (!call || JSON.parse(call.meta_json).toolName !== FOLDER_TOOL) return;
    const { folder } = callArguments(workspace, call);
    if (typeof folder !== "string" || !isAbsolute(folder)) return;
    if (!open.has(agentId)) {
      const paths = openFoldersNow(workspace, agentId);
      open.set(agentId, paths);
      onFolders?.(paths);
    }
    const path = resolve(folder);
    if (open.get(agentId)!.includes(path)) return redactSdkText(basename(path));
  };
}

interface ListedChat { readonly number: string; readonly agentId: string; readonly sessionId: string | null }
/** Use the history already authenticated for the list. Open only the steps of chats visible to this person. */
export function lastFolderReads(workspace: string, rows: readonly EvidenceEvent[] | undefined, chats: readonly ListedChat[]): ReadonlyMap<string, string> {
  const found = new Map<string, string>(), folderOf = folderReader(workspace);
  const mine = new Map(chats.map(chat => [chat.sessionId, chat])), calls = new Map<string, EvidenceEvent>();
  const matched = new Set<string>();
  for (const stored of rows ?? []) {
    const chat = mine.get(stored.session_id);
    if (!chat) continue;
    if (stored.event_type === "session/open") {
      if (JSON.parse(evidenceWithOpenedMetadata(workspace, stored).meta_json).agentId === chat.agentId) matched.add(stored.session_id);
      continue;
    }
    if (!matched.has(stored.session_id) || (stored.event_type !== "tool/call" && stored.event_type !== "tool/result")) continue;
    const row = evidenceWithOpenedMetadata(workspace, stored), meta = JSON.parse(row.meta_json) as Record<string, unknown>;
    const key = JSON.stringify([row.session_id, meta.turn, meta.step, meta.toolCallId]);
    if (row.event_type === "tool/call") {
      if (meta.toolName === FOLDER_TOOL) calls.set(key, row);
    } else if (meta.outcome === "OK") {
      const folder = folderOf(chat.agentId, calls.get(key));
      if (folder) found.set(chat.number, folder);
    }
  }
  return found;
}

/** By the id of the signed result row. `rows` are authenticated and opened. */
export function stepAnswers(workspace: string, agentId: string, rows: readonly EvidenceEvent[], onFolders?: (paths: readonly string[]) => void): ReadonlyMap<string, StepAnswer> {
  const asked = new Map<string, string>();
  const answered = new Map<string, RefusedStep & { readonly requestId: string | null }>();
  const onYes = new Map<string, string>();
  const answers = new Map<string, StepAnswer>();
  const calls = new Map<string, EvidenceEvent>(), ends = commandEnds(workspace), missing = valuesMissed(workspace);
  const folderOf = folderReader(workspace, onFolders);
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
        const readFolder = meta.outcome === "OK" ? folderOf(agentId, calls.get(key)) : undefined;
        if (allowed !== null || ended !== null || missed.length > 0 || readFolder) answers.set(row.id, { ...(allowed !== null && { allowed }), ...(ended !== null && { ended }), ...(missed.length > 0 && { missed }), ...(readFolder && { readFolder }) });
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
