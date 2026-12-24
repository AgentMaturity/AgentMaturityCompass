import { spawn, type ChildProcess } from "node:child_process";
import chalk from "chalk";
import { resolve } from "node:path";
import { approvalRequestBindingDigest } from "../approvals/approvalChainStore.js";
import { getApprovalInboxItem, type ApprovalInboxItem } from "../approvals/approvalInbox.js";
import { approvalOutcome, approvalOutcomeFields } from "../approvals/approvalOutcome.js";
import { loadApprovalPolicy } from "../approvals/approvalPolicyEngine.js";
import { approvalRuleForCall } from "../rules/callRule.js";
import { terminalApproverAllowed } from "../approvals/approvalQuorum.js";
import { cliInitiator, decideApprovalForIntent } from "../approvals/approvalEngine.js";
import { interactiveOperator } from "../vault/operatorContext.js";
import { readNativeApprovalActor } from "./nativeApprovalIdentity.js";
import { callMatchesRequest, describeReportedCall, parseReportedCall, type ReportedCall } from "./nativeApprovalPreview.js";
import { CHANGES, colourChange } from "./nativeChatSteps.js";
import { escapeTerminalControls, oneLineText } from "../utils/terminalEscape.js";
import { ownSentence } from "../utils/terminalMarkdown.js";
import { runtimeChildEnv } from "../utils/providerKeys.js";

