/**
 * "Yes, for this chat": who may give one, for which step, and the answer that AMC writes when the same step comes again.
 * It covers one command, word for word and in the same folder, in one chat. What the AI says about the command and its time
 * limit do not count, because it writes them anew each time. A yes for small changes covers every small change of one chat,
 * once an owner has allowed that for this folder.
 */
import { randomUUID } from "node:crypto";
import { readShellCommand } from "../../enforce/shellCommandJudge.js";
import { publishSignedRecord } from "../../governor/boundRecords.js";
import { nativeShellReadiness } from "../../sandbox/nativeShellGate.js";
import { callMatchesRequest, describeReportedCall, type ReportedCall } from "../../setup/nativeApprovalPreview.js";
import { insideWorkspace } from "../../tools/builtin/workspacePath.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { loadApprovalRequestRecord } from "../approvalChainStore.js";
import { decideApprovalForIntent } from "../approvalEngine.js";
import { GIT_ABOVE, gitBeginsAbove } from "../../rules/commandSites.js";
import { alwaysAsks, deletesOrSends } from "../../rules/commandQuestions.js";
import { approvalRuleForCall } from "../../rules/callRule.js";
import { namedOwnerRefusal } from "../../rules/ownYes.js";
import { copyOfChat } from "../../session/chatCopyRow.js";
import { loadApprovalPolicy } from "../approvalPolicyEngine.js";
import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvalSchemas.js";
import { oneYesIsEnough, plainQuestion, voteBeforeReading, voteOfStandingYes } from "./match.js";
import { instructsAnAi, isSmallChange, namedInFolder, ownsAlone, smallChangesPermission, type SmallChangesGiver } from "./smallChanges.js";
import { endStandingYes, listStandingYes, parseStandingYes, rulesFingerprint, standingDir, STANDING_YES_MS, type StandingYes } from "./record.js";

/** A step as the chat asked about it. */
export interface AskedStep {
  readonly sessionId: string;
  readonly call: ReportedCall;
  /** The chat says so in the signed row of its question: neither its way of asking nor a rule wants a person for each step. */
  readonly mayStand: boolean;
}

export const EACH_TIME = "This needs more than one yes, so AMC asks each time.";
const NOT_A_COMMAND = "Only a command can have a yes for the whole chat. AMC asks for everything else each time.";
export const UNREAD = "AMC cannot read this command whole, so it asks each time.";
export const SENDS = "This deletes, moves or sends. AMC asks each time.";
export const NO_FENCE = "This command runs without a fence, so AMC asks each time.";
export const RULE = "This chat or a rule asks a person each time.";

export const NOT_SMALL = "AMC asks each time before a change like this one.";
export const MORE_PEOPLE = "The rules of this folder ask more people about each change.";
export const STRICT = "The rules of this folder ask before every step.";
export const ASK_OWNER = "An owner can allow this on the page House rules, under Small changes without a question.";
const NOT_YOURS = "Your account may not say yes to changes in this folder.";
/** Why nobody can allow it now, in words for the person. */
export class StandingRefusal extends Error {}
export type Covers = StandingYes["covers"];

/** The command and the folder of a call, or null when it is not a plain command. */
export function shellStep(call: ReportedCall): { command: string; workdir: string } | null {
  if (call.toolName !== "bash") return null;
  try {
    const args: Record<string, unknown> = { ...(call.arguments ?? JSON.parse(call.rawArguments ?? "{}") as Record<string, unknown>) };
    const { command, workdir = ".", description: _said, timeoutMs: _limit, ...more } = args;
    return typeof command === "string" && typeof workdir === "string" && Object.keys(more).length === 0 ? { command, workdir } : null;
  } catch { return null; }
}

/** The fingerprint of this step in this chat, or null when the call is not a command or not the one that the question names. */
function stepFingerprint(workspace: string, request: ApprovalRequestRecord, { sessionId, call }: AskedStep): string | null {
  const step = shellStep(call);
  if (step === null || !callMatchesRequest(workspace, request, call)) return null;
  try {
    return sha256Hex(canonicalize({ v: 1, sessionId, agentId: request.agentId, toolName: request.toolName, actionClass: request.actionClass,
      command: step.command, folder: insideWorkspace(workspace, step.workdir).full }));
  } catch { return null; }
}

