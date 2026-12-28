/**
 * What a person's answer to a question about a tool call leads to, and what became of the call, in one sentence for the
 * page, the terminal and the API. What a yes does comes from the rules in force (governor/yesOutcomes.ts). What happened
 * comes only from records whose signatures verify here; where they do not, AMC says that it does not know.
 */
import { z } from "zod";
import { authorizationRecordDigest } from "../actions/authorizationRecord.js";
import { verifyChainIn } from "../actions/actionJournal.js";
import { authorizationRecordV1Schema, type AuthorizationRecordV1 } from "../contracts/v1/authorizationRecord.js";
import { folderNote, toolRefusal } from "../governor/agentReach.js";
import { kindOutcomes, rulesInForce, NOBODY_ASKED, TOO_FEW_PEOPLE, type RulesInForce } from "../governor/yesOutcomes.js";
import { legacyLedgerRowKeys, operationalEvidenceProblems } from "../keys/operationalLedgerReader.js";
import { openedMetadataJson } from "../ledger/encryption/ledgerCipher.js";
import { openLedger, type EvidenceLedgerReader } from "../ledger/ledger.js";
import { verifyRowIntegrity } from "../persistence/sessionStoreVerification.js";
import { readEventPayload } from "../session/eventPayload.js";
import type { AfterYes } from "../tools/guards/actionPolicyGuard.js";
import type { ActionClass, EvidenceEvent } from "../types.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import { stoppedCall } from "./afterYes.js";
import { countedApprovalDecisions, loadApprovalConsumed } from "./approvalChainStore.js";
import { getApprovalInboxItem, type ApprovalInboxItem } from "./approvalInbox.js";
import { evaluateApprovalQuorum, isApprovalInitiator, terminalApproverAllowed } from "./approvalQuorum.js";

export interface ApprovalOutcome {
  /** What a complete yes leads to. Null: the question is closed, and a yes changes nothing any more. */
  readonly afterYes: AfterYes | "next_step" | null;
  readonly happened: "waiting" | "allowed" | "ran" | "simulated" | "unclear" | "ended";
  readonly sentence: string;
}

/** What `amc approvals ask` has signed: a question that a person asks by hand, with no call behind it. */
export const askedByHandPayload = (tool: string, actionClass: ActionClass): Record<string, unknown> => ({ tool, askedBy: "cli", actionClass });

const UNCHECKED: ApprovalOutcome = { afterYes: "unknown", happened: "unclear", sentence: "AMC could not check what happens with this call." };
const BAD_RECORD: ApprovalOutcome = { afterYes: "unknown", happened: "unclear", sentence: "AMC could not check its record of this run." };
const STOPPED: ApprovalOutcome = { afterYes: "refused", happened: "ended", sentence: "It did not run. AMC refused it at the last check." };
const SIMULATED: ApprovalOutcome = { afterYes: "simulated", happened: "simulated", sentence: "AMC only simulated it, because the rules at that time did not let it run." };
const unclear = (sentence: string): ApprovalOutcome => ({ afterYes: "unknown", happened: "unclear", sentence });
const ended = (sentence: string): ApprovalOutcome => ({ afterYes: null, happened: "ended", sentence });
const ran = (sentence: string): ApprovalOutcome => ({ afterYes: "runs", happened: "ran", sentence });

/** The first letters of its id say which path raised a question. Null: a yes to it runs no tool call. */
function askedBy({ request }: ApprovalInboxItem): "agent" | "toolhub" | "hook" | null {
  if (request.intentId.startsWith("intent_")) return "toolhub";
  if (request.intentId.startsWith("hook-")) return "hook";
  return request.intentId.startsWith("apr_") && request.boundHashes.intentHash !== sha256Hex(canonicalize(askedByHandPayload(request.toolName, request.actionClass))) ? "agent" : null;
}

/** A read has nothing to hold back: it gives its real result also in a dry run. */
const onlySimulated = (mode: unknown, actionClass: unknown): boolean => mode !== "EXECUTE" && actionClass !== "READ_ONLY";

const openedMeta = (workspace: string, row: EvidenceEvent): Record<string, unknown> => JSON.parse(openedMetadataJson(workspace, row)) as Record<string, unknown>;

