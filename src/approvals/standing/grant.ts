/**
 * "Yes, for this chat": who may give one, for which step, and the answer that AMC writes when the same step comes again.
 * It covers one command, word for word and in the same folder, in one chat. What the AI says about the command and its time
 * limit do not count, because it writes them anew each time. A yes for small changes covers every small change of one chat,
 * once an owner has allowed that for this folder.
 */
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import { readShellCommand } from "../../enforce/shellCommandJudge.js";
import { publishSignedRecord } from "../../governor/boundRecords.js";
import { nativeShellReadiness } from "../../sandbox/nativeShellGate.js";
import { callMatchesRequest, describeReportedCall, type ReportedCall } from "../../setup/nativeApprovalPreview.js";
import { insideWorkspace } from "../../tools/builtin/workspacePath.js";
import { sha256Hex } from "../../utils/hash.js";
import { canonicalize } from "../../utils/json.js";
import { loadApprovalRequestRecord } from "../approvalChainStore.js";
import { decideApprovalForIntent } from "../approvalEngine.js";
import { approvalRuleForAction, loadApprovalPolicy } from "../approvalPolicyEngine.js";
import { approvalRequestBindingDigest, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "../approvalSchemas.js";
import { oneYesIsEnough, plainQuestion, voteOfStandingYes } from "./match.js";
import { instructsAnAi, isSmallChange, smallChangesPermission } from "./smallChanges.js";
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
export const SENDS = "This deletes or sends. AMC asks each time.";
export const NO_FENCE = "This command runs without a fence, so AMC asks each time.";
export const RULE = "This chat or a rule asks a person each time.";

export const NOT_SMALL = "AMC asks each time before a change like this one.";
export const MORE_PEOPLE = "The rules of this folder ask more people about each change.";
export const STRICT = "The rules of this folder ask before every step.";
export const ASK_OWNER = "An owner can allow this in House rules.";
export type Covers = StandingYes["covers"];

/** Programs that delete, send, or act on something outside this folder, whatever words follow them. */
const ALWAYS = new Set(["rm", "rmdir", "rimraf", "unlink", "shred", "dd", "truncate", "trash", "curl", "wget", "http", "https", "nc", "ncat", "netcat", "socat", "telnet", "scp", "sftp", "ftp", "rsync", "ssh", "mail",
  "gh", "glab", "kubectl", "helm", "terraform", "aws", "gcloud", "az", "fly", "vercel", "netlify", "heroku", "sudo", "doas"]);
/** Words that make a program of the second kind delete or send, wherever they stand. Too many is only one more question. */
const WITH_WORD: Readonly<Record<string, ReadonlySet<string>>> = {
  git: new Set(["push", "clean", "reset", "restore", "checkout", "switch", "stash", "rm", "rebase", "filter-branch", "gc", "send-email", "-D", "--delete", "-d"]),
  find: new Set(["-delete"])
};
const PUBLISHES = new Set(["publish", "unpublish", "deprecate", "deploy", "release", "push", "upload", "clean", "prune", "rmi", "rm"]);

export function deletesOrSends(words: readonly string[]): boolean {
  const [program = "", ...rest] = words.slice(words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word))), name = basename(program).toLowerCase();
  // `npm run release:all` names what it does in the same way as `npm publish`.
  return ALWAYS.has(name) || rest.some((word) => WITH_WORD[name]?.has(word) || (name !== "git" && word.toLowerCase().split(/[^a-z]+/).some((part) => PUBLISHES.has(part))));
}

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
export function stepFingerprint(workspace: string, request: ApprovalRequestRecord, { sessionId, call }: AskedStep): string | null {
  const step = shellStep(call);
  if (step === null || !callMatchesRequest(workspace, request, call)) return null;
  try {
    return sha256Hex(canonicalize({ v: 1, sessionId, agentId: request.agentId, toolName: request.toolName, actionClass: request.actionClass,
      command: step.command, folder: insideWorkspace(workspace, step.workdir).full }));
  } catch { return null; }
}

/** Why this step gets no yes for the whole chat, in words for the person, or null when it can have one. */
export function chatYesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, terminal: boolean): string | null {
  const step = shellStep(asked.call);
  if (step === null) return NOT_A_COMMAND;
  if (!plainQuestion(request) || !oneYesIsEnough(request, terminal)
    || !oneYesIsEnough(approvalRuleForAction(loadApprovalPolicy(workspace), request.actionClass), terminal)) return EACH_TIME;
  if (!asked.mayStand) return RULE;
  const reading = readShellCommand(step.command);
  if (reading.unread !== null || stepFingerprint(workspace, request, asked) === null || !describeReportedCall(workspace, asked.call)?.complete) return UNREAD;
  if (reading.commands.some(({ words }) => deletesOrSends(words))) return SENDS;
  return nativeShellReadiness(workspace).decision === "confined" ? null : NO_FENCE;
}

