import { BUSY_AT_START, busyWords, RECORDS_BUSY, recordsBusy } from "../ledger/recordsBusy.js";
import { userInfo } from "node:os";
import { sha256Hex } from "../utils/hash.js";
import { agentMarker } from "../vault/operatorContext.js";
import type { SteeringOwner } from "../agent/steering.js";
import chalk from "chalk";
import { Option, type Command } from "commander";
import { ABOUT, parseRunLimits, type RunLimits } from "../agent/runLimits.js";
import { listenForChatSteerFrames, listenForSteerFrames, type SteerTarget } from "../agent/steerIpc.js";
import { newestWords } from "../session/chatRows.js";
import { resolveLatestSession } from "../session/latestSession.js";
import { SessionResumeRefused } from "../session/sessionResume.js";
import { CleanupUnconfirmed } from "../agent/cleanupUnconfirmed.js";
import { escapeTerminalControls } from "../tools/builtin/askUserTool.js";
import type { AgentLoopCliIo, RunOptions } from "../cli-agent-options.js";
import { liveNativeFailureGuidance, renderNativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { KEYS_CLOSED_FINDING } from "../ledger/sessionVerification.js";
import { NEVER_CLOSED_FINDING, startRefusalFinding, startRefusalNextAction } from "../session/startRefusal.js";
import { DEFAULT_HANDOFF_NOTE_LIMIT, handoffFlags } from "../session/handoffNote.js";
import type { NativeValidationPlan } from "../agent/nativeValidation.js";
import { COPY_HELP, copyForRun } from "./copyOption.js";
import { ONLY_TOOLS_HELP, onlyTools, type OnlyTools } from "./onlyTools.js";

/**
 * The `agent-loop run` and `chat` flags for session continuity and run bounds (SH-LOOP-01/02/04/06):
 * `--continue`, `--plan`, `--stop <condition>` and `--interactive-steer`. Their rules live here so
 * the run command composes them without carrying them, in the style of agentLoopBreadthOptions.
 */

export interface ContinuityOptions extends RunOptions {
  readonly continue?: boolean;
  readonly plan?: boolean;
  readonly stop?: readonly string[];
  readonly interactiveSteer?: boolean;
  readonly forkWords?: boolean; readonly leaveSteps?: boolean; readonly forkFinished?: boolean;
  readonly continueFrom?: string;
  readonly note?: string;
  readonly onlyTools?: string;
  readonly copy?: string;
}

const CONTINUE_FROM_HELP = "with --note: open a new child of this verified session that copies no conversation and starts from the note";
const NOTE_HELP = `with --continue-from: the handoff note file (UTF-8 text), recorded once as the child's first conversation row. A note may be at most ${DEFAULT_HANDOFF_NOTE_LIMIT} bytes under the default ops policy`;

const CONTINUE_HELP = "continue the most recent released native session for this agent in this workspace (the same flags as its original run are required)";
const STOP_HELP = "repeatable run limit: max-turns:N (highest session turn number that may open), max-tokens:N (provider-reported tokens over the session), "
  + "timeout-ms:N (wall clock from start) or max-cost-usd:D (indicative cost over the session; stops if a request has no known cost); uncounted:about lets max-tokens and max-cost-usd count a stopped or failed request by an estimate in place of ending there; a breach is a signed cancel with cause limit. "
  + "Stricter turn guards: repeated-calls:N (2-5, default: the 5th identical call in one turn ends it), malformed-responses:N (1-3, default 3), denials:N (1-5, default 5 refusals in one turn)";

function collect(value: string, previous: string[] = []): string[] { return [...previous, value]; }

export function withContinuityRunOptions(command: Command): Command {
  return command
    .option("--continue", CONTINUE_HELP)
    .option("--plan", "plan mode: only READ_ONLY tools are offered; delegate, workflow and job_kill are withheld; the plan is recorded with the plan tool and executed by a later turn without --plan")
    .option("--stop <condition>", STOP_HELP, collect).option("--only-tools <names>", ONLY_TOOLS_HELP)
    .option("--continue-from <id>", CONTINUE_FROM_HELP).option("--note <file>", NOTE_HELP)
    .option("--fork-words", "with --fork-from: copy only the words of the chat, which every AI can read; refused when it used tools or files")
    .option("--leave-steps", "with --fork-words: copy the words of a chat that used tools, files or pictures too; those stay in the old chat")
    .option("--fork-finished", "with --fork-from: copy up to the last finished answer, also while a newer one is being written or after it broke off")
    .option("--copy <name>", COPY_HELP)
    .option("--interactive-steer", "accept steer, queue and withdraw frames from the AMC parent over dedicated Node IPC; each is answered with its signed inbox receipt");
}

export function withContinuityChatOptions(command: Command): Command {
  return command.option("--continue", "go on with your newest chat in this folder").option("--stop <condition>", STOP_HELP, collect).option("--only-tools <names>", ONLY_TOOLS_HELP)
    .addOption(new Option("--as-begun", "use the original settings for a copy opened by amc session open").hideHelp())
    .addOption(new Option("--ai <company/model>", "the AI to chat with, for example ollama/llama3.2").conflicts(["provider", "model"]))
    .hook("preAction", async chat => { // one word for --provider and --model
      const { ai } = chat.opts<{ ai?: string }>();
      if (ai !== undefined) Object.entries((await import("../llm/aiCompanies.js")).splitAi(ai)).forEach(([name, value]) => { chat.setOptionValue(name, value); });
    })
    .option("--set <name=value>", "a chat setting for this chat only, for example chat.effort=high; repeat it for more (docs/SETTINGS_LIST.md)", collect)
    .option("--plan", "start in plan mode: each task runs with --plan, so the agent can only read; /plan turns it off or on")
    .option("--no-plan", "start in write mode even when the resumed session's last turn ran in plan mode");
}

export interface ContinuityRun {
  /** The session `--continue` chose, to flow into `--session`. */
  readonly session: string | undefined;
  readonly continued: boolean;
  readonly planMode: boolean;
  /** `--only-tools`, for the toolset; absent without it. */
  readonly onlyTools?: OnlyTools;
  /** The copy of the folder that the chat works in; absent, it works in the folder. */
  readonly folderCopy?: string;
  readonly runLimits: RunLimits | undefined;
  readonly interactiveSteer: boolean;
  readonly chatOwner?: SteeringOwner;
  /** HL-22: the parent and the note's text, read once here; null without --continue-from. */
  readonly handoff: { readonly parentSessionId: string; readonly note: string } | null;
  /** Installs the IPC steer listener on the composed handle; a no-op without `--interactive-steer`. */
  listen(target: SteerTarget): () => void;
}

/** Resolve `--continue` to a session id, or report why none can be continued; null after a reported refusal. */
export function continuedSession(io: AgentLoopCliIo, context: { readonly workspace: string; readonly agentId: string }, latest = resolveLatestSession(context)): string | null {
  const { newer, reason } = newestWords(context.workspace, context.agentId, latest);
  if (newer !== null) io.error(escapeTerminalControls(newer));
  if (latest.ok) return latest.session.sessionId;
  // Session and agent ids come from the ledger (imported sessions included): escaped like the chat picker's rows.
  io.error(chalk.red(escapeTerminalControls(reason!)));
  for (const row of latest.skipped) io.error(chalk.dim(escapeTerminalControls(`  ${row.sessionId}: ${row.reason}`)));
  io.fail();
  return null;
}

function chatSteeringOwner(io: AgentLoopCliIo): SteeringOwner | undefined {
  if (agentMarker() !== null) return undefined;
  try {
    const { uid, username } = userInfo();
    return { surface: "chat", principalRef: uid >= 0 ? `terminal-uid:${uid}` : `terminal-account:${sha256Hex(username)}` };
  } catch {
    io.error("Chat steering is unavailable because the local account could not be identified.");
    return undefined;
  }
}

/** Validates the continuity flags against the rest of the run; null after a reported refusal. */
export function resolveContinuityRun(io: AgentLoopCliIo, opts: ContinuityOptions, context: {
  readonly workspace: string; readonly agentId: string; readonly wantsDelegation: boolean; readonly toolMode: string;
  readonly namedByPreset: boolean; readonly checks: NativeValidationPlan["checks"] | undefined;
}): ContinuityRun | null {
  const refuse = (message: string): null => { io.error(chalk.red(message)); io.fail(); return null; };
  let handoff: ContinuityRun["handoff"];
  try { handoff = handoffFlags(opts, context.workspace); } catch (error) { return refuse(error instanceof Error ? error.message : String(error)); }
  if (opts.continue && (opts.session !== undefined || opts.forkFrom !== undefined)) return refuse("--continue chooses the session itself; it cannot be combined with --session or --fork-from.");
  if (opts.forkWords && opts.forkFrom === undefined) return refuse("--fork-words needs --fork-from <id>, the chat whose words are copied.");
  if (opts.forkFinished && opts.forkFrom === undefined) return refuse("--fork-finished needs --fork-from <id>, the chat that is copied.");
  if (opts.leaveSteps && !opts.forkWords) return refuse("--leave-steps needs --fork-words: without it all of the chat is copied.");
  if (opts.plan && ((context.wantsDelegation && opts.delegateScope?.trim() !== "READ_ONLY") || opts.goalRounds !== undefined)) return refuse("--plan cannot be combined with --goal-rounds, or with --delegate unless --delegate-scope is READ_ONLY: a child's toolset is built after plan mode narrows the root's, so the restriction would not reach it.");
  if (opts.plan && context.toolMode !== "workspace") return refuse("--plan narrows the workspace tools; add --tools workspace.");
  if (opts.plan && (opts.validate?.length ?? 0) > 0) return refuse("--plan cannot be combined with --validate: public checks run through bash, which plan mode denies, so they could only fail.");
  const picked = onlyTools(context.workspace, opts.onlyTools, { agentId: context.agentId, toolMode: context.toolMode, preset: context.namedByPreset, delegate: context.wantsDelegation,
    mcp: opts.mcpConfig !== undefined, code: opts.toolMode === "code", checks: context.checks });
  if (typeof picked === "string") return refuse(picked);
  if (opts.interactiveSteer && (typeof process.send !== "function" || !process.connected)) return refuse("--interactive-steer requires an AMC parent with a dedicated IPC channel (child_process.fork or native chat).");
  if (opts.interactiveSteer && opts.goalRounds !== undefined) return refuse("--interactive-steer steers the root turn, and --goal-rounds runs none: each round is a delegated child.");
  if (opts.interactiveSteer && opts.workflowPlan !== undefined) return refuse("--interactive-steer needs a root turn, and a workflow pass runs none.");
  const limits = parseRunLimits(opts.stop);
  if (!limits.ok) return refuse(`--stop: ${limits.reason}`);
  // The rounds of a goal take the guards of the run and count its tokens and dollars together (LimitFamily). A workflow pass takes none.
  const guardOnly = limits.conditions.length > 0 && limits.conditions.every(condition => /^(repeated-calls|malformed-responses|denials):/.test(condition));
  if (guardOnly && opts.workflowPlan !== undefined) return refuse(`--stop repeated-calls, malformed-responses and denials make the root turn's guards stricter, and --workflow-plan runs no root turn. Each delegated child keeps the default guards (5 identical calls, 3 malformed responses, 5 refusals in one turn). Leave these --stop settings out.`);
  if ((limits.limits.maxTurns ?? limits.limits.deadlineMs) !== undefined && opts.goalRounds !== undefined) return refuse("--stop bounds the root driver with max-turns and timeout-ms, and --goal-rounds runs no root turn: each round is a delegated child, bounded by --delegate-stop and the round ceiling.");
  if (limits.conditions.length > 0 && opts.workflowPlan !== undefined) return refuse("--stop needs a root turn. Use --delegate-stop to bound children in a workflow pass.");
  let session = opts.session;
  if (opts.continue) {
    const chosen = continuedSession(io, context);
    if (chosen === null) return null;
    session = chosen;
    (opts.json ? io.error : io.log)(chalk.dim(escapeTerminalControls(`continuing session ${chosen}`)));
  }
  const place = copyForRun(context.workspace, opts.copy, { from: session ?? opts.forkFrom ?? handoff?.parentSessionId, toolMode: context.toolMode,
    beside: context.wantsDelegation || opts.goalRounds !== undefined || opts.workflowPlan !== undefined || opts.mcpConfig !== undefined || opts.toolMode === "code" || context.checks !== undefined });
  if ("refused" in place) return refuse(place.refused);
  if (limits.conditions.length > 0) (opts.json ? io.error : io.log)(chalk.dim(`run limits: ${limits.conditions.filter(one => one !== ABOUT).join(", ")}; a breach ends the run with a signed limit cause${limits.limits.about ? ", and a stopped or failed request counts by an estimate" : ""}`));
  if (opts.plan) (opts.json ? io.error : io.log)(chalk.dim("plan mode: only READ_ONLY tools run in this turn; execute the plan with a later turn without --plan"));
  const interactiveSteer = opts.interactiveSteer === true;
  const chatOwner = interactiveSteer ? chatSteeringOwner(io) : undefined;
  return {
    ...(chatOwner === undefined ? {} : { chatOwner }), ...(picked === undefined ? {} : { onlyTools: picked }), ...(place.name === undefined ? {} : { folderCopy: place.name }),
    session, handoff, continued: opts.continue === true, planMode: opts.plan === true,
    runLimits: limits.conditions.length === 0 ? undefined : limits.limits, interactiveSteer,
    listen: target => {
      if (!interactiveSteer) return () => undefined;
      const stopLegacy = listenForSteerFrames(target, process as unknown as Parameters<typeof listenForSteerFrames>[1]);
      const stopChat = target.steerChat && listenForChatSteerFrames(target.steerChat,
        process as unknown as Parameters<typeof listenForChatSteerFrames>[1],
        () => io.error("The chat parent could not receive a steering message. Inspect the session for its recorded outcome."));
      return () => { stopChat?.(); stopLegacy(); };
    }
  };
}

/**
 * `--continue` chose a session the new flags cannot resume. Reported by name so the operator can restore the
 * original flags or pick another session; the error is otherwise rethrown unchanged.
 */
export function reportContinueRefusal(io: AgentLoopCliIo, error: unknown, continued: string | undefined): boolean {
  if (continued === undefined || !(error instanceof SessionResumeRefused) || error.code !== "CONFIGURATION_MISMATCH") return false;
  io.error(chalk.red(escapeTerminalControls(`CONTINUE_CONFIGURATION_MISMATCH: session ${continued} was recorded under different execution settings or signed policy. ${error.message} Restore the original flags (provider, model, tools, approval, max-steps, compaction) or name another session with --session <id>.`)));
  io.fail();
  return true;
}

/** The runner calls onReady before it can submit a prompt. Later failures may follow a completed request. */
export function reportRecordsBusy(io: AgentLoopCliIo, error: unknown, beforeReady: boolean, json: boolean): boolean {
  if (!recordsBusy(error)) return false;
  const code = beforeReady ? BUSY_AT_START : RECORDS_BUSY;
  const message = busyWords(code);
  if (json) io.log(JSON.stringify({ ok: false, refused: { code, summary: message } }));
  io.error(message);
  io.fail();
  return true;
}

/** The answer that was written and recorded before something it had started did not confirm its end, or null. The exit code says that not all is known. */
export function answerDespiteCleanup<Outcome>(io: AgentLoopCliIo, error: unknown): Outcome | null {
  if (!(error instanceof CleanupUnconfirmed) || error.answered === undefined) return null;
  io.error(chalk.yellow("Something that a step started did not confirm its end. The answer is recorded. AMC does not know how that step ended."));
  return error.answered as Outcome;
}

/**
 * A session start refused because the history failed authentication: the code, its fixed guidance and the first finding
 * (already reduced to printable text, startRefusal.ts), in words on stderr and also as one JSON object under --json.
 * Never a path or key material.
 */
export function reportEvidenceIntegrityRefusal(io: AgentLoopCliIo, error: unknown, json: boolean | undefined): boolean {
  const finding = startRefusalFinding(error);
  const live = liveNativeFailureGuidance(error);
  if (finding === undefined || live.code !== "AMC_EVIDENCE_INTEGRITY") return false;
  const next = startRefusalNextAction(finding), closed = finding === KEYS_CLOSED_FINDING || finding === NEVER_CLOSED_FINDING;
  const guidance = next === undefined ? live : { ...live, nextAction: next, ...(closed && { summary: finding }) };
  if (json) io.log(JSON.stringify({ ok: false, refused: { code: guidance.code, summary: guidance.summary, nextAction: guidance.nextAction, firstFailure: finding } }));
  // In words on stderr too: native chat runs this command with --json and shows the child's stderr to the person.
  // The renderer rebuilds the code's fixed text; a finding-specific step (AMC's own constant text) replaces its Next line.
  if (closed) { io.error(chalk.red(`Session start refused. ${finding}\n  Next: ${next}`)); io.fail(); return true; }
  const rendered = renderNativeFailureGuidance(live);
  const shown = next === undefined ? rendered : rendered.replace(/\n {2}Next: [\s\S]*$/, `\n  Next: ${next}`);
  io.error(chalk.red(escapeTerminalControls(`Session start refused. ${shown}\n  First failure: ${finding}`)));
  io.fail();
  return true;
}
