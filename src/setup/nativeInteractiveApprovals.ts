import { spawn, type ChildProcess } from "node:child_process";
import chalk from "chalk";
import { resolve } from "node:path";
import { approvalRequestBindingDigest, countedApprovalDecisions, listApprovalDecisions } from "../approvals/approvalChainStore.js";
import { alreadyApproved } from "../approvals/approvalEligibility.js";
import { getApprovalInboxItem, type ApprovalInboxItem } from "../approvals/approvalInbox.js";
import { approvalOutcome, approvalOutcomeFields } from "../approvals/approvalOutcome.js";
import { plainWords } from "../approvals/plain/commandWords.js";
import { WHAT } from "../governor/workingRules.js";
import { loadApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { approvalRuleForCall } from "../rules/callRule.js";
import { terminalApproverAllowed } from "../approvals/approvalQuorum.js";
import { cliInitiator, decideApprovalForIntent } from "../approvals/approvalEngine.js";
import { denialWordsRefusal, terminalReason } from "../approvals/seam/denialWords.js";
import { closedSetFor, GIT_ABOVE, gitBeginsAbove } from "../rules/commandSites.js";
import { commitWithoutName } from "../sandbox/commitName.js";
import { changeSettings, SettingsError } from "../settings/settingsStore.js";
import { nameFromGit } from "../toolhub/personCommit.js";
import { terminalPerson } from "../you/aboutYouPerson.js";
import { mcpToolWords } from "../mcp/mcpToolWords.js";
import { ListRefusal } from "../rules/listChange.js";
import { canAlways, canOpenSites, ownYesWay, programHere, signAlways, signProgram, signsHere, signSites } from "../rules/alwaysHere.js";
import { chatYesRefusal, commandsRefusal, giveYesForChat, reviewedProgram, shellStep, smallChangesRefusal, whyAgain, type AskedStep, type Covers } from "../approvals/standing/grant.js";
import { askedStep, earlierNo } from "../evidence/sessionAudit.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { readNativeApprovalActor } from "./nativeApprovalIdentity.js";
import { callMatchesRequest, describeReportedCall, NOT_READ, parseReportedCall, type ReportedCall } from "./nativeApprovalPreview.js";
import { CHANGES, colourChange } from "./nativeChatSteps.js";
import { seesAll } from "./terminalChoices.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { ownSentence } from "../utils/terminalMarkdown.js";
import { clock } from "../utils/time.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";

export interface NativeApprovalPromptOptions {
  readonly child: ChildProcess; readonly workspace: string; readonly entry: string;
  /** Pin the expected identity before receiving any child messages. */
  readonly agentId?: string;
  /** The parent should cancel its readline question when this signal aborts. */
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** An approval's letter, one of `letters`, typed after the prompt, then Enter; null for anything else (Esc, Ctrl-C, a paste, a closed terminal). Falls back to `question`. */
  readonly answer?: (prompt: string, signal: AbortSignal, letters: readonly string[]) => Promise<string | null>;
  /** Comes back when the person does not type anything else, so that the request and its question stand together. */
  readonly ready?: (signal: AbortSignal) => Promise<void>;
  /** Opens the vault in this process before a terminal decision is signed, when chat holds its passphrase. */
  readonly unlockVault?: () => void;
  /** Leave the chat after recording a refusal. */
  readonly leave?: () => void;
  readonly log: (line: string) => void; readonly error: (line: string) => void;
}
interface Raised {
  readonly type: "amc/native-approval-raised"; readonly v: 1;
  readonly agentId: string; readonly approvalId: string; readonly approvalRequestId: string;
  /** The call's own arguments as the run reported them; shown only once they match the signed request's digest. */
  readonly call?: unknown;
  /** Set by the run only for a check its validation path is running (HP-04); the model cannot set it. */
  readonly harnessCheck?: unknown;
  /** The name of the helper that asks, when it is not the agent of the chat. */
  readonly helper?: unknown;
}
function raised(value: unknown, agentId: string): value is Raised {
  if (value === null || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.type === "amc/native-approval-raised" && item.v === 1 && item.agentId === agentId
    && typeof item.approvalId === "string" && /^apr_[a-f0-9-]{36}$/.test(item.approvalId)
    && typeof item.approvalRequestId === "string" && /^apprreq_[a-f0-9]{32}$/.test(item.approvalRequestId);
}
/**
 * Whether the person at this terminal may decide the request alone: the call it would run was shown in full (its
 * arguments match the signed request and no argument was cut short or left out), the request's own rule and the signed policy's rule now both allow one local approver, and this
 * process is an interactive operator. The engine checks the rules and the operator again when it records the decision.
 */
export function terminalMayDecide(workspace: string, item: ApprovalInboxItem, shown: boolean): boolean {
  if (!shown || !interactiveOperator({ workspace }).ok || !terminalApproverAllowed(item.request)) return false;
  try { return terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(workspace), item.request)); }
  catch { return false; }
}
const CHAT_YES_MEANS = "this same command in this folder runs without a question until this chat ends, 8 hours at most. A text from the web can end this sooner. An owner can let it run in every chat on the page What an AI may do.";
/** What the letter a means at this question. What the AI asks a tool program leaves AMC, so the words name where it goes. */
export function chatYesMeans(workspace: string, toolName: string): string {
  const program = reviewedProgram(workspace, toolName);
  return program === null ? CHAT_YES_MEANS : `the agent uses ${mcpToolWords(workspace, toolName) ?? toolName} without a question until this chat ends, 8 hours at most. What the agent asks there goes to ${program.id}. A text from the web or from another program can end this sooner.`;
}
const CHECK_YES_MEANS = "AMC runs this same check after each round or answer without a question until this chat or goal ends, 8 hours at most. A text from the web can end this sooner.";
const SMALL_MEANS = "the agent changes files without asking you, in this chat. Commands, sending, deleting and moving still ask. It ends with the chat, after 8 hours, or with /allowed end. A text from the web can end it sooner.";
/** The second question before commands run without one. */
export const COMMANDS_ASK = "Commands without a question for this chat?";
export const COMMANDS_MEAN = "the agent runs commands in this folder without asking you, until this chat ends, 8 hours at most. AMC reads the command and not the program that it starts. Such a program can change or delete files here, and send to a web site that is open for commands. A command that deletes, moves or sends still asks, also as one of several in a line. So do commands in the background, places outside this folder, and what AMC cannot read. A text from the web or from another program ends this sooner.";
const ALLOWED: Readonly<Record<Covers, string>> = { step: "Allowed", "small-changes": "Small changes are allowed", commands: "Commands are allowed" };
/** Where the person changes the name of their commits again. The words are the title of the setting. */
const NAME_LATER = "You change it in Settings, under “Your name in commits of an AI”. To take it back, type in another terminal window: amc settings reset code.chat-name.";
/** What happens after one yes, when nothing special holds (approvalOutcome.ts). Any other words stay on the screen. */
const USUAL = "It runs when one person says yes.", USUAL_AFTER = /^It can run now\. The yes counts for \d+ more minutes?\.$/;
const ROLE_WORDS: Record<string, string> = { OWNER: "an owner", APPROVER: "an approver", AUDITOR: "an auditor", OPERATOR: "an operator", VIEWER: "a viewer", AGENT: "an agent" };
type CallView = ReturnType<typeof describeReportedCall>;
/** HP-04: the check's title, only when the run marked this request as raised by its own validation path. */
const harnessCheckTitleOf = (event: Raised, what: CallView | null): string | null =>
  what !== null && typeof event.harnessCheck === "string" && event.harnessCheck.length > 0 ? event.harnessCheck.slice(0, 160) : null;
