/**
 * What earlier answers teach: how often this same step got a yes, which commands always get one, and how fast the answers
 * came. Counted anew each time from the signed questions and answers of the last 30 days; nothing is written, and nothing
 * here says that a yes is right. The words of a command are shown only to somebody who answered or asked for it before.
 */
import { getInsiderRiskConfig } from "../audit/insiderRisk.js";
import { readShellCommand } from "../enforce/shellCommandJudge.js";
import { askedCalls, earlierNo, type AskedCall } from "../evidence/sessionAudit.js";
import { listAgents } from "../fleet/registry.js";
import { callMatchesRequest } from "../setup/nativeApprovalPreview.js";
import { secretRegions } from "../shield/redaction/redactSecrets.js";
import { inCheckPass } from "../utils/checkPass.js";
import { canonicalize } from "../utils/json.js";
import { countedApprovalDecisions, inspectApprovalActivityInventory, type ApprovalDecisionRecord, type ApprovalRequestRecord } from "./approvalChainStore.js";
import { askedBy } from "./approvalStudioService.js";
import { deletesOrSends, keepsQuestion, signedRuleFor } from "../rules/commandQuestions.js";
import { shellStep } from "./standing/grant.js";
import type { ListReader } from "./standing/list.js";

const DAYS = 30, MOST = 500, ENOUGH = 5, IDEAS = 5, NAMED = 4;
const times = (n: number): string => n === 1 ? "once" : n === 2 ? "twice" : `${n} times`;

interface Asked { readonly request: ApprovalRequestRecord; readonly answers: readonly ApprovalDecisionRecord[] }
interface Reading { readonly asked: readonly Asked[]; /** AMC could not check every question or answer. */ readonly partly: boolean }

function reading(workspace: string, now: number): Reading {
  const asked: Asked[] = [];
  let partly = false;
  for (const agentId of new Set(["default", ...listAgents(workspace).map(({ id }) => id)])) {
    const answers = new Map<string, ApprovalDecisionRecord[]>();
    const { requests, valid } = inspectApprovalActivityInventory({ workspace, agentId, onVerified: (rows) => {
      for (const row of countedApprovalDecisions(rows)) answers.set(row.approvalRequestId, [...answers.get(row.approvalRequestId) ?? [], row]);
    } });
    if (!valid) { partly = true; continue; }
    asked.push(...requests.filter(({ createdTs }) => createdTs > now - DAYS * 86_400_000).map((request) => ({ request, answers: answers.get(request.approvalRequestId) ?? [] })));
  }
  return { asked: asked.sort((a, b) => b.request.createdTs - a.request.createdTs).slice(0, MOST), partly };
}

/** What makes two steps the same: a command and its folder, whatever the AI says about it, or a tool with its exact arguments. */
function sameness(step: AskedCall | null): string | null {
  if (!step?.call) return null;
  const command = shellStep(step.call);
  try { return canonicalize([step.call.toolName, command ?? JSON.parse(step.call.rawArguments || "{}")]); } catch { return null; }
}

const said = ({ answers }: Asked, decision: ApprovalDecisionRecord["decision"], userId?: string): boolean =>
  answers.some((row) => row.decision === decision && (userId === undefined || row.userId === userId));
const YES = "APPROVE_EXECUTE";
const TERMINAL = ", at the terminal of this computer";
/** The name at the terminal is the one of the computer account. It may be the same person as an account here, so it is told as what it is. */
const nameOf = ({ username, authentication }: Pick<ApprovalDecisionRecord, "username" | "authentication">): string => authentication === "terminal" ? username + TERMINAL
  : username.toLowerCase() === "you" ? `The account "${username}"` : username;

/** Who said yes, and to how many of these questions. The reader comes first, then the most. */
function whoAllowed(yes: readonly Asked[], reader: ListReader): [name: string, count: number][] {
  const counts = new Map<string, number>();
  for (const { answers } of yes) for (const name of new Set(answers.filter(({ decision }) => decision === YES).map((row) => row.userId === reader.userId ? "You" : nameOf(row)))) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].sort((a, b) => Number(b[0] === "You") - Number(a[0] === "You") || b[1] - a[1] || a[0].localeCompare(b[0]));
}