/** What ran, and whether for real, from the authorization record that the verified receipts name by its digest. */
function recordedAction(ledger: EvidenceLedgerReader, workspace: string, executionId: string, digest: string | null): AuthorizationRecordV1["action"] | null {
  const rows = ledger.db.prepare(`SELECT * FROM evidence_events WHERE event_type = 'audit' AND meta_json LIKE '%"AUTHORIZATION_RECORD"%'
    AND session_id = (SELECT session_id FROM action_executions WHERE execution_id = ?)`).all(executionId) as EvidenceEvent[];
  for (const row of rows) {
    if (openedMeta(workspace, row).executionId !== executionId) continue;
    const payload = readEventPayload(workspace, row);
    const parsed = payload.status === "ok" ? z.object({ record: authorizationRecordV1Schema }).safeParse(JSON.parse(payload.bytes.toString("utf8"))) : null;
    if (parsed?.success && authorizationRecordDigest(parsed.data.record) === digest) return parsed.data.record.action;
  }
  return null;
}

/** A call that used the yes up: its signed receipts say how far it came. */
function byReceipts(ledger: EvidenceLedgerReader, workspace: string, item: ApprovalInboxItem, executionId: string): ApprovalOutcome {
  const chain = verifyChainIn(ledger, executionId), head = chain.receipts.at(-1);
  if (!chain.ok) return BAD_RECORD;
  if (head === undefined) return unclear("AMC let it through once. It has no record here of how it ended.");
  if (head.state === "denied") return STOPPED;
  if (head.state === "cancelled") return ended("It did not run. The agent stopped first.");
  if (head.state === "outcome_unknown" || !head.evidenceComplete) return unclear("AMC does not know whether it took effect. Look at the place it should have changed.");
  if (head.state !== "completed") return { afterYes: "runs", happened: "allowed", sentence: "It has started. AMC has no result yet." };
  if (askedBy(item) !== "toolhub") { // ToolHub writes receipts only for a real run
    const action = recordedAction(ledger, workspace, executionId, head.authorizationDigest);
    if (action === null) return BAD_RECORD;
    if (onlySimulated(action.mode, action.actionClass)) return SIMULATED;
  }
  if (head.effect === "not_applied" && head.reasonCode === "reviewed_file_changed") return ended("The file changed. Ask again.");
  const quiet = head.effect === "not_applied";
  if (head.resolution === "operator") return ran(quiet ? "A person looked, and said that it changed nothing." : "A person looked, and said that it ran.");
  return ran(quiet ? "It ran, and it changed nothing." : "It ran.");
}

/** A yes that no receipt names: the call was refused before it could use it, or it is of a kind that uses none up. The agent's own session says how it ended. */
function bySessionRows(ledger: EvidenceLedgerReader, workspace: string, { request }: ApprovalInboxItem): ApprovalOutcome | null {
  const near = 60_000; // the row of a question is written just before the question itself
  const asked = (ledger.db.prepare("SELECT rowid AS row_id, * FROM evidence_events WHERE event_type = 'approval/request' AND ts BETWEEN ? AND ?")
    .all(request.createdTs - near, request.createdTs + near) as (EvidenceEvent & { row_id: number })[]).find((row) => openedMeta(workspace, row).approvalId === request.intentId);
  if (asked === undefined) return null;
  const { toolCallId } = openedMeta(workspace, asked);
  const end = (ledger.db.prepare(`SELECT * FROM evidence_events WHERE session_id = ? AND rowid > ? AND (event_type = 'approval/answer' OR (event_type = 'audit' AND meta_json LIKE '%"TOOL_CALL_%'))
    ORDER BY rowid`).all(asked.session_id, asked.row_id) as EvidenceEvent[]).find((row) => {
    const { approvalId, answer, callId } = openedMeta(workspace, row);
    return row.event_type === "approval/answer" ? approvalId === request.intentId && answer !== "allow" : callId === toolCallId;
  });
  if (end === undefined) return null;
  const problems = operationalEvidenceProblems(workspace, [asked, end], { ledger }), keys = legacyLedgerRowKeys(workspace);
  for (const row of [asked, end]) verifyRowIntegrity(keys, row, problems, workspace);
  if (problems.length > 0) return BAD_RECORD;
  const { auditType, effectiveMode, actionClass } = openedMeta(workspace, end);
  if (end.event_type === "approval/answer" || auditType === "TOOL_CALL_DENIED") return STOPPED;
  // A search that finds nothing ends with a number of its own too. Only its step in the chat can tell the two apart.
  if (auditType !== "TOOL_CALL_ALLOWED") return unclear(request.toolName === "bash" ? "The command ended with an error, or it found nothing. Its step in the chat says which." : "It ended with an error.");
  return onlySimulated(effectiveMode, actionClass) ? SIMULATED : ran("It ran.");
}