/** The same for all small changes of the chat. `allows`: an owner allows them for this folder together with this yes. */
export function smallChangesRefusal(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, terminal: boolean, allows = false): string | null {
  if (!plainQuestion(request) || !isSmallChange(request) || instructsAnAi(workspace, request.files)) return NOT_SMALL;
  if (!oneYesIsEnough(request, terminal) || !oneYesIsEnough(approvalRuleForAction(loadApprovalPolicy(workspace), request.actionClass), terminal)) return MORE_PEOPLE;
  if (!asked.mayStand) return STRICT;
  return allows || smallChangesPermission(workspace) !== null ? null : ASK_OWNER;
}
const chatFingerprint = ({ sessionId }: AskedStep, agentId: string): string => sha256Hex(canonicalize({ v: 1, sessionId, agentId, covers: "small-changes" }));

/** Writes the record behind a yes that the person has just given to this question. `yes` is that signed answer. */
export async function giveYesForChat(workspace: string, request: ApprovalRequestRecord, asked: AskedStep, yes: ApprovalDecisionRecord, covers: Covers = "step"): Promise<StandingYes> {
  const terminal = yes.authentication === "terminal", small = covers === "small-changes";
  const refusal = (small ? smallChangesRefusal : chatYesRefusal)(workspace, request, asked, terminal);
  const stepSha256 = refusal !== null ? null : small ? chatFingerprint(asked, request.agentId) : stepFingerprint(workspace, request, asked);
  if (stepSha256 === null || yes.decision !== "APPROVE_EXECUTE" || yes.approvalRequestId !== request.approvalRequestId) throw new Error(refusal ?? UNREAD);
  const now = Date.now();
  const record = parseStandingYes({ schema: "amc.standing-yes/v1", standingId: `syes_${randomUUID().replace(/-/g, "").slice(0, 24)}`,
    sessionId: asked.sessionId, agentId: request.agentId, covers, permissionId: small ? smallChangesPermission(workspace)!.permissionId : null,
    toolName: request.toolName, actionClass: request.actionClass, stepSha256, rulesSha256: rulesFingerprint(workspace, request.agentId), approvalRequestId: request.approvalRequestId, approvalDecisionId: yes.approvalDecisionId,
    givenBy: { userId: yes.userId, username: yes.username, roles: yes.roles, authentication: yes.authentication },
    from: new Date(now).toISOString(), until: new Date(now + STANDING_YES_MS).toISOString() });
  if (voteOfStandingYes(workspace, record, request, now) === null) throw new Error(EACH_TIME);
  await audit(workspace, "STANDING_YES_GIVEN", record, yes.username);
  await publishSignedRecord(workspace, standingDir(workspace), record.standingId, record, "standing-yes");
  return record;
}

/** Ends a yes for the chat at once. False when AMC could not sign or record the end; the yes is over all the same. */
export async function endYesForChat(workspace: string, record: StandingYes, endedBy: string): Promise<boolean> {
  const signed = await endStandingYes(workspace, record.standingId, endedBy);
  try { await audit(workspace, "STANDING_YES_ENDED", record, endedBy); } catch { return false; }
  return signed;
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
  readonly request: ApprovalRequestRecord;
}

/** The yeses that hold now, with the question each one stands on. What they cover is in the signed chat, not here. */
export function standingYesNow(workspace: string, sessionId?: string): StandingStep[] {
  return listStandingYes(workspace).flatMap((record) => {
    if (sessionId !== undefined && record.sessionId !== sessionId) return [];
    try {
      const request = loadApprovalRequestRecord({ workspace, agentId: record.agentId, approvalRequestId: record.approvalRequestId, requireValidSignature: true });
      return voteOfStandingYes(workspace, record, request) === null ? [] : [{ record, request }];
    } catch { return []; }
  });
}

/**
 * Answers a new question when the same step has a yes for this chat that still holds. The answer is signed and names that
 * yes. False: nothing was answered, so a person is asked as always. Any doubt is such a case.
 */
export function answerOnStandingYes(workspace: string, request: ApprovalRequestRecord, asked: AskedStep): boolean {
  try {
    const records = listStandingYes(workspace).filter((row) => row.sessionId === asked.sessionId && row.agentId === request.agentId);
    if (records.length === 0) return false;
    const step = stepFingerprint(workspace, request, asked), chat = chatFingerprint(asked, request.agentId);
    const record = records.find((row) => row.stepSha256 === (row.covers === "step" ? step : chat) && voteOfStandingYes(workspace, row, request) !== null);
    if (record === undefined || (record.covers === "step" ? chatYesRefusal : smallChangesRefusal)(workspace, request, asked, record.givenBy.authentication === "terminal") !== null) return false;
    const { userId, username } = record.givenBy, vote = voteOfStandingYes(workspace, record, request);
    if (vote === null) return false;
    const { approval } = decideApprovalForIntent({ workspace, agentId: request.agentId, approvalId: request.approvalRequestId, decision: "APPROVED", mode: "EXECUTE",
      reason: record.covers === "step" ? "The same step has a yes for this chat." : "Small changes have a yes for this chat.", userId, username, userRoles: vote.roles, reviewerAuthentication: "self-asserted",
      expectedRequestDigestSha256: approvalRequestBindingDigest(request),
      standing: { record: record.standingId, fingerprint: record.stepSha256, since: Date.parse(record.from) } });
    return approval.status === "QUORUM_MET";
  } catch { return false; }
}
