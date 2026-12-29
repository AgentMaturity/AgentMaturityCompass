/**
 * "Yes, for this chat": who may give one, for which step, and the answer that AMC writes when the same step comes again.
 * It covers one command, word for word and in the same folder, in one chat. What the AI says about the command and its time
 * limit do not count, because it writes them anew each time. Or it covers one tool of one tool program, whatever the AI asks
 * there, when a person reviewed that tool as a small change. A yes for small changes covers every small change of one chat,
 * once an owner has allowed that for this folder. A yes for commands covers the commands of one chat that keep no question of
 * their own, for the one owner of a folder.
 */
import { randomUUID } from "node:crypto";
import { AFTER_YES } from "../../enforce/ownChatInput.js";
import { readChatCommand, readShellCommand } from "../../enforce/shellCommandJudge.js";
import { secretKinds } from "../../evidence/secretKinds.js";
import { evidenceWithOpenedMetadata } from "../../ledger/encryption/ledgerCipher.js";
import { readNativeSessionEvents } from "../../session/readNativeSessionEvents.js";
import { publishSignedRecord } from "../../governor/boundRecords.js";
import { nativeShellReadiness } from "../../sandbox/nativeShellGate.js";
import { callMatchesRequest, describeReportedCall, type ReportedCall } from "../../setup/nativeApprovalPreview.js";
import { ordinaryWorkspace } from "../../studio/regulatedWorkspace.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../../toolhub/toolhubValidators.js";
import { insideWorkspace } from "../../tools/builtin/workspacePath.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { loadApprovalRequestRecord } from "../approvalChainStore.js";
import { decideApprovalForIntent } from "../approvalEngine.js";
import { GIT_ABOVE, gitBeginsAbove } from "../../rules/commandSites.js";
import { alwaysAsks, chatKeepsQuestion, deletesOrSends } from "../../rules/commandQuestions.js";
import { approvalRuleForCall } from "../../rules/callRule.js";
import { loadApprovalPolicy } from "../approvalPolicyEngine.js";
import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvalSchemas.js";
import { commandsHereRefusal } from "./commands.js";
import { oneYesIsEnough, plainQuestion, REGULATED, voteBeforeReading, voteOfStandingYes } from "./match.js";
import { instructsAnAi, isSmallChange, namedInFolder, ownsAlone, smallChangesPermission, type SmallChangesGiver } from "./smallChanges.js";
import { endStandingYes, listStandingYes, parseStandingYes, rulesFingerprint, standingDir, STANDING_YES_MS, standingYesEnded, type StandingYes } from "./record.js";

/** A step as the chat asked about it. */
export interface AskedStep {
  readonly sessionId: string;
  readonly call: ReportedCall;
  /** The chat says so in the signed row of its question: neither its way of asking nor a rule wants a person for each step. */
  readonly mayStand: boolean;
  /** It runs on in the background while the AI goes on. */
  readonly background?: boolean;
}

export const EACH_TIME = "This needs more than one yes, so AMC asks each time.";
const NO_SUCH_STEP = "A step like this can have no yes for the whole chat, so AMC asks each time.";
const NOT_WHOLE = "AMC cannot show this step whole, so it asks each time.";
const HOLDS_A_KEY = "Something in this step looks like a key, so AMC asks each time.";
export const UNREAD = "AMC cannot read this command whole, so it asks each time.";
export const SENDS = "This deletes, moves or sends. AMC asks each time.";
export const NO_FENCE = "This command runs without a fence, so AMC asks each time.";
export const RULE = "This chat or a rule asks a person each time.";
const BACKGROUND = "What runs on in the background asks each time.";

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

/** The tool program of a tool that a person reviewed as a small change, as the signed list names both now, or null. What a program says about its own tools does not count. */
export function reviewedProgram(workspace: string, toolName: string): { readonly id: string; readonly name: string } | null {
  const { signatureValid, config } = loadVerifiedToolsConfigSnapshot(workspace), tool = signatureValid && config !== null ? findToolDefinition(config, toolName) : null;
  return tool?.context?.kind === "mcp" && tool.actionClass === "WRITE_LOW" && tool.requireExecTicket !== true ? tool.context.server : null;
}

/** The fingerprint of this step in this chat, or null when the call can have none or is not the one that the question names. For a tool of a program the words that go there are no part of it. */
function stepFingerprint(workspace: string, request: ApprovalRequestRecord, { sessionId, call }: AskedStep): string | null {
  if (!callMatchesRequest(workspace, request, call)) return null;
  const step = shellStep(call), which = { v: 1, sessionId, agentId: request.agentId, toolName: request.toolName, actionClass: request.actionClass };
  try {
    if (step !== null) return sha256Hex(canonicalize({ ...which, command: step.command, folder: insideWorkspace(workspace, step.workdir).full }));
    const program = reviewedProgram(workspace, request.toolName);
    return program === null || request.actionClass !== "WRITE_LOW" ? null : sha256Hex(canonicalize({ ...which, program }));
  } catch { return null; }
}