/**
 * A change as people read it: its first line names the file, so the two lines of the diff that name it again stay away, and for a new file
 * also the line with its place. By position only, so that a line of the file itself is never left out.
 */
function asChange(lines: readonly string[]): readonly string[] {
  const [first, from, to, place, ...rest] = lines;
  if (first === undefined || from?.startsWith("--- a/") !== true || to?.startsWith("+++ b/") !== true) return lines;
  return [first, ...(place === undefined || place.startsWith("@@ -0,0 ") ? [] : [place]), ...rest];
}
/** The request in a few plain lines: what the call would do (or why it cannot be shown), and what the approval needs. Lines of the call stay as they are. */
export function describeAsk(workspace: string, item: ApprovalInboxItem, call: ReportedCall | null, what: CallView | null, check: string | null = null, helper?: unknown): string[] {
  const request = item.request, who = typeof helper === "string" ? `The helper "${oneLineText(helper, 80)}"` : "The agent";
  const needs = request.requiredApprovals <= 1 ? "one approval" : `${request.requiredApprovals} approvals`;
  const server = request.toolName === "mcp_sampling" && what !== null && call?.rawArguments === undefined ? call?.arguments?.server : undefined;
  const no = what === null ? null : earlierNo(workspace, request), step = what === null || check !== null ? null : askedStep(workspace, request), again = step && whyAgain(workspace, request, step);
  const words = call === null || what === null ? [] : plainWords(workspace, call);
  // The words of AMC say already that it cannot read the command whole. Why the reader stopped is for experts.
  const steps = what === null ? [] : request.toolName !== "bash" || words.length === 0 || seesAll(workspace) ? what.lines : what.lines.filter(line => !line.startsWith(NOT_READ));
  const requester = typeof server === "string" ? `MCP server "${oneLineText(server, 32)}"` : "An MCP server";
  return [
    ownSentence(chalk.bold(request.toolName === "mcp_sampling" ? `${requester} asks AMC to send ${what === null ? "its text" : "the text below"} to the model and return the answer to that server.`
      : check !== null ? `AMC wants to run the check "${escapeTerminalControls(check)}" of this folder (set by a person, not by the agent):`
      : what === null ? `${who} wants to use the tool "${request.toolName}".` : `${who} wants to: ${what.title}`)),
    ...(what === null
      ? [ownSentence(call === null ? "  AMC cannot show this call here: the run did not send its arguments." : "  AMC cannot show this call here: the arguments sent do not match the signed request.")]
      : [...(CHANGES.has(request.toolName) ? asChange(steps).map(line => `  ${colourChange(line)}`) : steps.map(line => `  ${line}`)), ...words.map(line => ownSentence(`  ${line}`)), ...(what.complete ? [] : [ownSentence("  Part of this call is not shown here, so it cannot be allowed from this terminal alone.")])]),
    ...(again === null ? [] : [ownSentence(again)]),
    ...(no === null ? [] : [ownSentence(`${no.by === cliInitiator() ? "You" : oneLineText(no.by, 80)} said no to this same step at ${clock(no.at)}.`)]),
    ownSentence(`Needs ${needs} from ${request.rolesAllowed.map(role => ROLE_WORDS[role] ?? role.toLowerCase()).join(" or ")}${request.requireDistinctUsers ? ", each a different person who did not start this chat" : ""}. ` +
      `${WHAT[request.actionClass]}. ${approvalOutcome(workspace, item)?.sentence ?? ""} Asks until ${clock(request.expiresTs)}. Request ${request.approvalRequestId}.`)
  ];
}
function loadPending(workspace: string, event: Raised): ApprovalInboxItem {
  const item = getApprovalInboxItem({ workspace, agentId: event.agentId, approvalRequestId: event.approvalRequestId });
  if (item.request.approvalRequestId !== event.approvalRequestId || item.request.agentId !== event.agentId
    || item.request.intentId !== event.approvalId || !item.requestIntegrity.valid || !item.chainIntegrity.valid || !item.contextIntegrity.valid) throw new Error("The queued request does not match this child's actual approval event or does not verify");
  return item;
}

