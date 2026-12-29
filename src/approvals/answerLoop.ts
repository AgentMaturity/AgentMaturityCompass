/**
 * `amc approvals`: every question of an agent that waits in this folder, one after the other, answered with one letter.
 * The questions come from the same list as the page, each answer takes the same signed path, and it names the question that
 * was shown. Anything that this terminal cannot show whole, or that needs a signature, is answered on the page.
 */
import { AI_REVIEW_TOOL } from "../residency/aiReview.js";
import { askedStep } from "../evidence/sessionAudit.js";
import { callMatchesRequest, describeReportedCall } from "../setup/nativeApprovalPreview.js";
import { chatYesMeans, COMMANDS_ASK, COMMANDS_MEAN, describeAsk, terminalMayDecide } from "../setup/nativeInteractiveApprovals.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { clock } from "../utils/time.js";
import { approvalRequestBindingDigest, listApprovalDecisions } from "./approvalChainStore.js";
import { deliverApprovalLifecycle } from "./approvalDelivery.js";
import { cliInitiator, decideApprovalForIntent } from "./approvalEngine.js";
import { getApprovalInboxItem, type ApprovalInboxItem } from "./approvalInbox.js";
import { approvalOutcomeFields } from "./approvalOutcome.js";
import type { AnswerSignIn } from "./nativeApprovalLogin.js";
import { denialWordsRefusal, NO_REASON_GIVEN, NO_REMARK_GIVEN, terminalReason } from "./seam/denialWords.js";
import { chatYesRefusal, commandsRefusal, giveYesForChat, type AskedStep, type Covers } from "./standing/grant.js";
import { waitingList, type WaitingItem } from "./waitingList.js";

interface AnswerIo {
  readonly log: (line: string) => void;
  /** One of `letters`, or null for anything else. */
  readonly letter: (prompt: string, signal: AbortSignal, letters: readonly string[]) => Promise<string | null>;
  /** A line of words, or null when the signal ends the question. */
  readonly words: (prompt: string, signal: AbortSignal) => Promise<string | null>;
  /** Aborted when the person ends the program. */
  readonly stop: AbortSignal;
}
export interface AnswerOptions {
  readonly workspace: string;
  /** Null in a folder without accounts, where the person at this terminal answers as in the terminal chat. */
  readonly signIn: AnswerSignIn | null;
  /** The address of Approvals; null while the page is not running. */
  readonly page: string | null;
  readonly watch: boolean;
  readonly io: AnswerIo;
}
const LOOK_AGAIN_MS = 2_000;
const TOO_LATE = "Somebody has answered this one.";
const START = "Start it first: amc up";
const OWN_QUESTION = "You asked for this yourself, and the rules want a yes from somebody else. You can say no.";

const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise(done => {
  if (signal.aborted) { done(); return; }
  const end = () => { clearTimeout(timer); signal.removeEventListener("abort", end); done(); };
  const timer = setTimeout(end, ms);
  signal.addEventListener("abort", end, { once: true });
});

function read(workspace: string, agentId: string, approvalRequestId: string): ApprovalInboxItem {
  const item = getApprovalInboxItem({ workspace, agentId, approvalRequestId });
  if (item.request.approvalRequestId !== approvalRequestId || item.request.agentId !== agentId || !item.requestIntegrity.valid
    || !item.chainIntegrity.valid || !item.contextIntegrity.valid) throw new Error("AMC cannot check this question, so nobody can answer it here.");
  return item;
}
const ended = (status: string): string => status === "EXPIRED" ? "The time for this one is over." : status === "CANCELLED" ? "This one was taken back." : TOO_LATE;

/** What the page has to answer: no step of an AI, a signature, or an answer that this program cannot give. */
const forThePage = (row: WaitingItem): boolean => row.kind !== "call" || row.toolName === AI_REVIEW_TOOL || row.needsSignature || (row.why?.length ?? 0) > 0;

type Answered = "answered" | "later" | "stop";