const holdsAKey = ({ rawArguments, arguments: read }: ReportedCall): boolean => secretKinds(rawArguments ?? JSON.stringify(read ?? {}), "").length > 0;

/** The part that only counts for a tool of a tool program. What the AI asks there leaves AMC, so AMC looks at the words each time although the yes does not name them. */
function toolRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): string | null {
  if (!ordinaryWorkspace(workspace)) return REGULATED;
  if (stepFingerprint(workspace, request, asked) === null || !describeReportedCall(workspace, asked.call).complete) return NOT_WHOLE;
  return holdsAKey(asked.call) ? HOLDS_A_KEY : null;
}

/** Why AMC asks each time before this command, whoever says yes, in words for the person. Null: one yes can cover it for a whole chat, or for a goal. */
export function commandAsksEachTime(workspace: string, call: ReportedCall, read = readShellCommand): string | null {
  const step = shellStep(call);
  if (step === null) return NO_SUCH_STEP;
  if (alwaysAsks(workspace, step)) return RULE;
  const reading = read(step.command);
  if (reading.unread !== null || !describeReportedCall(workspace, call)?.complete) return UNREAD;
  if (reading.commands.some(({ words }) => deletesOrSends(words))) return SENDS;
  if (gitBeginsAbove(workspace, step.command)) return GIT_ABOVE;
  return nativeShellReadiness(workspace).decision === "confined" ? null : NO_FENCE;
}

/** Why this step gets no yes for the whole chat, in words for the person, or null when it can have one. */
export function chatYesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, terminal: boolean, read = readShellCommand): string | null {
  const command = shellStep(asked.call) !== null;
  if (!command && reviewedProgram(workspace, request.toolName) === null) return NO_SUCH_STEP;
  if (!plainQuestion(request) || !oneYesIsEnough(request, terminal)
    || !oneYesIsEnough(approvalRuleForCall(loadApprovalPolicy(workspace), request), terminal)) return EACH_TIME;
  if (!asked.mayStand) return RULE;
  if (!command) return toolRefusal(workspace, request, asked);
  return commandAsksEachTime(workspace, asked.call, read) ?? (stepFingerprint(workspace, request, asked) === null ? UNREAD : null);
}

/** The same for all small changes of the chat. `giver`: the person who would say yes. `allows`: an owner allows them for this folder together with this yes. */
export function smallChangesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, giver: SmallChangesGiver, allows = false): string | null {
  if (!ordinaryWorkspace(workspace)) return REGULATED;
  const terminal = giver.authentication === "terminal", named = namedInFolder(workspace, asked.sessionId, request);
  // A copy has instruction files of its own, and those of the folder count for the work that comes back.
  if (!plainQuestion(request) || !isSmallChange(named) || instructsAnAi(workspace, request.files) || (named !== request && instructsAnAi(workspace, named.files))) return NOT_SMALL;
  if (!oneYesIsEnough(request, terminal) || !oneYesIsEnough(approvalRuleForCall(loadApprovalPolicy(workspace), request), terminal)) return MORE_PEOPLE;
  if (!asked.mayStand) return STRICT;
  return allows || smallChangesPermission(workspace) !== null || ownsAlone(workspace, giver) ? null : ASK_OWNER;
}

/** The same for the commands of the whole chat: first this line, with each command in it, then the folder, the person and the chat (commands.ts). A yes is given and matched by this one judgement. */
export function commandsRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, giver: SmallChangesGiver): string | null {
  const step = shellStep(asked.call);
  if (step === null) return NO_SUCH_STEP;
  return chatYesRefusal(workspace, request, asked, giver.authentication === "terminal", readChatCommand) ?? chatKeepsQuestion(workspace, step)
    ?? (holdsAKey(asked.call) ? HOLDS_A_KEY : commandsHereRefusal(workspace, request, asked.sessionId, giver));
}

/** Why a yes of this kind does not cover this step, or null. */
function refusalOf(covers: Covers, workspace: string, request: ApprovalRequestRecord, asked: AskedStep, giver: SmallChangesGiver): string | null {
  switch (covers) {
    case "step": return chatYesRefusal(workspace, request, asked, giver.authentication === "terminal");
    case "small-changes": return smallChangesRefusal(workspace, request, asked, giver);
    case "commands": return commandsRefusal(workspace, request, asked, giver);
  }
}
const chatFingerprint = ({ sessionId }: Pick<AskedStep, "sessionId">, agentId: string, covers: Exclude<Covers, "step">): string => sha256Hex(canonicalize({ v: 1, sessionId, agentId, covers }));