/** Why AMC asks each time before this command, whoever says yes, in words for the person. Null: one yes can cover it for a whole chat, or for a goal. */
export function commandAsksEachTime(workspace: string, call: ReportedCall): string | null {
  const step = shellStep(call);
  if (step === null) return NOT_A_COMMAND;
  if (alwaysAsks(workspace, step)) return RULE;
  const reading = readShellCommand(step.command);
  if (reading.unread !== null || !describeReportedCall(workspace, call)?.complete) return UNREAD;
  if (reading.commands.some(({ words }) => deletesOrSends(words))) return SENDS;
  if (gitBeginsAbove(workspace, step.command)) return GIT_ABOVE;
  return nativeShellReadiness(workspace).decision === "confined" ? null : NO_FENCE;
}

/** Why this step gets no yes for the whole chat, in words for the person, or null when it can have one. */
export function chatYesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, terminal: boolean): string | null {
  if (shellStep(asked.call) === null) return NOT_A_COMMAND;
  if (!plainQuestion(request) || !oneYesIsEnough(request, terminal)
    || !oneYesIsEnough(approvalRuleForCall(loadApprovalPolicy(workspace), request), terminal)) return EACH_TIME;
  if (!asked.mayStand) return RULE;
  return commandAsksEachTime(workspace, asked.call) ?? (stepFingerprint(workspace, request, asked) === null ? UNREAD : null);
}

/** Nobody else has to agree. In a copy of the folder the terminal decides this only where it may make a rule less strict (rules/ownYes.ts). Else an owner allows it on the page. */
const needsNobodyElse = (workspace: string, giver: SmallChangesGiver, inCopy: boolean): boolean =>
  ownsAlone(workspace, giver) && (!inCopy || giver.authentication !== "terminal" || namedOwnerRefusal(workspace) === null);

/** The same for all small changes of the chat. `giver`: the person who would say yes. `allows`: an owner allows them for this folder together with this yes. */
export function smallChangesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, giver: SmallChangesGiver, allows = false): string | null {
  const terminal = giver.authentication === "terminal", named = namedInFolder(workspace, asked.sessionId, request);
  // A copy has instruction files of its own, and those of the folder count for the work that comes back.
  if (!plainQuestion(request) || !isSmallChange(named) || instructsAnAi(workspace, request.files) || (named !== request && instructsAnAi(workspace, named.files))) return NOT_SMALL;
  if (!oneYesIsEnough(request, terminal) || !oneYesIsEnough(approvalRuleForCall(loadApprovalPolicy(workspace), request), terminal)) return MORE_PEOPLE;
  if (!asked.mayStand) return STRICT;
  return allows || smallChangesPermission(workspace) !== null || needsNobodyElse(workspace, giver, copyOfChat(workspace, asked.sessionId) !== undefined) ? null : ASK_OWNER;
}
const chatFingerprint = ({ sessionId }: Pick<AskedStep, "sessionId">, agentId: string): string => sha256Hex(canonicalize({ v: 1, sessionId, agentId, covers: "small-changes" }));