export interface NativeApprovalPromptOptions {
  readonly child: ChildProcess; readonly workspace: string; readonly entry: string;
  /** Pin the expected identity before receiving any child messages. */
  readonly agentId?: string;
  /** The parent should cancel its readline question when this signal aborts. */
  readonly question: (prompt: string, signal?: AbortSignal) => Promise<string | null>;
  /** An approval's y or n typed after the prompt, then Enter; null for anything else (Esc, Ctrl-C, a paste, a closed terminal). Falls back to `question`. */
  readonly answer?: (prompt: string, signal: AbortSignal) => Promise<string | null>;
  /** Comes back when the person does not type anything else, so that the request and its question stand together. */
  readonly ready?: (signal: AbortSignal) => Promise<void>;
  /** Opens the vault in this process before a terminal decision is signed, when chat holds its passphrase. */
  readonly unlockVault?: () => void;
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
function terminalMayDecide(workspace: string, item: ApprovalInboxItem, shown: boolean): boolean {
  if (!shown || !interactiveOperator({ workspace }).ok || !terminalApproverAllowed(item.request)) return false;
  try { return terminalApproverAllowed(approvalRuleForCall(loadApprovalPolicy(workspace), item.request)); }
  catch { return false; }
}
const ROLE_WORDS: Record<string, string> = { OWNER: "an owner", APPROVER: "an approver", AUDITOR: "an auditor", OPERATOR: "an operator", VIEWER: "a viewer", AGENT: "an agent" };
type CallView = ReturnType<typeof describeReportedCall>;
/** HP-04: the check's title, only when the run marked this request as raised by its own validation path. */
const harnessCheckTitleOf = (event: Raised, what: CallView | null): string | null =>
  what !== null && typeof event.harnessCheck === "string" && event.harnessCheck.length > 0 ? event.harnessCheck.slice(0, 160) : null;
/** The request in a few plain lines: what the call would do (or why it cannot be shown), and what the approval needs. Lines of the call stay as they are. */
function describeAsk(workspace: string, item: ApprovalInboxItem, call: ReportedCall | null, what: CallView | null, check: string | null = null, helper?: unknown): string[] {
  const request = item.request, who = typeof helper === "string" ? `The helper "${oneLineText(helper, 80)}"` : "The agent";
  const needs = request.requiredApprovals <= 1 ? "one approval" : `${request.requiredApprovals} approvals`;
  const server = request.toolName === "mcp_sampling" && what !== null && call?.rawArguments === undefined ? call?.arguments?.server : undefined;
  const requester = typeof server === "string" ? `MCP server "${oneLineText(server, 32)}"` : "An MCP server";
  return [
    ownSentence(chalk.bold(request.toolName === "mcp_sampling" ? `${requester} asks AMC to send ${what === null ? "its text" : "the text below"} to the model and return the answer to that server.`
      : check !== null ? `AMC wants to run its configured check "${escapeTerminalControls(check)}" (set by a person, not by the agent), because the agent changed files:`
      : what === null ? `${who} wants to use the tool "${request.toolName}".` : `${who} wants to: ${what.title}`)),
    ...(what === null
      ? [ownSentence(call === null ? "  AMC cannot show this call here: the run did not send its arguments." : "  AMC cannot show this call here: the arguments sent do not match the signed request.")]
      : [...what.lines.map(line => `  ${CHANGES.has(request.toolName) ? colourChange(line) : line}`), ...(what.complete ? [] : [ownSentence("  Part of this call is not shown here, so it cannot be allowed from this terminal alone.")])]),
    ownSentence(`Needs ${needs} from ${request.rolesAllowed.map(role => ROLE_WORDS[role] ?? role.toLowerCase()).join(" or ")}${request.requireDistinctUsers ? ", each a different person who did not start this chat" : ""}. ` +
      `Kind: ${request.actionClass}, risk ${request.riskTier}. ${approvalOutcome(workspace, item)?.sentence ?? ""} Asks until ${new Date(request.expiresTs).toLocaleTimeString()}. Request ${request.approvalRequestId}.`)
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
  /** y then Enter at this terminal allows this one call, n refuses it, anything else stops the turn. Signed in this process. */
  const decideHere = async (event: Raised, item: ApprovalInboxItem, signal: AbortSignal): Promise<void> => {
    const prompt = "Allow this once? y (yes) or n (no), then Enter. Anything else stops the AI: ";
    const answer = options.answer === undefined ? await ask(prompt, signal) : closed || cancelled || signal.aborted ? null : await options.answer(prompt, signal).catch(() => null);
    if (closed || cancelled || channelLost) return;
    const word = (answer ?? "").trim().toLowerCase();
    const decision = word === "y" || word === "yes" ? "APPROVED" : word === "n" || word === "no" ? "DENIED" : null;
    if (decision === null || signal.aborted) { say("Stopping this turn; nothing was allowed."); cancelTurn(); return; }
    const current = loadPending(workspace, event);
    if (current.status !== "PENDING" || current.requestDigestSha256 !== item.requestDigestSha256) throw new Error("The approval changed while you were reviewing it; no decision recorded");
    options.unlockVault?.();
    const account = cliInitiator();
    decideApprovalForIntent({ workspace, agentId: item.request.agentId, approvalId: item.request.approvalRequestId,
      decision, mode: item.request.effectiveMode, reviewerAuthentication: "terminal", username: account, userId: account, userRoles: ["OWNER"],
      expectedRequestDigestSha256: approvalRequestBindingDigest(item.request),
      reason: `${decision === "APPROVED" ? "Allowed" : "Refused"} by typing at the interactive chat terminal of OS account ${account}; nobody signed in.` });
    say(decision === "APPROVED"
      ? `Allowed once. Recorded as approved at this terminal by ${account} (no sign-in); it covers only this call. ${approvalOutcomeFields(workspace, item.request.agentId, item.request.approvalRequestId).sentence ?? ""}`
      : "Refused. Recorded at this terminal; the agent is told no and the turn goes on.");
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
      options.log(describeAsk(workspace, item, call, what, harnessCheckTitleOf(event, what), event.helper).join("\n"));
      if (request.toolName === "mcp_sampling" && !shown) { warn("The sampling text could not be shown in full. Sampling was refused."); cancelTurn(); return; }
      if (terminalMayDecide(workspace, item, shown)) { await decideHere(event, item, controller.signal); return; }
      say(shown
        ? "This approval needs a signed-in reviewer: type approve, deny or cancel, then give a sign-in file from `amc approvals login`."
        : "Only a signed-in reviewer can allow a call this terminal cannot show in full: type approve (then give a sign-in file from `amc approvals login`), deny, or cancel.");
      const choice = await ask("Approval: approve, deny, or cancel this turn (no default): ", controller.signal);
      if (closed || cancelled || channelLost) return;
      if (choice === null || choice.trim().toLowerCase() === "cancel") { cancelTurn(); return; }
      const decision = choice.trim().toLowerCase();
      if (decision !== "approve" && decision !== "deny") { warn("No explicit approve/deny decision received; cancelling this turn."); cancelTurn(); return; }
      if (tokenFile === null) {
        const path = await ask("Path to an existing private tracked workspace session token file (not the token; blank cancels): ", controller.signal);
        if (closed || cancelled || channelLost) return;
        if (!path?.trim()) { warn("An authenticated reviewer session is required. Configure workspace login before approving; no identity was invented."); cancelTurn(); return; }
        tokenFile = resolve(workspace, path.trim());
      }
      const actor = readNativeApprovalActor(workspace, tokenFile);
      if (!actor.roles.some(role => request.rolesAllowed.includes(role))) throw new Error("Your authenticated roles are not allowed to decide this request");
      say(`Reviewer ${JSON.stringify(actor.username)}; authenticated roles ${actor.roles.join(", ")}. Required distinct-user quorum remains in force.`);
      const reason = await ask(`Reason to ${decision} this exact request (required, up to 1000 characters): `, controller.signal);
      if (closed || cancelled || channelLost) return;
      if (reason === null || !reason.trim() || reason.trim().length > 1000) { warn("No valid decision reason received; cancelling this turn."); cancelTurn(); return; }
      if (closed || cancelled || controller.signal.aborted) { cancelTurn(); return; }
      const current = loadPending(workspace, event);
      if (current.status !== "PENDING" || current.requestDigestSha256 !== item.requestDigestSha256) throw new Error("The approval changed while you were reviewing it; no decision sent");
      const args = ["approvals", decision, "--agent", request.agentId,
        ...(decision === "approve" ? ["--mode", request.effectiveMode.toLowerCase()] : []),
        "--reason", reason.trim(), "--username", actor.username, "--roles", actor.roles.join(","), "--user-id", actor.userId,
        "--session-token-file", tokenFile, "--expect-request-digest", item.requestDigestSha256, "--", request.approvalRequestId];
      const completed = await decide(args, controller.signal);
      if (closed) return;
      const after = loadPending(workspace, event);
      const kind = decision === "deny" ? "DENY" : request.effectiveMode === "EXECUTE" ? "APPROVE_EXECUTE" : "APPROVE_SIMULATE";
      const signed = after.decisions.find(row => !item.decisions.some(old => old.approvalDecisionId === row.approvalDecisionId)
        && row.userId === actor.userId && row.username === actor.username && row.decision === kind
        // The CLI binds a decision to the engine's binding digest (initiator left out), so either digest names this request.
        && (row.requestDigestSha256 === item.requestDigestSha256 || row.requestDigestSha256 === approvalRequestBindingDigest(item.request)));
      if (!completed || !signed) {
        warn(signed ? "The decision is recorded, but its command did not complete cleanly. No retry was sent; inspect approval delivery." : "No matching signed decision was confirmed. No approval or successful execution is claimed.");
        cancelTurn(); return;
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
      warn("Native approval IPC closed with an undecided or unverified request; cancelling the turn.");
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