/** What the records say about a call whose question has a complete yes, or null when they say nothing yet. */
function recorded(workspace: string, item: ApprovalInboxItem): ApprovalOutcome | null {
  const { agentId, approvalRequestId } = item.request, path = askedBy(item);
  const used = item.status === "CONSUMED";
  if (path === "hook") return used ? unclear("AMC let it through once. The other program runs it itself, so look there for the result.") : null;
  if (path === "toolhub" && item.request.effectiveMode === "SIMULATE") return used ? { ...SIMULATED, sentence: "AMC only simulated it, because it came through ToolHub." } : null;
  if (path === "toolhub" && !used) return null;
  const ledger = openLedger(workspace, { readonly: true });
  try {
    const { executionId } = (used ? loadApprovalConsumed({ workspace, agentId, approvalRequestId }) : null) ?? {};
    return used ? executionId ? byReceipts(ledger, workspace, item, executionId) : BAD_RECORD : bySessionRows(ledger, workspace, item);
  } finally { ledger.close(); }
}

/** Whether the people here can still complete the yes. The person who asked does not count where the rules want different people. */
function tooFewPeople({ people }: RulesInForce, { request, quorum, decisions }: ApprovalInboxItem): boolean {
  if (people === null || terminalApproverAllowed(request)) return false;
  const open = people.filter((person) => person.roles.some((role) => request.rolesAllowed.includes(role))
    && !(request.requireDistinctUsers && (isApprovalInitiator(request, person) || decisions.some((row) => row.userId === person.userId))));
  return open.length < (request.requireDistinctUsers ? quorum.required - quorum.received : 1);
}

function peopleLeft({ quorum }: ApprovalInboxItem): string {
  const left = quorum.required - quorum.received;
  if (quorum.received === 0) return left === 1 ? "one person says yes" : `${left === 2 ? "two" : left} people say yes`;
  return left > 1 ? `${left} more people say yes` : quorum.required === 2 ? "the second person says yes" : "one more person says yes";
}

/** The newest answer was a yes that does not count: a dry run, or a person this question does not ask. */
function yesThatDoesNotCount({ request, decisions, quorum }: ApprovalInboxItem): string {
  const last = decisions.at(-1);
  if (last === undefined) return "";
  if (last.decision === "APPROVE_SIMULATE") return "A yes to a dry run does not count. ";
  const before = evaluateApprovalQuorum({ request, decisions: countedApprovalDecisions(decisions.slice(0, -1)) });
  return before.received < quorum.received ? "" : "The last yes does not count under the rules of this question. ";
}