async function answerOne(options: AnswerOptions, row: WaitingItem, place: string): Promise<Answered> {
  const { workspace, signIn, page, io } = options;
  const shown = read(workspace, row.agentId, row.id), { request } = shown;
  if (shown.status !== "PENDING") return "later";
  const step = askedStep(workspace, request), call = step?.call ?? null;
  const what = call !== null && callMatchesRequest(workspace, request, call) ? describeReportedCall(workspace, call) : null;
  io.log(`\n${place} · ${oneLineText(row.agentName, 80)}\n${describeAsk(workspace, shown, call, what).join("\n")}`);
  const complete = what?.complete === true;
  if (!complete || (signIn === null && !terminalMayDecide(workspace, shown, complete))) {
    io.log(page === null ? `Answer this one on the page. ${START}` : `Answer this one on the page: ${page}?agent=${encodeURIComponent(row.agentId)}&approval=${encodeURIComponent(row.id)}`);
    return "later";
  }
  const onlyNo = row.you === "only_no";
  if (onlyNo) io.log(OWN_QUESTION);
  const forChat: AskedStep | null = !onlyNo && step !== null && chatYesRefusal(workspace, request, step, signIn === null) === null ? step : null;
  if (forChat !== null) io.log(`With a, ${chatYesMeans(workspace, request.toolName)}`);
  const giver = signIn === null ? { userId: cliInitiator(), authentication: "terminal" as const } : { userId: signIn.actor().userId, authentication: "authenticated" as const };
  const commands = !onlyNo && step !== null && commandsRefusal(workspace, request, step, giver) === null;
  const letters = [...(onlyNo ? [] : ["y"]), ...(forChat === null ? [] : ["a"]), ...(commands ? ["r"] : []), "n", "s", "q"];
  const names: Record<string, string> = { y: "y yes", a: "a yes for this chat", r: "r yes and commands without asking in this chat", n: "n no", s: "s later", q: "q stop" };
  const prompt = `${letters.map(letter => names[letter]).join(", ")}: `;

  // Somebody else can answer meanwhile, on the page or in the chat itself.
  const over = new AbortController(), stop = () => over.abort();
  let outcome: string | null = null;
  const watcher = setInterval(() => {
    try { const { status } = read(workspace, row.agentId, row.id); if (status !== "PENDING") outcome = ended(status); }
    catch { outcome = "AMC cannot check this question any more."; }
    if (outcome !== null) over.abort();
  }, LOOK_AGAIN_MS);
  io.stop.addEventListener("abort", stop, { once: true });
  try {
    let letter: string | null = null, words: string | null = "";
    while (letter === null && !over.signal.aborted && !io.stop.aborted) {
      letter = await io.letter(prompt, over.signal, letters);
      if (letter === null && !over.signal.aborted) io.log("Type one letter, then press Enter.");
      if (letter !== "r") continue;
      io.log(`With r, ${COMMANDS_MEAN}`);
      if (await io.letter(`${COMMANDS_ASK} y yes, n no: `, over.signal, ["y", "n"]) !== "y") letter = null;
    }
    if (letter === "n") {
      for (let refusal: string | null = ""; refusal !== null && words !== null;) {
        words = await io.words("Why not, or what instead? The agent reads it. Press Enter for nothing. ", over.signal);
        refusal = words === null ? null : denialWordsRefusal(words.trim());
        if (refusal !== null) io.log(refusal);
      }
    }
    if (io.stop.aborted || letter === "q") return "stop";
    if (outcome !== null || letter === null || words === null) { io.log(`\n${outcome ?? TOO_LATE}`); return "answered"; }
    if (letter === "s") return "later";
    const now = read(workspace, row.agentId, row.id);
    if (now.status !== "PENDING") { io.log(ended(now.status)); return "answered"; }
    if (now.requestDigestSha256 !== shown.requestDigestSha256) { io.log("The question changed while you were reading. Nothing was recorded."); return "answered"; }
    await record(options, shown, letter, words.trim(), letter === "a" ? forChat : letter === "r" ? step : null);
    return "answered";
  } finally {
    clearInterval(watcher); io.stop.removeEventListener("abort", stop);
  }
}

