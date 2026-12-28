/**
 * Everything that runs without a question in this folder, in one list for the page and the terminal: the yeses for a chat,
 * the signed exceptions from a rule, and the notes with which somebody started work in a terminal. Each reader sees what
 * they gave, what belongs to their own work, and an owner sees all of it.
 */
import { activeUserRecord } from "../../auth/authApi.js";
import { askedStep } from "../../evidence/sessionAudit.js";
import { loadAgentConfig } from "../../fleet/registry.js";
import { BoundRecordError } from "../../governor/boundRecords.js";
import { revokeScopedException, scopedExceptionStatus } from "../../governor/scopedExceptions.js";
import { WHAT } from "../../governor/workingRules.js";
import { legacyLedgerRowKeys, operationalEvidenceProblems } from "../../keys/operationalLedgerReader.js";
import { evidenceWithOpenedMetadata, PROTECTED_META_FIELD } from "../../ledger/encryption/ledgerCipher.js";
import { openLedger } from "../../ledger/ledger.js";
import { verifyRowIntegrity } from "../../persistence/sessionStoreVerification.js";
import { readApprovalAnswerMeta } from "../../session/approvalEventMeta.js";
import { commandRulesView } from "../../rules/commandRules.js";
import { mcpToolWords } from "../../mcp/mcpToolWords.js";
import { loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { workspaceSelfTrust } from "../../trust/trustContext.js";
import type { ActionClass, EvidenceEvent } from "../../types.js";
import { askedBy } from "../approvalStudioService.js";
import { MAX_EXCEPTION_WINDOW_MS, readExceptionAnswererName } from "../seam/devProfileException.js";
import { endYesForChat, shellStep, standingYesNow, type Covers, type StandingStep } from "./grant.js";

/** `userId` is null for the token of the administrator and for the person at a terminal of a folder without accounts. */
export interface ListReader { readonly userId: string | null; readonly authSource: string; readonly owner: boolean }

/** A step, all small changes or the commands that a person let run for one chat. */
export interface ChatRow {
  readonly id: string; readonly covers: Covers; readonly sessionId: string; readonly agentId: string; readonly agentName: string;
  readonly command: string | null; readonly folder: string | null; /** "add_note of notes" for a tool of a tool program, else null. */ readonly tool: string | null; readonly givenBy: string; readonly mine: boolean; readonly from: string; readonly until: string;
}
/** An exception, a note or a signed rule for one command, said in full. `id` is null where nobody can end it from here, `until` where it has no last day. */
export interface OtherRow { readonly id: string | null; readonly covers: "exception" | "note" | "rule"; readonly words: string; readonly until: string | null }

const agentName = (workspace: string, agentId: string): string => {
  try { return loadAgentConfig(workspace, agentId).agentName; } catch { return agentId; }
};
const day = (iso: string): string => new Date(iso).toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" });
const kinds = (classes: readonly ActionClass[]): string => classes.map((kind) => WHAT[kind][0]!.toLowerCase() + WHAT[kind].slice(1)).join("; ");

/** The yeses for a chat that this reader may see, and so also end. */
function chatYeses(workspace: string, reader: ListReader, sessionId?: string): StandingStep[] {
  return standingYesNow(workspace, sessionId).filter(({ record, request }) => reader.owner || (reader.userId !== null
    && (record.givenBy.userId === reader.userId || (request !== null && askedBy(request, { userId: reader.userId, authSource: reader.authSource })))));
}

/** What a yes that is wider than one step covers. */
export const WIDE: Readonly<Record<Exclude<Covers, "step">, string>> = { "small-changes": "Small changes to files", commands: "Commands" };

/** The tool that a yes for one step covers, in words, or null when that step is a command. */
export const toolCovered = (workspace: string, { covers, toolName }: StandingStep["record"]): string | null =>
  covers !== "step" || toolName === "bash" ? null : mcpToolWords(workspace, toolName) ?? toolName;

export function chatRows(workspace: string, reader: ListReader, sessionId?: string): ChatRow[] {
  return chatYeses(workspace, reader, sessionId).map(({ record, request }) => {
    const asked = request && askedStep(workspace, request), step = asked && shellStep(asked.call);
    return { id: record.standingId, covers: record.covers, sessionId: record.sessionId, agentId: record.agentId, agentName: agentName(workspace, record.agentId),
      command: step?.command ?? null, folder: step?.workdir ?? null, tool: toolCovered(workspace, record), givenBy: record.givenBy.username, mine: record.givenBy.userId === reader.userId, from: record.from, until: record.until };
  });
}

const MOST_NAMED = 12;

/** The commands that the signed rules let run without a question, in every chat here: one line for all of them. An owner takes one out on the page about the rules. */
function ruleRows(workspace: string): OtherRow[] {
  const { config, signatureValid } = loadVerifiedToolsConfigSnapshot(workspace);
  if (config === null || !signatureValid) return [];
  const { skip, asks } = commandRulesView(workspace, config);
  if (asks !== null || skip.length === 0) return [];
  const more = skip.length - MOST_NAMED, named = `${skip.slice(0, MOST_NAMED).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
  return [{ id: null, covers: "rule", until: null, words: `${skip.length === 1 ? "One command runs" : `${skip.length} commands run`} without a question in every chat here, because a signed rule says so: ${named}. An owner takes one out under What an AI may do.` }];
}

/** Exceptions, notes and rules belong to the whole folder, so only an owner reads them here. */
export function otherRows(workspace: string, reader: ListReader): OtherRow[] {
  if (!reader.owner) return [];
  const exceptions = scopedExceptionStatus(workspace).honoured.map(({ exceptionId, control, scope, window, requestedBy, reason }): OtherRow => {
    const asked = activeUserRecord(workspace, requestedBy)?.username ?? requestedBy;
    return { id: exceptionId, covers: "exception", until: window.notAfter,
      words: `An exception. The rule ${control.controlId} does not count for ${scope.agentIds.map((id) => agentName(workspace, id)).join(", ")} with ${scope.toolNames.join(", ")}${
        scope.resourceIds === null ? "" : `, only for ${scope.resourceIds.join(", ")}`}, until ${day(window.notAfter)}. ${asked} asked for it: ${reason}` };
  });
  return [...exceptions, ...openNotes(workspace), ...ruleRows(workspace)];
}

/**
 * The notes of `--approval-exception`. A note is a file that somebody handed to one run, so AMC knows it from the signed
 * answers that name it. It ends with that run or on its day, and no record of AMC can take it back.
 */
function openNotes(workspace: string): OtherRow[] {
  let ledger: ReturnType<typeof openLedger>;
  try { ledger = openLedger(workspace, { readonly: true }); } catch { return []; }
  try {
    // ponytail: the 200 newest answers that can name a note; ask for older ones when a folder has more notes than that.
    const rows = ledger.db.prepare(`SELECT * FROM evidence_events AS answer WHERE event_type = 'approval/answer' AND ts > ?
      AND (instr(meta_json, 'adr5-exception:') > 0 OR instr(meta_json, ?) > 0)
      AND NOT EXISTS (SELECT 1 FROM evidence_events AS closed WHERE closed.session_id = answer.session_id AND closed.event_type = 'session/close')
      ORDER BY rowid DESC LIMIT 200`).all(Date.now() - MAX_EXCEPTION_WINDOW_MS, PROTECTED_META_FIELD) as EvidenceEvent[];
    if (rows.length === 0) return [];
    const trust = workspaceSelfTrust(workspace), keys = legacyLedgerRowKeys(workspace), seen = new Set<string>();
    return rows.flatMap((row): OtherRow[] => {
      const answeredBy = readApprovalAnswerMeta(evidenceWithOpenedMetadata(workspace, row).meta_json)?.answeredBy ?? "";
      const note = answeredBy.startsWith("answerer:") ? readExceptionAnswererName(answeredBy.slice("answerer:".length)) : null, key = `${row.session_id} ${answeredBy}`;
      if (note === null || Date.parse(note.expiresAt) <= Date.now() || seen.has(key)) return [];
      const problems = operationalEvidenceProblems(workspace, [row], { ledger, trust });
      verifyRowIntegrity(keys, row, problems, workspace);
      if (problems.length > 0) return [];
      seen.add(key);
      return [{ id: null, covers: "note", until: note.expiresAt,
        words: `A note (${note.exceptionId}) lets one run in a terminal do this without a question until ${day(note.expiresAt)}: ${kinds(note.actionClasses)}. It names ${note.approvedBy}. It ends when that run ends, so stop the run to end it sooner.` }];
    });
  } catch { return []; } finally { ledger.close(); }
}

/** Ends one line of the list at once. Null: this reader has no such line. `signed` is false when AMC could not sign the end; it counts all the same. */
export async function endRow(workspace: string, reader: ListReader, id: string, endedBy: string): Promise<{ readonly signed: boolean } | null> {
  const held = chatYeses(workspace, reader).find(({ record }) => record.standingId === id);
  if (held !== undefined) return { signed: await endYesForChat(workspace, held.record, endedBy) };
  if (!reader.owner || !scopedExceptionStatus(workspace).honoured.some(({ exceptionId }) => exceptionId === id)) return null;
  try { await revokeScopedException(workspace, id, "An owner ended it in the list of what runs without a question.", endedBy); return { signed: true }; }
  catch (error) { if (error instanceof BoundRecordError && error.code === "signing_unavailable") return { signed: false }; throw error; }
}