/** A question that still waits (`open`), or has its complete yes and no record of a run. */
function inForce(workspace: string, item: ApprovalInboxItem, open: boolean): ApprovalOutcome {
  const { request } = item, path = askedBy(item), happened = open ? "waiting" : "allowed";
  const rules = rulesInForce(workspace, request.agentId);
  // A question about a small change can carry the stricter kind of its chat. What a yes does depends on the tool itself.
  const actionClass = (path === "agent" ? rules.tools?.tools.allowedTools.find((tool) => tool.name === request.toolName)?.actionClass : undefined) ?? request.actionClass;
  const kind = kindOutcomes(rules, [actionClass])[0]!;
  if (!item.contextIntegrity.valid) return { afterYes: "refused", happened: "ended", sentence: !item.chainIntegrity.valid
    ? "It does not run, because AMC could not check the answers to this question. The agent has to ask again."
    : kind.afterYes === "refused" ? kind.sentence : "It does not run any more, because the rules changed after it was asked. The agent has to ask again." };
  const stops = rules.governor().freeze.actionClasses;
  if (stoppedCall(request, stops) || stoppedCall({ ...request, actionClass }, stops)) {
    return { afterYes: "refused", happened, sentence: "It does not run now, because work is stopped." };
  }
  if (request.effectiveMode === "SIMULATE") return { afterYes: "simulated", happened, sentence: `AMC only simulates it, also after a yes${path === "toolhub" ? ", because it came through ToolHub" : ""}.` };
  // What refuses a kind refuses it on every path. Whether a yes runs it, ToolHub and hooks have decided for themselves.
  if (kind.afterYes !== "runs" && (path === "agent" || kind.afterYes !== "simulated")) return { afterYes: kind.afterYes, happened, sentence: kind.sentence };
  const beyond = toolRefusal(rules.own, workspace, request.toolName);
  if (beyond !== null) return { afterYes: "refused", happened, sentence: `It does not run. ${beyond}` };
  const afterYes = path === "agent" ? "runs" : "next_step", note = folderNote(rules.own, [request.toolName]);
  if (open) {
    const who = peopleLeft(item);
    return { afterYes, happened, sentence: `${yesThatDoesNotCount(item)}${path === "hook" ? `When ${who}, AMC lets this call through once. The other program has to send it again.`
      : `It runs when ${who}${path === "toolhub" ? " and the agent sends it again" : ""}.`}${note}${tooFewPeople(rules, item) ? ` ${TOO_FEW_PEOPLE}` : ""}` };
  }
  if (path === "toolhub") return { afterYes, happened, sentence: `AMC allows it once. It runs when the agent sends it again.${note}` };
  if (path === "hook") return { afterYes, happened, sentence: `AMC lets it through once, when the other program sends it again.${note}` };
  if (request.requiredApprovals === 0) return { afterYes, happened, sentence: `${kind.outcome === "runs" ? "It runs on its own." : NOBODY_ASKED}${note}` };
  const minutes = Math.max(1, Math.ceil((request.expiresTs - Date.now()) / 60_000));
  return { afterYes, happened, sentence: `It can run now. The yes counts for ${minutes} more minute${minutes === 1 ? "" : "s"}.${note}` };
}

function outcomeOf(workspace: string, item: ApprovalInboxItem): ApprovalOutcome | null {
  const { request, status } = item;
  if (askedBy(item) === null) return null;
  if (status === "DENIED") return ended("It does not run, because a person said no.");
  if (status === "CANCELLED") return ended("It did not run. The question was taken back.");
  if (status === "PENDING") return inForce(workspace, item, true);
  if (status === "CONSUMED") return recorded(workspace, item);
  if (status === "QUORUM_MET") return recorded(workspace, item) ?? inForce(workspace, item, false);
  const given = [...countedApprovalDecisions(item.decisions), ...item.decisions.filter((row) => row.standing !== undefined || row.editor !== undefined)];
  const votes = evaluateApprovalQuorum({ request: { ...request, status: "PENDING" }, decisions: given, now: request.createdTs });
  if (votes.status === "QUORUM_MET") return recorded(workspace, item) ?? { afterYes: null, happened: "unclear", sentence: "The yes is too old now. AMC has no record that a call used it." };
  return ended(votes.received > 0 ? "It did not run. Too few people said yes in time." : "It did not run. Nobody answered in time.");
}

/** Null for a question that is not about a tool call. Never throws: the answer it belongs to is already recorded. */
export function approvalOutcome(workspace: string, item: ApprovalInboxItem): ApprovalOutcome | null {
  try { return outcomeOf(workspace, item); } catch { return UNCHECKED; }
}

/** The same for one question by its id, as fields to put beside an answer. */
export function approvalOutcomeFields(workspace: string, agentId: string, approvalRequestId: string): Partial<ApprovalOutcome> {
  try { return approvalOutcome(workspace, getApprovalInboxItem({ workspace, agentId, approvalRequestId })) ?? {}; } catch { return UNCHECKED; }
}