const newId = (): string => `syes_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

/** Writes the record behind a yes that the person has just given to this question. `yes` is that signed answer. */
export async function giveYesForChat(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, yes: ApprovalDecisionRecord, covers: Covers = "step"): Promise<StandingYes> {
  const terminal = yes.authentication === "terminal", small = covers === "small-changes";
  const refusal = small ? smallChangesRefusal(workspace, request, asked, { userId: yes.userId, authentication: terminal ? "terminal" : "authenticated" }) : chatYesRefusal(workspace, request, asked, terminal);
  const stepSha256 = refusal !== null ? null : small ? chatFingerprint(asked, request.agentId) : stepFingerprint(workspace, request, asked);
  if (stepSha256 === null || yes.decision !== "APPROVE_EXECUTE" || yes.approvalRequestId !== request.approvalRequestId) throw new Error(refusal ?? UNREAD);
  const now = Date.now();
  const record = parseStandingYes({ schema: "amc.standing-yes/v1", standingId: newId(),
    sessionId: asked.sessionId, agentId: request.agentId, covers, permissionId: small ? smallChangesPermission(workspace)?.permissionId ?? null : null,
    toolName: request.toolName, actionClass: request.actionClass, stepSha256, rulesSha256: rulesFingerprint(workspace, request.agentId), approvalRequestId: request.approvalRequestId, approvalDecisionId: yes.approvalDecisionId,
    givenBy: { userId: yes.userId, username: yes.username, roles: yes.roles, authentication: yes.authentication },
    from: new Date(now).toISOString(), until: new Date(now + STANDING_YES_MS).toISOString() });
  return publish(workspace, record, request);
}

async function publish(workspace: string, record: StandingYes, request: ApprovalRequestRecord | null): Promise<StandingYes> {
  if (voteOfStandingYes(workspace, record, request, Date.parse(record.from)) === null) throw new Error(EACH_TIME);
  await audit(workspace, "STANDING_YES_GIVEN", record, record.givenBy.username);
  await publishSignedRecord(workspace, standingDir(workspace), record.standingId, record, "standing-yes");
  return record;
}

type Giver = StandingYes["givenBy"];
/** Files are AMC's own tools, so this is the question that a yes before any question stands for. */
const ANY_SMALL_CHANGE = { toolName: "fs.write", actionClass: "WRITE_LOW" } as const;
/** Why this person cannot allow the small changes of a chat before the AI asks for one, or null when they can. `inCopy`: the chat works in a copy of the folder. */
export function smallChangesAheadRefusal(workspace: string, { userId, roles, authentication }: Pick<Giver, "userId" | "roles" | "authentication">, inCopy = false): string | null {
  const rule = approvalRuleForCall(loadApprovalPolicy(workspace), ANY_SMALL_CHANGE);
  if (!oneYesIsEnough(rule, authentication === "terminal")) return MORE_PEOPLE;
  if (!roles.some((role) => rule.rolesAllowed.includes(role))) return NOT_YOURS;
  return smallChangesPermission(workspace) === null && !needsNobodyElse(workspace, { userId, authentication }, inCopy) ? ASK_OWNER : null;
}

/** The yes for the small changes of one chat before the AI asks for one. The caller has checked that it is this person's chat, and that it does not ask before everything. */
export async function giveSmallChangesAhead(workspace: string, { sessionId, agentId }: { readonly sessionId: string; readonly agentId: string }, givenBy: Giver): Promise<StandingYes> {
  const held = standingYesNow(workspace, sessionId).find(({ record }) => record.covers === "small-changes" && record.givenBy.userId === givenBy.userId);
  if (held !== undefined) return held.record;
  const refusal = smallChangesAheadRefusal(workspace, givenBy, copyOfChat(workspace, sessionId) !== undefined), now = Date.now();
  if (refusal !== null) throw new StandingRefusal(refusal);
  return publish(workspace, parseStandingYes({ schema: "amc.standing-yes/v1", standingId: newId(), sessionId, agentId, covers: "small-changes", permissionId: smallChangesPermission(workspace)?.permissionId ?? null,
    ...ANY_SMALL_CHANGE, stepSha256: chatFingerprint({ sessionId }, agentId), rulesSha256: rulesFingerprint(workspace, agentId), approvalRequestId: null, approvalDecisionId: null, givenBy,
    from: new Date(now).toISOString(), until: new Date(now + STANDING_YES_MS).toISOString() }), null);
}

/** Ends a yes for the chat at once. False when AMC could not sign or record the end; the yes is over all the same. */
export async function endYesForChat(workspace: string, record: StandingYes, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, record.standingId, endedBy);
  try { await audit(workspace, "STANDING_YES_ENDED", record, endedBy); } catch { return false; }
  return signed;
}

/** Whoever chooses to be asked before everything takes back what ran without a question in this chat. It does not come back with the usual way. `only`: a stop ends the small changes. */
export async function endYesesOfChat(workspace: string, sessionId: string, endedBy: string, only?: Covers): Promise<void> {
  for (const record of listStandingYes(workspace)) if (record.sessionId === sessionId && (only === undefined || record.covers === only)) await endYesForChat(workspace, record, endedBy);
}

/** The row names the record and the fingerprint of the step, never its words. */
async function audit(workspace: string, auditType: string, record: StandingYes, username: string): Promise<void> {
  const { writeStudioAuditEvent } = await import("../../studio/studioAudit.js");
  writeStudioAuditEvent({ workspace, auditType, severity: "MEDIUM", agentId: record.agentId, payload: { standingId: record.standingId,
    chatSessionId: record.sessionId, covers: record.covers, toolName: record.toolName, actionClass: record.actionClass, stepSha256: record.stepSha256,
    approvalRequestId: record.approvalRequestId, until: record.until, username } });
}

export interface StandingStep {
  readonly record: StandingYes;
  /** Null for small changes that the person allowed before the AI asked. */
  readonly request: ApprovalRequestRecord | null;
}

/** The yeses that hold now, with the question each one stands on. What they cover is in the signed chat, not here. */
export function standingYesNow(workspace: string, sessionId?: string): StandingStep[] {
  return listStandingYes(workspace).flatMap((record) => {
    if (sessionId !== undefined && record.sessionId !== sessionId) return [];
    try {
      const request = record.approvalRequestId === null ? null : loadApprovalRequestRecord({ workspace, agentId: record.agentId, approvalRequestId: record.approvalRequestId, requireValidSignature: true });
      return voteOfStandingYes(workspace, record, request) === null ? [] : [{ record, request }];
    } catch { return []; }
  });
}

/** The yes for this chat that covers this step, or null. `vote` says whether one still counts. */
function yesFor(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, vote: typeof voteOfStandingYes): StandingYes | null {
  const records = listStandingYes(workspace).filter((row) => row.sessionId === asked.sessionId && row.agentId === request.agentId);
  if (records.length === 0) return null;
  const step = stepFingerprint(workspace, request, asked), chat = chatFingerprint(asked, request.agentId);
  return records.find((row) => row.stepSha256 === (row.covers === "step" ? step : chat) && vote(workspace, row, request) !== null) ?? null;
}

/** AMC asks although this step had a yes for the chat, because the chat read something from outside since then. */
export function readingEndedYes(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): boolean {
  try { return yesFor(workspace, request, asked, voteBeforeReading) !== null && yesFor(workspace, request, asked, voteOfStandingYes) === null; }
  catch { return false; }
}

/**
 * Answers a new question when the same step has a yes for this chat that still holds. The answer is signed and names that
 * yes. False: nothing was answered, so a person is asked as always. Any doubt is such a case.
 */
export function answerOnStandingYes(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): boolean {
  try {
    const record = yesFor(workspace, request, asked, voteOfStandingYes);
    if (record === null || (record.covers === "step" ? chatYesRefusal(workspace, request, asked, record.givenBy.authentication === "terminal") : smallChangesRefusal(workspace, request, asked, record.givenBy)) !== null) return false;
    const { userId, username } = record.givenBy, vote = voteOfStandingYes(workspace, record, request);
    if (vote === null) return false;
    const { approval } = decideApprovalForIntent({ workspace, agentId: request.agentId, approvalId: request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
      reason: record.covers === "step" ? "The same step has a yes for this chat." : "Small changes have a yes for this chat.", userId, username, userRoles: vote.roles, reviewerAuthentication: "self-asserted",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request),
      standing: { record: record.standingId, fingerprint: record.stepSha256, since: Date.parse(record.from) } });
    return approval.status === "QUORUM_MET";
  } catch { return false; }
}