const newId = (): string => `syes_${randomUUID().replace(/-/g, "").slice(0, 24)}`;

/** Writes the record behind a yes that the person has just given to this question. `yes` is that signed answer. */
export async function giveYesForChat(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, yes: ApprovalDecisionRecord, covers: Covers = "step"): Promise<StandingYes> {
  const refusal = refusalOf(covers, workspace, request, asked, { userId: yes.userId, authentication: yes.authentication === "terminal" ? "terminal" : "authenticated" });
  const stepSha256 = refusal !== null ? null : covers === "step" ? stepFingerprint(workspace, request, asked) : chatFingerprint(asked, request.agentId, covers);
  if (stepSha256 === null || yes.decision !== "APPROVE_EXECUTE" || yes.approvalRequestId !== request.approvalRequestId) throw new Error(refusal ?? UNREAD);
  const now = Date.now();
  const record = parseStandingYes({ schema: "amc.standing-yes/v1", standingId: newId(),
    sessionId: asked.sessionId, agentId: request.agentId, covers, permissionId: covers === "small-changes" ? smallChangesPermission(workspace)?.permissionId ?? null : null,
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
/** Why this person cannot allow the small changes of a chat before the AI asks for one, or null when they can. */
export function smallChangesAheadRefusal(workspace: string, { userId, roles, authentication }: Pick<Giver, "userId" | "roles" | "authentication">): string | null {
  if (!ordinaryWorkspace(workspace)) return REGULATED;
  const rule = approvalRuleForCall(loadApprovalPolicy(workspace), ANY_SMALL_CHANGE);
  if (!oneYesIsEnough(rule, authentication === "terminal")) return MORE_PEOPLE;
  if (!roles.some((role) => rule.rolesAllowed.includes(role))) return NOT_YOURS;
  return smallChangesPermission(workspace) === null && !ownsAlone(workspace, { userId, authentication }) ? ASK_OWNER : null;
}

/** The yes for the small changes of one chat before the AI asks for one. The caller has checked that it is this person's chat, and that it does not ask before everything. */
export async function giveSmallChangesAhead(workspace: string, { sessionId, agentId }: { readonly sessionId: string; readonly agentId: string }, givenBy: Giver): Promise<StandingYes> {
  const held = standingYesNow(workspace, sessionId).find(({ record }) => record.covers === "small-changes" && record.givenBy.userId === givenBy.userId);
  if (held !== undefined) return held.record;
  const refusal = smallChangesAheadRefusal(workspace, givenBy), now = Date.now();
  if (refusal !== null) throw new StandingRefusal(refusal);
  return publish(workspace, parseStandingYes({ schema: "amc.standing-yes/v1", standingId: newId(), sessionId, agentId, covers: "small-changes", permissionId: smallChangesPermission(workspace)?.permissionId ?? null,
    ...ANY_SMALL_CHANGE, stepSha256: chatFingerprint({ sessionId }, agentId, "small-changes"), rulesSha256: rulesFingerprint(workspace, agentId), approvalRequestId: null, approvalDecisionId: null, givenBy,
    from: new Date(now).toISOString(), until: new Date(now + STANDING_YES_MS).toISOString() }), null);
}

/** Ends a yes for the chat at once. False when AMC could not sign or record the end; the yes is over all the same. */
export async function endYesForChat(workspace: string, record: StandingYes, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, record.standingId, endedBy);
  try { await audit(workspace, "STANDING_YES_ENDED", record, endedBy); } catch { return false; }
  return signed;
}

/** Whoever chooses to be asked before everything, or closes the chat, takes back what ran without a question in it. It does not come back with the usual way. `only`: whoever goes back to the usual way ends the small changes and the commands. One that is over already gets no second end. */
export async function endYesesOfChat(workspace: string, sessionId: string, endedBy: string, only?: readonly Covers[]): Promise<void> {
  const open = listStandingYes(workspace).filter((record) => record.sessionId === sessionId && (only === undefined || only.includes(record.covers))
    && Date.parse(record.until) > Date.now() && !standingYesEnded(workspace, record.standingId));
  for (const record of open) await endYesForChat(workspace, record, endedBy);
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

/** The yeses that people gave for this step or for all of its kind in this chat, the newest first. Some are over. */
function yesesFor(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): StandingYes[] {
  const records = listStandingYes(workspace).filter((row) => row.sessionId === asked.sessionId && row.agentId === request.agentId);
  if (records.length === 0) return [];
  const step = stepFingerprint(workspace, request, asked);
  return records.filter(({ covers, stepSha256 }) => stepSha256 === (covers === "step" ? step : chatFingerprint(asked, request.agentId, covers)));
}

/** AMC asks although this step had a yes for the chat, because the chat read something from outside since then. */
function readingEndedYes(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): boolean {
  try {
    const [newest] = yesesFor(workspace, request, asked);
    return newest !== undefined && voteBeforeReading(workspace, newest, request) !== null && voteOfStandingYes(workspace, newest, request) === null
      && refusalOf(newest.covers, workspace, request, asked, newest.givenBy) === null;
  } catch { return false; }
}

const RULES_CHANGED = "The rules of this folder changed, so AMC asks again.", NEW_CHAT = "The new chat asks again.";
/** The chat that this one goes on from, as a copy or from a short form, or null. */
function chatBefore(workspace: string, sessionId: string): string | null {
  for (const row of readNativeSessionEvents(workspace, sessionId)) {
    if (row.event_type !== "session/open" && row.event_type !== "audit") continue;
    const { parentSession, auditType, parentSessionId } = JSON.parse(evidenceWithOpenedMetadata(workspace, row).meta_json) as { parentSession?: { sessionId?: unknown }; auditType?: unknown; parentSessionId?: unknown };
    const before = auditType === "HANDOFF_NOTE_ATTACHED" ? parentSessionId : parentSession?.sessionId;
    if (typeof before === "string") return before;
  }
  return null;
}
/** The question that said why a yes is over, by the number of the yes. ponytail: in memory, so another start of AMC says it once more. */
const saidAt = new Map<string, string>();
/** A yes would cover this step, but the rules changed since then, or it stayed in the chat before this copy. The first question after such an end says so, and no other one. */
function endedQuietly(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): string | null {
  try {
    if (listStandingYes(workspace).length === 0) return null;
    const rulesSha256 = rulesFingerprint(workspace, request.agentId);
    const wouldHold = (record: StandingYes): boolean => voteBeforeReading(workspace, { ...record, rulesSha256 }, request) !== null && refusalOf(record.covers, workspace, request, asked, record.givenBy) === null;
    const here = yesesFor(workspace, request, asked).find((record) => record.rulesSha256 !== rulesSha256 && wouldHold(record)), before = here === undefined ? chatBefore(workspace, asked.sessionId) : null;
    const over = here ?? (before === null ? undefined : yesesFor(workspace, request, { ...asked, sessionId: before }).find(wouldHold));
    if (over === undefined) return null;
    const first = saidAt.get(over.standingId + asked.sessionId) ?? request.approvalRequestId;
    saidAt.set(over.standingId + asked.sessionId, first);
    return first !== request.approvalRequestId ? null : here === undefined ? NEW_CHAT : RULES_CHANGED;
  } catch { return null; }
}

/** Why AMC asks about this step although a person said yes for the whole chat, in words. Null: no such yes is in question. */
export function whyAgain(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): string | null {
  if (readingEndedYes(workspace, request, asked)) return AFTER_YES;
  const ended = endedQuietly(workspace, request, asked);
  if (ended !== null) return ended;
  if (request.toolName !== "bash") return null;
  try {
    const held = standingYesNow(workspace, asked.sessionId).find(({ record }) => record.covers === "commands" && record.agentId === request.agentId);
    const why = held === undefined ? null : asked.background === true ? BACKGROUND : commandsRefusal(workspace, request, asked, held.record.givenBy);
    return why === null ? null : `Commands run without a question in this chat, but not this one. ${why}`;
  } catch { return null; }
}

const REASON: Readonly<Record<Covers, string>> = { step: "The same step has a yes for this chat.", "small-changes": "Small changes have a yes for this chat.", commands: "Commands have a yes for this chat." };

/**
 * Answers a new question when the same step has a yes for this chat that still holds. The answer is signed and names that
 * yes. False: nothing was answered, so a person is asked as always. Any doubt is such a case.
 */
export function answerOnStandingYes(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): boolean {
  try {
    // A yes of one kind that does not cover this step leaves the word to the next one.
    for (const record of yesesFor(workspace, request, asked)) {
      const { covers, givenBy } = record, vote = voteOfStandingYes(workspace, record, request);
      if (vote === null || refusalOf(covers, workspace, request, asked, givenBy) !== null) continue;
      const { approval } = decideApprovalForIntent({ workspace, agentId: request.agentId, approvalId: request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
        reason: covers === "step" && shellStep(asked.call) === null ? "This tool has a yes for this chat." : REASON[covers], userId: givenBy.userId, username: givenBy.username, userRoles: vote.roles, reviewerAuthentication: "self-asserted",
        expectedRequestDigestSha256: approvalRequestBindingDigest(request),
        standing: { record: record.standingId, fingerprint: record.stepSha256, since: Date.parse(record.from) } });
      return approval.status === "QUORUM_MET";
    }
    return false;
  } catch { return false; }
}