/** IPC-only prompts over actual signed requests. No stdout parsing or injected answerer. */
export function createNativeInteractiveApprovals(options: NativeApprovalPromptOptions): { cancel(): void; close(): Promise<void> } {
  const workspace = resolve(options.workspace), entry = resolve(options.entry);
  // This chat started the run itself. Its own words say whether a goal is worked on and which files had to stay.
  const started = options.child.spawnargs ?? [], goal = started.includes("--goal-rounds");
  let closed = false, cancelled = false, channelLost = false, promptAbort: AbortController | null = null, tokenFile: string | null = null;
  let decisionChild: ChildProcess | null = null, decisionDone: Promise<void> | null = null;
  let pending = 0, queue = Promise.resolve(), closing: Promise<void> | null = null;
  const seen = new Set<string>();
  const say = (text: string): void => options.log(ownSentence(text)), warn = (text: string): void => options.error(ownSentence(text));
  const queuedRequests = new Map<string, Raised>();
  const cancelTurn = () => {
    if (cancelled) return;
    // Stop accepting answers before signalling the caller. Its signed turn can
    // take time to settle; that interval must not admit another reviewer action.
    // Aborting an in-flight decision does not revoke a decision already recorded.
    cancelled = true;
    promptAbort?.abort();
    if (options.child.exitCode === null && options.child.signalCode === null) options.child.kill("SIGINT");
  };
  const leaves = (words: string): boolean => /^\/?(?:exit|quit)$/i.test(words.trim());
  const leaveChat = (message: string): void => {
    say(message);
    cancelTurn();
    options.leave?.();
  };
  const ask = (prompt: string, signal: AbortSignal): Promise<string | null> => {
    if (closed || cancelled || signal.aborted) return Promise.resolve(null);
    return new Promise(resolveAnswer => {
      let settled = false;
      const finish = (answer: string | null) => {
        if (settled) return; settled = true; signal.removeEventListener("abort", aborted); resolveAnswer(answer);
      };
      const aborted = () => finish(null);
      signal.addEventListener("abort", aborted, { once: true });
      Promise.resolve().then(() => closed || cancelled || signal.aborted ? null : options.question(prompt, signal))
        .then(answer => finish(answer), () => finish(null));
    });
  };
  const decide = (args: string[], signal: AbortSignal): Promise<boolean> => {
    if (closed || cancelled || signal.aborted) return Promise.resolve(false);
    let resolveDone!: () => void;
    decisionDone = new Promise<void>(done => { resolveDone = done; });
    return new Promise(resolveDecision => {
      let processError = false, timedOut = false, outputBytes = 0;
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [...process.execArgv, entry, ...args], {
          cwd: workspace, env: runtimeChildEnv(process.env, true), shell: false, stdio: ["ignore", "pipe", "pipe"]
        });
      } catch { decisionDone = null; resolveDone(); resolveDecision(false); return; }
      decisionChild = child;
      let force: NodeJS.Timeout | undefined;
      const stop = () => {
        child.kill("SIGTERM");
        force ??= setTimeout(() => child.kill("SIGKILL"), 1_000);
      };
      signal.addEventListener("abort", stop, { once: true });
      const timeout = setTimeout(() => { timedOut = true; stop(); }, 30_000);
      // Output is never interpreted as a decision or rendered as terminal controls.
      const consume = (chunk: Buffer) => { outputBytes += chunk.byteLength; if (outputBytes > 256 * 1024) { processError = true; stop(); } };
      child.stdout?.on("data", consume); child.stderr?.on("data", consume);
      child.once("error", () => { processError = true; });
      child.once("close", code => {
        clearTimeout(timeout); if (force) clearTimeout(force); signal.removeEventListener("abort", stop);
        if (decisionChild === child) { decisionChild = null; decisionDone = null; }
        // A deadline-triggered SIGTERM can still produce exit zero. Preserve the
        // deadline as uncertain delivery; signed decision read-back is separate.
        resolveDone(); resolveDecision(!closed && !cancelled && !signal.aborted && !processError && !timedOut && code === 0);
      });
    });
  };
  /** What a person adds to an answer: "" for nothing, null when the line was closed. AMC asks again when it cannot take the words. */
  const askWords = async (question: string, signal: AbortSignal): Promise<string | null> => {
    for (;;) {
      const words = (await ask(`${question} Press Enter for nothing. `, signal))?.trim();
      if (words === undefined) return null;
      const refusal = denialWordsRefusal(words);
      if (refusal === null) return words;
      options.error(refusal);
    }
  };
  /** The question ends without a yes: its time is over, or the person stopped the AI. */
  const endWithout = ({ createdTs, expiresTs }: ApprovalInboxItem["request"], signal: AbortSignal): void => {
    const minutes = Math.round((expiresTs - createdTs) / 60_000);
    say(signal.aborted ? `${minutes === 1 ? "1 minute is" : `${minutes} minutes are`} over, so AMC stopped. Nothing was allowed. Ask again when you are here.` : "Stopping this turn; nothing was allowed.");
    cancelTurn();
  };
  /** The yes to this step is recorded already. When AMC cannot keep it for the chat, the next question comes as always. */
  const keepForChat = async (item: ApprovalInboxItem, step: AskedStep, covers: Covers, check: boolean, decisionId: string, account: string): Promise<string> => {
    const { agentId, approvalRequestId } = item.request;
    try {
      const yes = listApprovalDecisions({ workspace, agentId, approvalRequestId }).find(row => row.approvalDecisionId === decisionId);
      if (yes === undefined) throw new Error("no such answer");
      const { until } = await giveYesForChat(workspace, item.request, step, yes, covers);
      if (check) return `This check runs without a question until this chat or goal ends, or until ${clock(Date.parse(until))}. Recorded at this terminal by ${account} (no sign-in).`;
      return `${ALLOWED[covers]} for this chat until ${clock(Date.parse(until))}. Recorded at this terminal by ${account} (no sign-in). /allowed shows it and ends it.`;
    } catch { return "Allowed once. AMC could not keep the yes for the whole chat, so it asks again next time."; }
  };
  const readLetter = async (words: string, allowed: readonly string[], signal: AbortSignal): Promise<string> => (options.answer === undefined ? await ask(words, signal)
    : closed || cancelled || signal.aborted ? null : await options.answer(words, signal, allowed).catch(() => null) ?? "")?.trim().toLowerCase() ?? "";
  const confirmBy = (signal: AbortSignal) => async (question: string, yes = "sign"): Promise<boolean> => ["y", "yes"].includes(await readLetter(`${question} y (${yes}) or n (go back), then Enter: `, ["y", "n"], signal));
  const signingRefused = (error: unknown): false => {
    if (!(error instanceof ListRefusal)) throw error;
    say(error.message);
    return false;
  };
  const reviewed = (event: Raised, item: ApprovalInboxItem): ApprovalInboxItem => {
    const current = loadPending(workspace, event);
    if (current.status !== "PENDING" || current.requestDigestSha256 !== item.requestDigestSha256) throw new Error("This question changed. AMC did not send your answer.");
    return current;
  };
  /** The answer of the person at this terminal, for exactly the question that they read. */
  const recordHere = (event: Raised, item: ApprovalInboxItem, decision: "APPROVED" | "DENIED", words: string, account: string): ReturnType<typeof decideApprovalForIntent>["approval"] => {
    reviewed(event, item);
    options.unlockVault?.();
    return decideApprovalForIntent({ workspace, agentId: item.request.agentId, approvalId: item.request.approvalRequestId,
      decision, mode: item.request.effectiveMode, reviewerAuthentication: "terminal", username: account, userId: account, userRoles: ["OWNER"],
      expectedRequestDigestSha256: approvalRequestBindingDigest(item.request),
      reason: words || terminalReason(decision === "APPROVED", account) }).approval;
  };
  const refuse = async (event: Raised, item: ApprovalInboxItem, signal: AbortSignal, account: string): Promise<void> => {
    const check = event.harnessCheck !== undefined;
    const words = check ? "" : await askWords("Why not, or what instead? The agent reads it.", signal);
    if (closed || cancelled || channelLost) return;
    if (words === null || signal.aborted) { endWithout(item.request, signal); return; }
    const leave = leaves(words);
    recordHere(event, item, "DENIED", leave ? "" : words, account);
    if (leave) return leaveChat("Refused. Recorded without a reason. Leaving the chat.");
    say(check ? "Refused. Recorded. The check does not run." : `Refused. Recorded. The AI is told no${words ? " and reads your words" : ""}, and goes on.`);
  };
  /** This step asks several people, and one person works here alone, so nobody could say yes. They can always say no, and for a tool program they can sign that their own yes is enough. */
  const decideAlone = async (event: Raised, item: ApprovalInboxItem, signal: AbortSignal, more: string, shown: boolean): Promise<void> => {
    const account = cliInitiator(), program = shown ? programHere(workspace, item.request.toolName) : null, way = shown && program === null ? ownYesWay(workspace, item.request.toolName) : null;
    const keys: readonly (readonly [string, string, string])[] = [
      ...(program === null ? [] : [["o", "my own yes is enough", `AMC shows you a paper and you sign it. Then your own yes is enough for the tools of ${program.id}, and AMC asks about this step again.`] as const]),
      ["n", "no", "this step does not run. You can write why, or what the agent should do instead."]
    ];
    say(`${item.request.requiredApprovals === 2 ? "Two" : item.request.requiredApprovals} people have to say yes to this step, and you work here alone. ${program === null ? "So it cannot run now." : `With o you sign that your own yes is enough for the tools of ${program.id}.`}`);
    if (way !== null) say(way);
    for (;;) {
      const word = await readLetter(`Your answer? ${keys.map(([key, words]) => `${key} (${words})`).join(", ")} or ? (more), then Enter. ${options.answer === undefined ? "Anything else" : "Esc"} stops the AI: `, [...keys.map(([key]) => key), "?"], signal);
      if (closed || cancelled || channelLost) return;
      if (signal.aborted) { endWithout(item.request, signal); return; }
      if (word === "?") {
        say(more);
        for (const [key, , means] of keys) say(`With ${key}, ${means}`);
        say(`Your answer is recorded for ${account}, the account of this computer that runs this terminal. Nobody signs in.`);
      } else if (word === "o" && program !== null) {
        options.unlockVault?.();
        const signed = await signProgram(workspace, program.kind, say, confirmBy(signal)).catch(signingRefused);
        // The chat sees the signed rule, takes its question back and asks again. Nobody has to answer this one.
        if (signed) { queuedRequests.delete(event.approvalRequestId); say(`Signed for ${account}. AMC asks about the step again, and now your own yes is enough.`); return; }
        if (closed || cancelled || channelLost) return;
        if (!signal.aborted) say("Nothing changed.");
      } else if (word === "n" || word === "no") return refuse(event, item, signal, account);
      else { endWithout(item.request, signal); return; }
    }
  };
  /** y then Enter at this terminal allows this one call, a, s or r also later steps of this chat, n refuses it, ? says more. After any other word the question comes again; Esc and Ctrl+C stop the turn. Signed in this process. */
  const decideHere = async (event: Raised, item: ApprovalInboxItem, signal: AbortSignal, more: string | null): Promise<void> => {
    const step = askedStep(workspace, item.request), check = event.harnessCheck !== undefined;
    const forChat = step !== null && chatYesRefusal(workspace, item.request, step, true) === null ? step : null;
    const account = cliInitiator();
    // Where an owner allowed it for the folder, or where nobody else could: a folder with one owner.
    const small = step !== null && smallChangesRefusal(workspace, item.request, step, { userId: account, authentication: "terminal" }) === null ? step : null;
    const commands = check || step === null || commandsRefusal(workspace, item.request, step, { userId: account, authentication: "terminal" }) !== null ? null : step;
    const once = small === null && forChat === null && commands === null;
    const command = forChat === null || check || event.helper !== undefined ? null : shellStep(forChat.call), always = command !== null && canAlways(workspace, command) ? command.command : null;
    const asked = step === null || event.helper !== undefined ? null : shellStep(step.call), shut = asked === null || !canOpenSites(workspace) ? null : closedSetFor(workspace, asked.command);
    if (shut !== null) say(`This command needs the web sites for ${shut.title}. They are closed, so it would fail. Type w to open them.`);
    const above = asked !== null && gitBeginsAbove(workspace, asked.command);
    if (above) say(GIT_ABOVE);
    const person = terminalPerson(workspace), own = asked !== null && !above && person !== null && commitWithoutName(workspace, person, asked.command) ? await nameFromGit(workspace) : null;
    if (own !== null) say(`This step makes a commit, and Git does not know your name here yet. Type c to commit as ${own.name} <${own.address}>, the name from your own Git settings.`);
    // A check of the folder and a question from outside the chats of AMC have nobody who hands the words on.
    const tells = !check && item.request.intentId.startsWith("apr_");
    let named = false; // c has done its work
    // One row for each key that works here: the key, its words in the line, and what ? says about it.
    const keys = (): readonly (readonly [string, string, string])[] => [
      ["y", once ? "yes" : "yes, once", "this one step runs. AMC asks again before the next one."],
      ...(small !== null ? [["s", "yes, and all small changes in this chat", SMALL_MEANS] as const] : []),
      ...(small !== null || forChat === null ? [] : [["a", check ? "yes, each time it checks" : always !== null ? "yes, in this chat" : `yes, this ${shellStep(forChat.call) === null ? "tool" : "same command"} until the chat ends`, check ? CHECK_YES_MEANS : chatYesMeans(workspace, item.request.toolName)] as const]),
      ...(always === null ? [] : [["f", "always, in this folder", "AMC shows you the rule and you sign it. Then it runs without a question in every chat of this folder. /rules shows it."] as const]),
      ...(shut === null ? [] : [["w", `open the web sites for ${shut.title}`, "AMC shows you these web sites and you sign for them. Then the commands of an AI in this folder reach them, and AMC asks about this step again."] as const]),
      ...(own === null || named ? [] : [["c", "commit under your name", `all commits in your chats carry this name, and AMC asks about this step again. ${NAME_LATER}`] as const]),
      ...(commands === null ? [] : [["r", "yes, and commands without asking in this chat", `${COMMANDS_MEAN} /allowed ends it at once.`] as const]),
      ...(tells ? [["t", "yes, and tell the agent something", "it is a yes to this one step, and you write a sentence that the agent reads after it."] as const] : []),
      ["n", "no", check ? goal ? "the check does not run, and the goal ends there." : "the check does not run, and AMC says so under the answer." : "this step does not run. You can write why, or what the agent should do instead."]
    ];
    const confirm = confirmBy(signal);
    const prompt = (): string => `Allow this${once ? " once" : ""}? ${keys().map(([key, words]) => `${key} (${words})`).join(", ")} or ? (more), then Enter. ${options.answer === undefined ? "Anything else" : "Esc"} stops the AI: `;
    let word = "", sure = false;
    do {
      if (word === "?") {
        if (more !== null) say(more);
        for (const [key, , means] of keys()) say(`With ${key}, ${means}`);
        say(`Your answer is recorded for ${account}, the account of this computer that runs this terminal. Nobody signs in.`);
      }
      word = await readLetter(prompt(), [...keys().map(([key]) => key), "?"], signal);
      if (closed || cancelled || channelLost) return;
      if (word === "c" && own !== null) {
        try { changeSettings(person!, { "code.chat-name": `${own.name} <${own.address}>` }); named = true; say(`Commits in your chats carry this name now. ${NAME_LATER} Answer the question to go on.`); }
        catch (error) { if (!(error instanceof SettingsError)) throw error; say(error.message); }
      }
      if (word === "r" && commands !== null) {
        say(`With r, ${COMMANDS_MEAN}`);
        sure = await confirm(COMMANDS_ASK, "yes");
        if (closed || cancelled || channelLost) return;
        if (!sure && !signal.aborted) say("Nothing changed."); // when its time is over, the lines below the loop end the question
      }
      if ((word === "f" && always !== null) || (word === "w" && shut !== null)) {
        options.unlockVault?.();
        // The chat sees the new list, takes its question back and looks at the step again. Nobody has to answer it.
        const signed = await (word === "f" ? signAlways(workspace, always!, say, confirm) : signSites(workspace, shut!.id, say, confirm)).catch(signingRefused);
        if (signed) {
          queuedRequests.delete(event.approvalRequestId);
          say(word === "f" ? `Signed for ${account}. The agent goes on, and from now on this command runs here without a question.` : `Signed for ${account}. AMC asks about the step again, because it can reach more than before.`);
          return;
        }
        if (closed || cancelled || channelLost) return;
        if (signal.aborted) { endWithout(item.request, signal); return; }
        word = "?"; more = null;
        say("Nothing changed.");
      }
    } while ((word === "?" || (word === "c" && own !== null) || (word === "r" && commands !== null && !sure)) && !signal.aborted);
    const [lasts, covers]: readonly [AskedStep | null, Covers] = word === "s" ? [small, "small-changes"] : word === "r" ? [commands, "commands"] : [word === "a" ? forChat : null, "step"];
    const decision = word === "y" || word === "yes" || (word === "t" && tells) || lasts !== null ? "APPROVED" : word === "n" || word === "no" ? "DENIED" : null;
    if (decision === null || signal.aborted) { endWithout(item.request, signal); return; }
    if (decision === "DENIED") return refuse(event, item, signal, account);
    const words = word === "t" ? await askWords("What should the agent know? It reads it after the step.", signal) : "";
    if (closed || cancelled || channelLost) return;
    if (words === null || signal.aborted) { endWithout(item.request, signal); return; }
    if (leaves(words)) return leaveChat("Leaving the chat. AMC recorded no answer.");
    const { lastDecisionId } = recordHere(event, item, decision, words, account);
    if (lasts !== null) { say(await keepForChat(item, lasts, covers, check, lastDecisionId, account)); return; }
    const after = approvalOutcomeFields(workspace, item.request.agentId, item.request.approvalRequestId).sentence ?? "";
    say(`Allowed once, recorded for ${account}.${words ? " The agent reads your words after the step." : ""}${USUAL_AFTER.test(after) ? "" : ` ${after}`}`);
  };
  const handle = async (event: Raised): Promise<void> => {
    if (closed || cancelled || channelLost) return;
    let item = loadPending(workspace, event);
    if (item.status !== "PENDING") { say(`Approval ${event.approvalRequestId} is already ${item.status}; no decision requested.`); return; }
    const controller = new AbortController(); promptAbort = controller;
    const expiry = setTimeout(() => controller.abort(), Math.max(0, Math.min(2_147_483_647, item.request.expiresTs - Date.now())));
    try {
      if (options.ready !== undefined) {
        await options.ready(controller.signal);
        if (closed || cancelled || channelLost) return;
        item = loadPending(workspace, event);
        if (item.status !== "PENDING") { say(`Approval ${event.approvalRequestId} is already ${item.status}; no decision requested.`); return; }
      }
      const request = item.request;
      const call = event.call === undefined ? null : parseReportedCall(event.call);
      const what = call !== null && callMatchesRequest(workspace, request, call) ? describeReportedCall(workspace, call) : null;
      const shown = what !== null && what.complete;
      const helper = goal && event.helper === "goal-round" ? undefined : event.helper; // no name that a person gave
      const stay = (request.files ?? []).map(({ path }) => path).filter(path => started.some((word, at) => word === path && started[at - 1] === "--goal-hands-off"));
      // The program that answers ends with its answer or its goal, and what runs in the background ends with it.
      const lines = describeAsk(workspace, item, call, what, harnessCheckTitleOf(event, what), helper).map(line => call?.backgroundMs !== undefined && line.startsWith("  Runs on in the background") ? `${line} It stops when ${goal ? "the goal" : "this answer"} ends.` : line), here = terminalMayDecide(workspace, item, shown);
      // Who may say yes, until when, and the number of the question: with `?`, when one yes at this terminal is all that it needs.
      const usual = here && approvalOutcome(workspace, item)?.sentence === USUAL, alone = !here && request.requiredApprovals > 1 && signsHere(workspace);
      options.log((usual || alone ? lines.slice(0, -1) : lines).join("\n"));
      if (stay.length > 0) say(`You said that ${stay.map(path => oneLineText(path, 200)).join(" and ")} must stay as ${stay.length === 1 ? "it is" : "they are"}. With a yes, the goal ends as not reached.`);
      if (request.toolName === "mcp_sampling" && !shown) { warn("The sampling text could not be shown in full. Sampling was refused."); cancelTurn(); return; }
      if (here) { await decideHere(event, item, controller.signal, usual ? lines.at(-1) ?? null : null); return; }
      if (alone) { await decideAlone(event, item, controller.signal, lines.at(-1) ?? "", shown); return; }
      const way = shown ? ownYesWay(workspace, request.toolName) : null;
      if (way !== null) say(way);
      const shared = shown && request.requiredApprovals > 1;
      say(shared ? "Each person answers for this step only. To sign in, use the file from `amc approvals login`."
        : shown
        ? "This approval needs a signed-in reviewer: type approve, deny or cancel, then give a sign-in file from `amc approvals login`."
        : "Only a signed-in reviewer can allow a call this terminal cannot show in full: type approve (then give a sign-in file from `amc approvals login`), deny, or cancel.");
      /** No answer counts any more. When the time is over, the person hears it. */
      const over = (): boolean => { if (!closed && !cancelled && !channelLost && controller.signal.aborted) endWithout(request, controller.signal); return closed || cancelled || channelLost; };
      let decision: "approve" | "deny";
      for (;;) {
        const choice = (await ask(shared ? "Type y to approve, n to deny, or cancel to stop this turn: "
          : "Approval: approve, deny, or cancel this turn (no default): ", controller.signal))?.trim().toLowerCase();
        if (over()) return;
        if (choice === undefined || choice === "cancel") { cancelTurn(); return; }
        if (leaves(choice)) return leaveChat("Leaving the chat. AMC recorded no answer.");
        if (choice === "approve" || (shared && (choice === "y" || choice === "yes"))) { decision = "approve"; break; }
        if (choice === "deny" || (shared && (choice === "n" || choice === "no"))) { decision = "deny"; break; }
        if (!shared) { warn("AMC needs a yes or a no, so it stopped this turn."); cancelTurn(); return; }
        warn(choice === "f" ? "This step needs more than one person each time. Type yes, no or cancel." : "Type yes, no or cancel.");
      }
      let actor: ReturnType<typeof readNativeApprovalActor>;
      for (;;) {
        if (tokenFile === null) {
          const path = (await ask("Where is your private sign-in file? Type its path, or press Enter to stop: ", controller.signal))?.trim();
          if (over()) return;
          if (!path) { cancelTurn(); return; }
          if (leaves(path)) return leaveChat("Leaving the chat. AMC recorded no answer.");
          tokenFile = resolve(workspace, path);
        }
        try { actor = readNativeApprovalActor(workspace, tokenFile); break; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          tokenFile = null;
          warn("AMC could not find that file. Check the path and try again.");
        }
      }
      if (!actor.roles.some(role => request.rolesAllowed.includes(role))) throw new Error("Your authenticated roles are not allowed to decide this request");
      const answered = (current: ApprovalInboxItem): boolean => {
        if (decision !== "approve" || !request.requireDistinctUsers || !alreadyApproved(countedApprovalDecisions(current.decisions), actor)) return false;
        const after = approvalOutcome(workspace, current)?.sentence;
        say(`You said yes to this already. ${after?.replace("It runs when the second person says yes.", "It runs when another person says yes too.") ?? "This question stays open."}`);
        return true;
      };
      if (request.requireDistinctUsers && decision === "approve" && answered(reviewed(event, item))) return;
      say(`Signed in as ${oneLineText(actor.username, 80)}.`);
      const reason = await ask(`Reason to ${decision} this exact request (required, up to 1000 characters): `, controller.signal);
      if (over()) return;
      if (reason === null || !reason.trim() || reason.trim().length > 1000) { warn("No valid decision reason received; cancelling this turn."); cancelTurn(); return; }
      if (leaves(reason)) return leaveChat("This answer needs a reason. AMC recorded no answer. Leaving the chat.");
      if (closed || cancelled || controller.signal.aborted) { cancelTurn(); return; }
      const current = reviewed(event, item);
      if (answered(current)) return;
      const args = ["approvals", decision, "--agent", request.agentId,
        ...(decision === "approve" ? ["--mode", request.effectiveMode.toLowerCase()] : []),
        "--reason", reason.trim(), "--username", actor.username, "--roles", actor.roles.join(","), "--user-id", actor.userId,
        "--session-token-file", tokenFile, "--expect-request-digest", item.requestDigestSha256, "--", request.approvalRequestId];
      const completed = await decide(args, controller.signal);
      if (closed) return;
      const after = loadPending(workspace, event);
      // The page can record this person's yes while the signed-in command is starting.
      if (!completed && !cancelled && !controller.signal.aborted && after.status === "PENDING" && after.requestDigestSha256 === item.requestDigestSha256 && answered(after)) return;
      const kind = decision === "deny" ? "DENY" : request.effectiveMode === "EXECUTE" ? "APPROVE_EXECUTE" : "APPROVE_SIMULATE";
      const signed = after.decisions.find(row => !current.decisions.some(old => old.approvalDecisionId === row.approvalDecisionId)
        && row.userId === actor.userId && row.username === actor.username && row.decision === kind
        // The CLI binds a decision to the engine's binding digest (initiator left out), so either digest names this request.
        && (row.requestDigestSha256 === item.requestDigestSha256 || row.requestDigestSha256 === approvalRequestBindingDigest(item.request)));
      if (!completed || !signed) {
        warn(signed ? "The decision is recorded, but its command did not complete cleanly. No retry was sent; inspect approval delivery." : "No matching signed decision was confirmed. No approval or successful execution is claimed.");
        cancelTurn(); return;
      }
      if (shared) {
        say(`AMC recorded your ${decision === "approve" ? "yes" : "no"}. ${approvalOutcome(workspace, after)?.sentence ?? ""}`.trim());
        return;
      }
      say(`Signed ${decision} decision ${signed.approvalDecisionId}; request status ${after.status}, quorum ${after.quorum.received}/${after.quorum.required}.`);
      if (after.status === "PENDING") say("More approval is required. Another eligible reviewer can use the existing approvals CLI; this terminal does not manufacture additional identities. Ctrl-C cancels the turn.");
    } finally {
      clearTimeout(expiry); controller.abort(); if (promptAbort === controller) promptAbort = null;
    }
  };
  const onMessage = (value: unknown) => {
    if (closed || cancelled || channelLost) return;
    if (!raised(value, options.agentId ?? "default")) {
      if (value !== null && typeof value === "object" && (value as { type?: unknown }).type === "amc/native-approval-raised") {
        warn("Native approval IPC had an invalid request identity; cancelling the turn."); cancelTurn();
      }
      return;
    }
    if (seen.has(value.approvalRequestId)) return;
    if (seen.size >= 128 || pending >= 8) { warn("Native approval prompt queue exceeded its bound; cancelling the turn."); cancelTurn(); return; }
    seen.add(value.approvalRequestId); queuedRequests.set(value.approvalRequestId, value); pending++;
    queue = queue.then(() => handle(value)).catch(error => {
      if (!closed) { warn(`Native approval review refused: ${JSON.stringify(error instanceof Error ? error.message.slice(0, 600) : "request or identity unavailable")}. No decision was invented.`); cancelTurn(); }
    }).finally(() => { pending--; });
  };
  const onClose = () => { void close(); };
  const onDisconnect = () => {
    if (closed) return;
    channelLost = true;
    // Node disconnects IPC during ordinary child exit, before `close` and often
    // before exitCode is visible. The signed queue, not event timing, tells us
    // whether a reviewer decision is still outstanding.
    let unfinished = false;
    for (const event of queuedRequests.values()) {
      try { unfinished ||= loadPending(workspace, event).status === "PENDING"; }
      catch { unfinished = true; }
    }
    if (unfinished) {
      if (!cancelled) warn("Native approval IPC closed with an undecided or unverified request; cancelling the turn.");
      promptAbort?.abort(); cancelTurn();
    } else if (decisionChild === null) promptAbort?.abort();
    // Do not kill a completed decision's delivery child merely because its
    // asking process is exiting normally. Actual close owns final disposal.
  };
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true; options.child.removeListener("message", onMessage); options.child.removeListener("close", onClose); options.child.removeListener("disconnect", onDisconnect);
    if (promptAbort !== null) { promptAbort.abort(); cancelTurn(); }
    const child = decisionChild, done = decisionDone;
    closing = (async () => {
      if (child && done) {
        child.kill("SIGTERM");
        const force = setTimeout(() => child.kill("SIGKILL"), 1_000);
        try { await done; } finally { clearTimeout(force); }
      }
      await queue;
    })();
    return closing;
  };
  options.child.on("message", onMessage); options.child.once("close", onClose); options.child.once("disconnect", onDisconnect);
  return { cancel: () => { if (!closed) cancelTurn(); }, close };
}