async function record({ workspace, signIn, io }: AnswerOptions, { request }: ApprovalInboxItem, letter: string, words: string, forChat: AskedStep | null): Promise<void> {
  const { agentId, approvalRequestId } = request, approved = letter !== "n";
  const account = cliInitiator();
  const person = signIn === null ? { userId: account, username: account, userRoles: ["OWNER" as const], reviewerAuthentication: "terminal" as const,
    reason: words || terminalReason(approved, account) }
    : (({ userId, username, roles }) => ({ userId, username, userRoles: roles, reviewerAuthentication: "authenticated" as const,
      reason: words || (approved ? NO_REMARK_GIVEN : NO_REASON_GIVEN) }))(signIn.actor());
  if (!person.userRoles.some(role => request.rolesAllowed.includes(role))) throw new Error("Your role may not answer this question.");
  const { approval } = decideApprovalForIntent({ workspace, agentId, approvalId: approvalRequestId, decision: approved ? "APPROVED" : "DENIED",
    mode: request.effectiveMode, expectedRequestDigestSha256: approvalRequestBindingDigest(request), ...person });
  let lasts = "";
  if (forChat !== null) {
    const yes = listApprovalDecisions({ workspace, agentId, approvalRequestId }).find(row => row.approvalDecisionId === approval.lastDecisionId);
    try {
      if (yes === undefined) throw new Error("no such answer");
      const covers: Covers = letter === "r" ? "commands" : "step", until = clock(Date.parse((await giveYesForChat(workspace, request, forChat, yes, covers)).until));
      lasts = ` ${covers === "commands" ? "Commands run without a question in this chat" : "It counts for this chat"} until ${until}. Approvals on the page shows it and ends it.`;
    } catch { lasts = " AMC could not keep the yes for the whole chat, so it asks again next time."; }
  }
  io.log(`${approved ? "Yes" : "No"}, recorded for ${oneLineText(person.username, 80)}.${lasts} ${approvalOutcomeFields(workspace, agentId, approvalRequestId).sentence ?? ""}`.trimEnd());
  // The answer stands already. A message to Slack or a web address that fails does not take it back.
  await deliverApprovalLifecycle({ workspace, agentId, approvalRequestId, trigger: "DECISION_RECORDED" }).catch(() => io.log("AMC could not send the message about this answer."));
}

/** Goes through what waits. Ends when nothing is left, with `watch` when the person stops it. */
export async function answerWaiting(options: AnswerOptions): Promise<void> {
  const { workspace, signIn, page, watch, io } = options;
  const seen = new Set<string>();
  let answered = 0, toldOthers = "", toldEmpty = false;
  while (!io.stop.aborted) {
    const person = signIn?.actor().userId;
    // ponytail: --watch reads the whole list every two seconds; watch the folder of requests when that gets slow.
    const list = waitingList(workspace, person === undefined ? undefined : { workspace, principalId: `session:LOCAL_USER:${person}` }).items
      .filter(row => ["decide", "only_no", "unknown", "terminal"].includes(row.you));
    const others = list.filter(forThePage), open = list.filter(row => !forThePage(row) && !seen.has(row.id));
    // A list of allowed AIs says here already which AIs and, where one is not the usual, which address.
    const told = others.length === 0 ? "" : [`${others.length === 1 ? "1 other thing waits" : `${others.length} other things wait`} on the page${page === null ? `. ${START}` : `: ${page}`}`,
      ...others.filter(row => row.toolName === AI_REVIEW_TOOL && row.summary).map(row => escapeTerminalControls(row.summary!))].join("\n");
    if (told !== "" && told !== toldOthers) io.log(told);
    toldOthers = told;
    for (const [index, row] of open.entries()) {
      if (io.stop.aborted) return;
      toldEmpty = false;
      try {
        const result = await answerOne(options, row, `${index + 1} of ${open.length}`);
        if (result === "stop") return;
        seen.add(row.id); if (result === "answered") answered += 1;
      } catch (error) {
        seen.add(row.id);
        io.log(`AMC did not record an answer: ${escapeTerminalControls(error instanceof Error ? error.message : "unknown reason").slice(0, 400)}`);
        signIn?.actor();
      }
    }
    if (!watch) {
      const later = list.filter(row => !forThePage(row)).length - answered;
      if (open.length === 0) io.log("Nothing waits for you here.");
      else if (later > 0) io.log(`\n${later === 1 ? "1 question still waits" : `${later} questions still wait`}.`);
      return;
    }
    if (open.length === 0 && !toldEmpty) { io.log("Nothing new waits for you. The next question comes up here by itself. Press Ctrl-C to stop."); toldEmpty = true; }
    await pause(LOOK_AGAIN_MS, io.stop);
  }
}