function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000), [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 2_880 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1_440), "day"];
  return n < 1 ? "just now" : `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** One line for a question that waits, or null when nobody answered this same step before. */
export const earlierLine = inCheckPass((workspace: string, request: ApprovalRequestRecord, reader: ListReader): string | null => {
  const now = Date.now(), calls = askedCalls(workspace), asking = calls(request), same = sameness(asking);
  if (same === null) return null;
  const before = reading(workspace, now).asked.flatMap((asked) => {
    const step = asked.request.approvalRequestId === request.approvalRequestId ? null : calls(asked.request);
    return step !== null && sameness(step) === same && callMatchesRequest(workspace, asked.request, step.call!) ? [{ asked, step }] : [];
  });
  const what = shellStep(asking!.call!) === null ? "step" : "command", span = `in this folder in the last ${DAYS} days`;
  const yes = before.map(({ asked }) => asked).filter((asked) => said(asked, YES)), no = before.filter(({ asked }) => said(asked, "DENY")).length;
  // One no, given in this chat: the question names it already, with the time.
  if (yes.length === 0 && (no === 0 || (no === 1 && earlierNo(workspace, request) !== null))) return null;
  const allowed = whoAllowed(yes, reader), words = allowed.length === 0 ? [`This same ${what} got no yes ${span}.`] : allowed.slice(0, NAMED).map(([name, count], i) =>
    `${name}${name.endsWith(TERMINAL) ? "," : ""} allowed ${i === 0 ? `this same ${what} ${times(count)} ${span}` : `it ${times(count)}`}.`);
  if (allowed.length > NAMED) words.push("Others allowed it too.");
  if (no > 0) words.push(`It got a no ${times(no)}.`);
  // The newest step that has a result. A step that a rule or a person stopped has none that says how the command does.
  const last = before.filter(({ step }) => step.endedTs !== null && (step.outcome === "OK" || step.outcome === "ERROR")).sort((a, b) => b.step.endedTs! - a.step.endedTs!)[0];
  if (last !== undefined) words.push(`The last time it ended ${last.step.outcome === "OK" ? "without" : "with"} an error, ${ago(now - last.step.endedTs!)}.`);
  return words.join(" ");
});

interface Idea { readonly command: string; readonly folder: string; readonly words: string; /** A signed rule can let exactly this command run in every chat. */ readonly mayRule: boolean }
export interface Teaching {
  /** Commands that always got a yes. For owners; null for everybody else. */
  readonly ideas: { readonly shown: readonly Idea[]; /** Such commands from chats and answers of other people. Their words stay there. */ readonly others: number; /** Questions whose words are gone or locked. */ readonly unread: number } | null;
  /** How the reader answered, and for owners and auditors also everybody, by name. */
  readonly answers: readonly { readonly who: string | null; readonly words: string }[];
  readonly partly: boolean;
}

export const teaching = inCheckPass((workspace: string, reader: ListReader, auditor: boolean): Teaching => {
  const { asked, partly } = reading(workspace, Date.now());
  return { ideas: reader.owner ? ideas(workspace, asked, reader) : null, answers: howGiven(asked, reader, auditor), partly };
});

function ideas(workspace: string, asked: readonly Asked[], reader: ListReader): NonNullable<Teaching["ideas"]> {
  const calls = askedCalls(workspace), groups = new Map<string, Asked[]>(), steps = new Map<string, { command: string; workdir: string }>();
  let unread = 0;
  for (const one of asked) {
    if (one.request.toolName !== "bash" || one.answers.length === 0) continue;
    const step = calls(one.request), same = sameness(step), command = step?.call ? shellStep(step.call) : null;
    if (step !== null && step.call === null) unread += 1;
    if (same === null || command === null || !callMatchesRequest(workspace, one.request, step!.call!)) continue;
    groups.set(same, [...groups.get(same) ?? [], one]);
    steps.set(same, command);
  }
  const always = [...groups].flatMap(([same, rows]) => {
    const yes = rows.filter((row) => said(row, YES)), { command, workdir } = steps.get(same)!;
    return yes.length < ENOUGH || rows.some((row) => said(row, "DENY")) || asksEachTime(command) || signedRuleFor(workspace, { name: "bash", arguments: { command, workdir } }) !== null ? [] : [{ command, folder: workdir, rows, yes: yes.length }];
  }).sort((a, b) => b.yes - a.yes);
  const known = always.filter(({ rows }) => rows.some((row) => askedBy(row.request, reader) || row.answers.some(({ userId }) => userId === reader.userId)));
  return { others: always.length - known.length, unread, shown: known.slice(0, IDEAS).map(({ command, folder, rows, yes }) => {
    const yours = rows.filter((row) => reader.userId !== null && said(row, YES, reader.userId)).length;
    return { command, folder, mayRule: folder === "." && keepsQuestion(command) === null, words: yours === yes ? `You said yes to it ${times(yes)} and never no.` : `It got a yes ${times(yes)} and never a no. ${yours === 0 ? "None" : yours} of them came from you.` };
  }) };
}

/** A command that no yes may cover for longer gives no idea either, and neither does one that holds a key. */
function asksEachTime(command: string): boolean {
  const { unread, commands } = readShellCommand(command);
  return unread !== null || commands.some(({ words }) => deletesOrSends(words)) || secretRegions(command).length > 0;
}

function howGiven(asked: readonly Asked[], reader: ListReader, auditor: boolean): Teaching["answers"] {
  const { rubberStampThresholdMs: fast, rubberStampApprovalRateThreshold: rate, rubberStampMinDecisions: enough } = getInsiderRiskConfig();
  const all = asked.flatMap(({ request, answers }) => answers.map((row) => ({ who: row.userId, name: nameOf(row), no: row.decision === "DENY", fast: row.decisionTs - request.createdTs < fast })));
  const words = (rows: typeof all): string => {
    const no = rows.filter((row) => row.no).length, quick = rows.filter((row) => row.fast).length, quickYes = rows.filter((row) => row.fast && !row.no).length;
    const text = [rows.length === 1 ? `1 answer, a ${no === 0 ? "yes" : "no"}.` : `${rows.length} answers, ${no === 0 ? "none" : no} of them no.`];
    if (quick > 0) text.push(`${quick} came within ${fast / 1_000} seconds, which is hardly time to read.`);
    if (rows.length >= enough && (rows.length - no) / rows.length >= rate && quickYes >= Math.ceil(rows.length / 2)) text.push("Almost every answer was a yes, and at least half came that fast.");
    return text.join(" ");
  };
  const mine = all.filter(({ who }) => who === reader.userId), sees = reader.owner || auditor;
  // By name and not by number: this is no list of who answers best.
  const people = sees ? [...new Map(all.filter(({ who }) => who !== reader.userId).map((row) => [row.who, row.name])).entries()].sort((a, b) => a[1].localeCompare(b[1])) : [];
  return [...(mine.length > 0 ? [{ who: null, words: words(mine) }] : []), ...people.map(([id, name]) => ({ who: name, words: words(all.filter(({ who }) => who === id)) }))];
}
