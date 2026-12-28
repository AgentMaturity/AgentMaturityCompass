/**
 * Whether a yes for a chat still holds, read anew each time. A step that ran on one has its own signed question and its own
 * signed answer. That answer says that nobody signed in for it, and it names the record of the yes. So it counts only here,
 * and only while the record still holds. Every reader that asks for the answers of a person leaves it out by itself.
 */
import { listApprovalDecisions, countedApprovalDecisions } from "../approvalChainStore.js";
import { currentToolVotes } from "../approvalEligibility.js";
import { readSinceYes } from "../../enforce/ownChatInput.js";
import { approvalRuleForCall } from "../../rules/callRule.js";
import { loadApprovalPolicy } from "../approvalPolicyEngine.js";
import { terminalApproverAllowed } from "../approvalQuorum.js";
import { answeredInEditor } from "../editorYes.js";
import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvalSchemas.js";
import { ordinaryWorkspace } from "../../studio/regulatedWorkspace.js";
import type { ActionClass } from "../../types.js";
import { isSmallChange, namedInFolder, ownsAlone, smallChangesStand, type SmallChangesGiver } from "./smallChanges.js";
import { loadStandingYes, rulesFingerprint, standingYesEnded, type StandingYes } from "./record.js";

type Rule = Pick<ApprovalRequestRecord, "requiredApprovals" | "requireDistinctUsers" | "rolesAllowed">;

/** One yes is enough. From a terminal the rule must also leave it to the person who sits there. */
export const oneYesIsEnough = (rule: Rule, terminal: boolean): boolean =>
  terminal ? terminalApproverAllowed(rule) : rule.requiredApprovals <= 1 && !rule.requireDistinctUsers;

/** The question comes from AMC's own chat, and nothing about it needs more than one plain yes. */
export function plainQuestion(request: ApprovalRequestRecord): boolean {
  return request.intentId.startsWith("apr_") && request.requestedMode === "EXECUTE" && request.effectiveMode === "EXECUTE"
    && (request.actionClass === "WRITE_LOW" || request.actionClass === "WRITE_HIGH")
    && request.esignRequirement === undefined && request.requiredAssurancePacks === undefined;
}

const COVERED: Readonly<Record<StandingYes["covers"], (workspace: string, record: StandingYes, request: ApprovalRequestRecord) => boolean>> = {
  step: (_, record, request) => request.toolName === record.toolName,
  "small-changes": (workspace, { sessionId }, request) => isSmallChange(namedInFolder(workspace, sessionId, request)),
  commands: (_, __, request) => request.toolName === "bash"
};
/** The question is one that this yes covers, as far as the signed question can say it. grant.ts reads the words of a step and of a command. */
const isCovered = (workspace: string, record: StandingYes, request: ApprovalRequestRecord): boolean => request.agentId === record.agentId && request.actionClass === record.actionClass
  && COVERED[record.covers](workspace, record, request);
export const REGULATED = "This folder is for regulated work, so AMC asks each time.";
const ONE_OWNER = "Only the one owner of a folder can let the commands of a chat run.";
/** The folder and the person behind a yes for commands: an ordinary folder with one owner, and this is the owner. Null, or why it does not stand. */
export function commandsStand(workspace: string, giver: SmallChangesGiver): string | null {
  return !ordinaryWorkspace(workspace) ? REGULATED : ownsAlone(workspace, giver) ? null : ONE_OWNER;
}
/** What such a yes stands on beside the rules: an owner's permission for the folder, or the one owner of it. */
const STANDS: Readonly<Record<StandingYes["covers"], (workspace: string, record: StandingYes) => boolean>> = {
  step: () => true, "small-changes": (workspace, record) => ordinaryWorkspace(workspace) && smallChangesStand(workspace, record), commands: (workspace, { givenBy }) => commandsStand(workspace, givenBy) === null
};
/** Whose answers do not end it, and that the folder cannot switch the end off for commands. */
const reads = ({ covers, toolName }: StandingYes): Parameters<typeof readSinceYes>[3] => ({ step: { ownTool: toolName }, "small-changes": {}, commands: { always: true } })[covers];

/** What the person signed: the answer to a question that they read, or for small changes allowed before a question the record itself. */
function signedYes(workspace: string, { agentId, approvalRequestId, approvalDecisionId, givenBy }: StandingYes): Pick<ApprovalDecisionRecord, "decision" | "authentication" | "userId" | "roles"> | null {
  if (approvalRequestId === null) return { decision: "APPROVE_EXECUTE", ...givenBy };
  const yes = listApprovalDecisions({ workspace, agentId, approvalRequestId }).find((row) => row.approvalDecisionId === approvalDecisionId);
  return yes?.decision === "APPROVE_EXECUTE" && yes.userId === givenBy.userId && yes.authentication === givenBy.authentication ? yes : null;
}

/** The roles with which the person's yes would count for this question today, or null when it does not hold any more. A text from outside ends it. Without a question: whether it holds at all. */
export function voteOfStandingYes(workspace: string, record: StandingYes, request: ApprovalRequestRecord | null, now = Date.now()): Pick<ApprovalDecisionRecord, "roles"> | null {
  const vote = voteBeforeReading(workspace, record, request, now);
  return vote === null || readSinceYes(workspace, record.sessionId, Date.parse(record.from), reads(record)) ? null : vote;
}

/** The same without a look at what the chat read since then. Only for the sentence that says why AMC asks again. */
export function voteBeforeReading(workspace: string, record: StandingYes, request: ApprovalRequestRecord | null, now = Date.now()): Pick<ApprovalDecisionRecord, "roles"> | null {
  const terminal = record.givenBy.authentication === "terminal";
  if ((request !== null && (!plainQuestion(request) || !isCovered(workspace, record, request) || !oneYesIsEnough(request, terminal)))
    || now < Date.parse(record.from) || now >= Date.parse(record.until) || standingYesEnded(workspace, record.standingId)
    || !STANDS[record.covers](workspace, record)) return null;
  const today = approvalRuleForCall(loadApprovalPolicy(workspace), request ?? { toolName: record.toolName, actionClass: record.actionClass as ActionClass }), yes = signedYes(workspace, record);
  if (yes === null || !oneYesIsEnough(today, terminal) || rulesFingerprint(workspace, record.agentId) !== record.rulesSha256) return null;
  // The account of the person is read again each time, with its roles of today.
  const { intentId, rolesAllowed } = request ?? { intentId: "apr_", rolesAllowed: today.rolesAllowed }, [vote] = currentToolVotes(workspace, { intentId, rolesAllowed }, [yes]);
  const roles = vote?.roles.filter((role) => rolesAllowed.includes(role) && today.rolesAllowed.includes(role)) ?? [];
  return roles.length === 0 ? null : { roles };
}

/** Whether this answer, or the answer that is about to be written, stands on a yes for the chat that holds now. */
export function standsOnYes(workspace: string, request: ApprovalRequestRecord,
  row: Pick<ApprovalDecisionRecord, "standing" | "userId" | "authentication" | "requestDigestSha256" | "decision">): boolean {
  if (row.standing === undefined || row.authentication !== "self-asserted" || row.decision !== "APPROVE_EXECUTE"
    || row.requestDigestSha256 !== approvalRequestBindingDigest(request)) return false;
  try {
    const record = loadStandingYes(workspace, row.standing.record);
    return record !== null && record.stepSha256 === row.standing.fingerprint && record.givenBy.userId === row.userId
      && voteOfStandingYes(workspace, record, request) !== null;
  } catch { return false; }
}

/** The answers that count for this question now: those of people, those that stand on a yes for the chat, and those from an editor that may send them. */
export function countedVotes(workspace: string, request: ApprovalRequestRecord, rows: readonly ApprovalDecisionRecord[]): ApprovalDecisionRecord[] {
  const counted = new Set(countedApprovalDecisions(rows));
  return rows.filter((row) => counted.has(row) || standsOnYes(workspace, request, row) || answeredInEditor(workspace, request, row));
}
