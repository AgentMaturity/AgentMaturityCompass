import { finalTurnCheck, taskCompletion, type TaskCompletion } from "../agent/taskCompletion.js";
import { fstatSync } from "node:fs";
import chalk from "chalk";
import type { Command } from "commander";
import type { LoopNotification } from "../agent/loopTypes.js";
import type { AgentRunSummary } from "../agent/runReport.js";
import type { LiveTextPreviewEvent } from "../llm/adapter/liveTextPreview.js";
import { LIVE_TEXT_MISMATCH_WORDS } from "../session/liveTextCommitRule.js";
import type { RoundStop } from "../autonomy/goalRounds.js";
import { COMMITTED_CURSOR_START, chargeUpdateBudget, projectCommittedTail, type CommittedCursor } from "../acp/acpCommittedStream.js";
import { liveNativeFailureGuidance } from "../agent/nativeFailureGuidance.js";
import { INTEGRITY_FAILED, type ExecutionStatus } from "../execution/executionContract.js";
import { sessionReceipts } from "../execution/executionStatus.js";
import type { AgentLoopCliIo } from "../cli-agent-options.js";
import type { ComposedTurnHandle } from "../kernel/agentLoopRunner.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import type { EvidenceEvent } from "../types.js";
import { workspaceCheckFailed } from "../agent/turnVerification.js";
import type { SessionResumeNotice } from "../session/sessionOrphanDisposition.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";

/**
 * Headless `agent-loop run` (SH-UI-01): the prompt from stdin, `--output-format text|json|stream-json`, and the exit
 * code table. `stream-json` writes one JSON event per line on stdout and nothing else there; human progress keeps
 * going to stderr exactly as `--json` sends it. Committed updates go through the same authenticated projection ACP
 * uses (src/acp/acpCommittedStream.ts), so what a script reads here is what an editor would read over ACP.
 */

export const OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];
export const RUN_EVENT_SCHEMA_VERSION = 1;
/** The same bound Claude Code applies to a piped prompt; refused, never truncated. */
export const MAX_STDIN_PROMPT_BYTES = 10 * 1024 * 1024;
const FLUSH_INTERVAL_MS = 100;
/** How long a typed question waits for the first byte beside it. Many programs start AMC with an input that never ends. */
const FIRST_BYTE_MS = 3000;
const NOTHING_CAME = "Nothing came through the pipe in three seconds, so AMC asks only your question. For a slow program, write its words into a file and use amc ask --file.";
const PARTLY_READ = "Another command has read the beginning of this input already, so AMC sends nothing of the rest and asks only your question. In a loop, end the command with < /dev/null.";

/**
 * Derived from the execution contract's phases (docs/sdk/EXECUTION_API.md), not restated beside it:
 * 0 admission, model completion and side effects all succeeded; 1 the run failed (driver, `error` ending, requested
 * validation not passed, goal rounds failed, or a refusal before dispatch); 3 cancelled or interrupted; 4 a bounded
 * ending (`max_steps`, `max_tokens`); 5 `blocked` (a guard refused the turn); 6 the turn completed but the session's
 * side effects did not all settle as completed (a refused, unknown, pending or integrity-failed receipt chain; the
 * receipts are the whole session's, so a `--session` turn after a refused one still exits 6). 2 is `agent-loop
 * verify`'s integrity-only exit and is never produced by `run`.
 */
export const RUN_EXIT_CODES = Object.freeze({ ok: 0, failed: 1, cancelled: 3, bounded: 4, blocked: 5, sideEffectsUnsettled: 6 });

/**
 * How each goal-rounds stop (src/autonomy/goalRounds.ts) exits; a stop this table does not know is not success. `done`
 * is 0 only when every receipt of the goal run settled `completed` (goalRunReceiptStates).
 */
export const GOAL_STOP_EXIT_CODES: Readonly<Record<RoundStop, number>> = Object.freeze({
  done: RUN_EXIT_CODES.ok,
  failed: RUN_EXIT_CODES.failed, refused: RUN_EXIT_CODES.failed, "check-failed": RUN_EXIT_CODES.failed, "check-unavailable": RUN_EXIT_CODES.failed,
  cancelled: RUN_EXIT_CODES.cancelled, human: RUN_EXIT_CODES.cancelled,
  "max-rounds": RUN_EXIT_CODES.bounded,
  blocked: RUN_EXIT_CODES.blocked
});

export function withOutputFormatOption(command: Command): Command {
  return command.option("--output-format <format>", `${OUTPUT_FORMATS.join("|")}: the final summary as text (default) or one JSON object, or one JSON event per line on stdout (exit codes 0/1/3/4/5/6; see docs/NATIVE_HEADLESS.md)`);
}

interface OutputFormatOptions { readonly json?: boolean; readonly outputFormat?: string; readonly goalRounds?: string; readonly workflowPlan?: string; readonly interactiveSteer?: boolean; readonly listSkills?: string | boolean; readonly listAgents?: string | boolean }

/** `--json` stays the alias of `--output-format json`; a format and a conflicting `--json` is refused. Null after a reported refusal. */
export function resolveOutputFormat(io: AgentLoopCliIo, opts: OutputFormatOptions): OutputFormat | null {
  const refuse = (message: string): null => { io.error(chalk.red(message)); io.fail(); return null; };
  if (opts.outputFormat === undefined) return opts.json ? "json" : "text";
  if (!(OUTPUT_FORMATS as readonly string[]).includes(opts.outputFormat)) return refuse(`--output-format must be one of ${OUTPUT_FORMATS.join(", ")}`);
  if (opts.json && opts.outputFormat !== "json") return refuse("--json means --output-format json; drop one of them.");
  if (opts.outputFormat === "stream-json" && opts.goalRounds !== undefined) return refuse("--output-format stream-json follows one root turn; goal rounds run child sessions with no root turn to stream. Use --output-format json.");
  if (opts.outputFormat === "stream-json" && opts.workflowPlan !== undefined) return refuse("--output-format stream-json follows one root turn; workflow passes run child sessions with no root turn to stream. Use --output-format json.");
  if (opts.outputFormat === "stream-json" && opts.interactiveSteer) return refuse("--output-format stream-json follows one root turn; --interactive-steer can queue more turns. Use --output-format json.");
  if (opts.outputFormat === "stream-json" && opts.listAgents !== undefined) return refuse("--list-agents prints a catalog; use --output-format json with it.");
  if (opts.outputFormat === "stream-json" && opts.listSkills !== undefined) return refuse("--list-skills prints a catalog, not a run; use --output-format json with it.");
  return opts.outputFormat as OutputFormat;
}

/**
 * The prompt a headless run opens with. An explicit `-` reads stdin to EOF; with no positional prompt, no
 * `--audio-input` and a stdin that is not a terminal, stdin is read as well (a never-closed stdin, e.g. `docker run -i`,
 * waits for EOF: pass the prompt positionally there). A typed question takes a pipe or a file on stdin along, below the
 * question. Over MAX_STDIN_PROMPT_BYTES is refused, never cut.
 */
export async function readHeadlessPrompt(io: AgentLoopCliIo, input: { readonly promptParts: readonly string[]; readonly audioInput?: string }): Promise<string | null> {
  const explicit = input.promptParts.length === 1 && input.promptParts[0] === "-";
  const positional = explicit ? "" : input.promptParts.join(" ").trim();
  if (!explicit && input.audioInput !== undefined) return positional;
  if (io.readStdin === undefined) {
    if (!explicit) return positional;
    io.error(chalk.red("a prompt of \"-\" reads stdin, and this invocation has no stdin to read")); io.fail(); return null;
  }
  const beside = positional.length > 0;
  let text: string | null;
  try { text = await io.readStdin({ explicit, ...(beside ? { besideQuestion: true } : {}) }); }
  catch (error) { io.error(chalk.red(error instanceof Error ? error.message : "stdin could not be read")); io.fail(); return null; }
  if (!beside) return text === null ? positional : text.trim();
  if (text === null || text.trim() === "") return positional;
  if (text.includes("\0")) { io.error(chalk.red("What came through the pipe is not text, so nothing was sent.")); io.fail(); return null; }
  const size = Buffer.byteLength(text);
  io.error(chalk.dim(`${size < 1024 ? "Less than 1" : Math.ceil(size / 1024)} KB came through the pipe.`));
  return `${positional}\n\nText from the pipe:\n${fencedText(text)}`;
}

/** The text between two fences that are longer than any run of backticks in it, so its words cannot end the block. */
export function fencedText(text: string): string {
  const fence = "`".repeat([...text.matchAll(/`+/g)].reduce((longest, run) => Math.max(longest, run[0].length + 1), 3));
  return `${fence}\n${text}${text.endsWith("\n") ? "" : "\n"}${fence}`;
}

/** Whether somebody put words behind this input: a pipe, a file or a socket. A terminal, /dev/null and a closed input are not. */
export function inputIsPiped(fd = 0): boolean {
  try { const kind = fstatSync(fd); return kind.isFIFO() || kind.isFile() || kind.isSocket(); } catch { return false; }
}

/** The length of the file behind this input, null for everything else. */
function fileBytes(fd = 0): number | null {
  try { const kind = fstatSync(fd); return kind.isFile() ? kind.size : null; } catch { return null; }
}

/**
 * The real CLI's stdin: null when it is a terminal and no `-` asked for it. Beside a typed question only a pipe, a file or a
 * socket is read, and only when its first byte comes in time; otherwise the input is let go, or the command would never end.
 */
export async function readProcessStdin(options: { readonly explicit: boolean; readonly besideQuestion?: boolean },
  given: { readonly piped?: () => boolean; readonly firstByteMs?: number; readonly note?: (line: string) => void } = {}): Promise<string | null> {
  if (!options.explicit && process.stdin.isTTY) return null;
  if (options.besideQuestion && !(given.piped ?? inputIsPiped)()) return null;
  const whole = options.besideQuestion ? fileBytes() : null;
  const input = process.stdin, words = input[Symbol.asyncIterator](), chunks: Buffer[] = [];
  let next = words.next();
  if (options.besideQuestion && !await inTime(next, given.firstByteMs ?? FIRST_BYTE_MS)) {
    next.catch(() => undefined);
    input.destroy();
    (given.note ?? (line => { console.error(line); }))(NOTHING_CAME);
    return null;
  }
  let bytes = 0;
  for (let one = await next; !one.done; one = await (next = words.next())) {
    const buffer = one.value as Buffer;
    bytes += buffer.byteLength;
    if (bytes > MAX_STDIN_PROMPT_BYTES) {
      input.destroy();
      throw new Error(`the stdin prompt exceeds ${MAX_STDIN_PROMPT_BYTES} bytes; nothing was sent`);
    }
    chunks.push(buffer);
  }
  // `while read name; do amc ask "…"; done < names.txt`: the other names belong to the loop, not to this question.
  if (whole !== null && bytes < whole) {
    (given.note ?? (line => { console.error(line); }))(PARTLY_READ);
    return null;
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function inTime(first: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), ms); });
  try { return await Promise.race([first.then(() => true), late]); } finally { clearTimeout(timer); }
}

export interface RunReport {
  readonly summary: AgentRunSummary;
  readonly execution: ExecutionStatus;
  /** This invocation's newly recorded root turn ending; undefined under goal rounds (no root turn) or when none was recorded. */
  readonly ending: AgentRunSummary["endings"][number] | undefined;
  readonly validationRequested: boolean;
  readonly orphanSessions?: SessionResumeNotice;
  /** How goal rounds stopped; undefined when the run was one root turn. */
  readonly goalStop?: RoundStop;
  /** Under goal rounds: the receipts of the root and every session its rounds ran in (goalRunReceiptStates). Absent is never settled. */
  readonly goalReceiptStates?: readonly string[];
  /** The workflow pass's outcome when the run ran one (SH-ORCH-03); a pass that is not ok fails the run. */
  readonly workflow?: { readonly ok: boolean };
  readonly runLimit?: import("../agent/runLimits.js").RunLimitBreach;
  /** A turn guard ended the turn (src/agent/turnGuards.ts): bounded, like the step cap. */
  readonly guardStop?: import("../agent/runLimits.js").RunLimitBreach;
  /** Something that a step started did not confirm its end (src/agent/cleanupUnconfirmed.ts): never a settled run. */
  readonly cleanupUnconfirmed?: boolean;
}

export function completionForReport(report: RunReport): TaskCompletion {
  const { ending, summary, execution } = report;
  const turn = ending?.turn ?? null;
  return taskCompletion({ turn, execution, requested: report.validationRequested, validation: summary.validation,
    check: finalTurnCheck(summary.turnChecks),
    interrupted: report.cleanupUnconfirmed === true || !!report.guardStop || !!report.runLimit || summary.driverStatus === "failed" || summary.unsignedRows > 0,
    aggregate: report.goalStop !== undefined || report.workflow !== undefined });
}

/**
 * A goal run's receipts, for its exit code. Goal rounds run no root turn, so the root session's own side-effect phase
 * stays pending; each round is a delegated child session named by a signed `agent_delegation_started` row, and a round
 * may delegate further. The receipts of the root and of every session in that tree are read. A delegation row whose
 * child cannot be named reads as an integrity failure, never as nothing.
 */
export function goalRunReceiptStates(workspace: string, rootSessionId: string): string[] {
  const seen = new Set([rootSessionId]), queue = [rootSessionId], states: string[] = [];
  for (let sessionId = queue.shift(); sessionId !== undefined; sessionId = queue.shift()) {
    states.push(...sessionReceipts(workspace, sessionId).states);
    for (const row of readNativeSessionEvents(workspace, sessionId)) {
      if (row.event_type !== "agent_delegation_started") continue;
      let child: unknown;
      try { child = (JSON.parse(row.meta_json) as { childSessionId?: unknown }).childSessionId; } catch { child = undefined; }
      if (typeof child !== "string" || child.length === 0) states.push(INTEGRITY_FAILED);
      else if (!seen.has(child)) { seen.add(child); queue.push(child); }
    }
  }
  return states.sort();
}

/**
 * The exit code of a run that reached a result; see RUN_EXIT_CODES and GOAL_STOP_EXIT_CODES. A root turn with no
 * readable ending exits 1: an outcome that was not established is not success.
 */
export function runExitCode(report: RunReport): number {
  const { summary, execution, ending, goalStop } = report;
  if (summary.driverStatus === "failed" || ending?.reason === "error"
    || (report.validationRequested && summary.validation.status !== "passed") || execution.receiptStates.includes(INTEGRITY_FAILED)
    // HP-04: a failed workspace check (or one that could not run) fails the run exactly as a --validate check does.
    || workspaceCheckFailed(summary.turnChecks?.filter(row => row.turn === ending?.turn).at(-1))
    || (report.workflow !== undefined && !report.workflow.ok)) return RUN_EXIT_CODES.failed;
  if (report.runLimit !== undefined || report.guardStop !== undefined) return RUN_EXIT_CODES.bounded;
  if (report.workflow !== undefined) return RUN_EXIT_CODES.ok;
  const settled = execution.phases["side-effect-completion"] === "succeeded" && report.cleanupUnconfirmed !== true;
  if (goalStop !== undefined) {
    const states = report.goalReceiptStates;
    if (states === undefined || states.includes(INTEGRITY_FAILED)) return RUN_EXIT_CODES.failed;
    const code = GOAL_STOP_EXIT_CODES[goalStop] ?? RUN_EXIT_CODES.failed;
    // The rounds have ended, so an open receipt is as unsettled as a refused one: only all-`completed` settles.
    return code === RUN_EXIT_CODES.ok && !states.every(state => state === "completed") ? RUN_EXIT_CODES.sideEffectsUnsettled : code;
  }
  switch (ending?.reason) {
    case "cancelled": case "interrupted": return RUN_EXIT_CODES.cancelled;
    case "max_steps": case "max_tokens": return RUN_EXIT_CODES.bounded;
    case "blocked": return RUN_EXIT_CODES.blocked;
    case "complete": return settled ? RUN_EXIT_CODES.ok : RUN_EXIT_CODES.sideEffectsUnsettled;
    default: return RUN_EXIT_CODES.failed; // No recorded ending, or one this version does not know: not success.
  }
}

/** Code 1 is `fail()` (every fake IO sees it); the other codes reach an IO that offers `exit`. */
export function reportExitCode(io: AgentLoopCliIo, code: number): void {
  if (code === RUN_EXIT_CODES.failed) io.fail();
  else if (code !== RUN_EXIT_CODES.ok) io.exit?.(code);
}

type RunStreamHandle = Pick<ComposedTurnHandle, "sessionId" | "readEvents" | "cancel">;

export interface RunEventSink {
  /** `system/init` once the session exists (the only point a fork's id is known); starts the committed-row poll. */
  ready(handle: RunStreamHandle, facts: { readonly agentId: string; readonly provider: string; readonly model: string; readonly tools: string; readonly approvals: string | null }): void;
  notification(notification: LoopNotification): void;
  liveText(event: LiveTextPreviewEvent): void;
  /** The terminal line: a final authenticated flush, then `result`. */
  result(report: RunReport & { readonly exitCode: number; readonly goalRounds?: unknown }): void;
  /** A terminal `error` line when no result will follow (refusal before dispatch, projection failure). Idempotent: true when this call wrote it. */
  error(message: string, exitCode: number): boolean;
  /** The last human-facing error line, so a refusal's terminal event can name it. */
  noteError(line: string): void;
  dispose(): void;
}

/** The IO a `stream-json` run sees: `fail()` also ends the stream with a terminal `error` event naming the last error line. */
export function streamJsonIo(io: AgentLoopCliIo, sink: RunEventSink): AgentLoopCliIo {
  return { ...io, error: line => { sink.noteError(line); io.error(line); }, fail: () => { sink.error("", RUN_EXIT_CODES.failed); io.fail(); } };
}

export interface RunOutput { readonly format: OutputFormat; readonly sink: RunEventSink | null }

/** Resolve the format, build the sink for `stream-json`, run the command body under the matching IO, and always end the stream. */
export async function runWithOutput(io: AgentLoopCliIo, workspace: string, opts: OutputFormatOptions & { json?: boolean },
  body: (io: AgentLoopCliIo, output: RunOutput) => Promise<void>): Promise<void> {
  const format = resolveOutputFormat(io, opts);
  if (format === null) return;
  opts.json = format !== "text"; // Every `opts.json` site (progress to stderr, JSON summary) follows the format.
  if (format !== "stream-json") { await body(io, { format, sink: null }); return; }
  const sink = createRunEventSink(io, workspace);
  try { await body(streamJsonIo(io, sink), { format, sink }); }
  // The exception's own text stays on the stderr path (the CLI prints it there); stdout gets a fixed line (S9).
  catch (error) { sink.error("the run ended with an unhandled error; see stderr", RUN_EXIT_CODES.failed); throw error; }
  // A body that ended with neither a result nor a failure gets a terminal error that also fails the process: the
  // stream's `exitCode: 1` and the exit status never disagree.
  finally { if (sink.error("the run ended without a result", RUN_EXIT_CODES.failed)) io.fail(); sink.dispose(); }
}

/**
 * A live notification as a stream event, its fields named per kind (S9): nothing a notification carries reaches
 * stdout unnamed, and the `error` kind projects only the fixed public guidance the text path prints
 * (`liveNativeFailureGuidance`), never the provider's or exception's own text, which can hold request details or
 * credentials.
 */
export function notificationEvent(notification: LoopNotification): Record<string, unknown> {
  switch (notification.kind) {
    case "status": return { type: "status", status: notification.status };
    case "turn-start": return { type: "turn_start", turn: notification.turn };
    case "turn-end": {
      // The ending as the recorded summary spells it: `reason` and the cancel cause's kind. An `error` ending's exception
      // (a provider failure with its message) is projected through the `error` event above, never carried here.
      const { ending } = notification;
      return { type: "turn_end", turn: notification.turn, ending: { reason: ending.reason, cancelCause: ending.reason === "cancelled" ? ending.cause.kind : null } };
    }
    case "step-start": return { type: "step_start", turn: notification.turn, step: notification.step };
    case "step-end": return { type: "step_end", turn: notification.turn, step: notification.step };
    case "inbox": return { type: "inbox", op: notification.op, target: notification.target, messageIds: notification.messageIds };
    case "retry": return { type: "retry", turn: notification.turn, step: notification.step, attempt: notification.attempt, decision: notification.decision, delayMs: notification.delayMs };
    case "compaction": return { type: "compaction", turn: notification.turn, step: notification.step, message: notification.message, eventIds: notification.eventIds };
    case "context": return { type: "context", turn: notification.turn, step: notification.step,
      promptTokens: notification.promptTokens, contextWindowTokens: notification.contextWindowTokens, ratio: notification.ratio };
    case "route-failover": return { type: "route_failover", turn: notification.turn, step: notification.step, words: notification.words };
    case "error": {
      const { code, httpStatus, summary, nextAction } = liveNativeFailureGuidance(notification.error);
      return { type: "error", turn: notification.turn, step: notification.step, code, httpStatus, summary, nextAction };
    }
  }
}

/**
 * One event per line on `io.log`. Every event carries `type` and `sessionId` (null before admission). Committed
 * updates are `{"type":"update",seq,eventId,eventHash,update}` in ACP's `session/update` shape; `text_delta` is the
 * provisional live preview and says so. A projection failure (tamper, unsigned row, frame or turn bound) ends the
 * stream with `error`, cancels the turn and exits 1: a quietly shorter stream would read as a faithful one.
 */
export function createRunEventSink(io: AgentLoopCliIo, workspace: string): RunEventSink {
  let handle: RunStreamHandle | null = null;
  let sessionId: string | null = null;
  let cursor: CommittedCursor = COMMITTED_CURSOR_START;
  const budget = { bytes: 0 };
  let timer: ReturnType<typeof setInterval> | null = null;
  let terminal = false, failed = false, settled = false, lastError: string | null = null;
  const emit = (event: Record<string, unknown>): void => { if (!terminal) io.log(escapeTerminalControls(JSON.stringify({ ...event, sessionId }))); };
  const onStdoutError = (): void => { fail("stdout closed while streaming; the turn was cancelled", "stdout"); };
  const fail = (message: string, by: string): void => {
    if (failed) return;
    failed = true;
    emit({ type: "error", message, exitCode: RUN_EXIT_CODES.failed });
    terminal = true;
    try { handle?.cancel({ kind: "disposed" }, { by: `stream-json:${by}` }); } catch { /* the recorded outcome is authoritative */ }
    io.fail();
  };
  const stopPolling = (): void => { if (timer !== null) clearInterval(timer); timer = null; };
  // Live reads go through the open session; after `turn-end` the runner closes it, so the rows it wrote while settling
  // (validation, the seal) are read cold from the store under the same prefix-hash continuity check.
  const flush = (read: () => readonly EvidenceEvent[] = () => handle!.readEvents()): void => {
    if (handle === null || failed) return;
    try {
      const tail = projectCommittedTail({ workspace, sessionId: handle.sessionId, events: read(), cursor, emit: true, includeCurrentPlans: true });
      cursor = tail.cursor;
      for (const entry of tail.updates) {
        const event = { type: "update", seq: entry.seq, eventId: entry.eventId, eventHash: entry.eventHash, update: entry.update };
        chargeUpdateBudget(budget, event);
        emit(event);
      }
    } catch (error) { fail(error instanceof Error ? error.message : "committed update projection failed", "projection"); }
  };
  return {
    ready(turn, facts) {
      handle = turn; sessionId = turn.sessionId;
      emit({ type: "system", subtype: "init", schemaVersion: RUN_EVENT_SCHEMA_VERSION, ...facts });
      // The rows a resumed (`--session`) or forked (`--fork-from`) session already holds are earlier turns' output, not
      // this run's: authenticate them under the same checks, emit none, charge none, and start after them (ACP does the
      // same after session/load and fork). `ready` runs before this run's prompt is enqueued, so nothing of this turn is skipped.
      try { cursor = projectCommittedTail({ workspace, sessionId: turn.sessionId, events: turn.readEvents(), cursor, emit: false }).cursor; }
      catch (error) { fail(error instanceof Error ? error.message : "the session's existing rows did not authenticate", "projection"); return; }
      timer = setInterval(() => flush(), FLUSH_INTERVAL_MS); timer.unref();
      process.stdout.on("error", onStdoutError);
    },
    notification(notification) {
      const { kind } = notification;
      emit(notificationEvent(notification));
      if (settled) return;
      if (kind === "step-end" || kind === "turn-end") flush();
      if (kind === "turn-end") { settled = true; stopPolling(); }
    },
    liveText(event) {
      if (event.kind === "thinking") return;
      emit(event.kind === "text" ? { type: "text_delta", trust: event.trust, headerEventId: event.headerEventId, text: event.text }
        : { type: "text_end", trust: event.trust, headerEventId: event.headerEventId, truncated: event.truncated,
          ...(event.mismatch ? { mismatch: true, notice: LIVE_TEXT_MISMATCH_WORDS } : {}) });
    },
    result(report) {
      stopPolling(); settled = true;
      if (handle !== null) flush(() => readNativeSessionEvents(workspace, handle!.sessionId));
      if (failed) return;
      const { summary, execution, exitCode, goalRounds, runLimit, guardStop, orphanSessions } = report;
      emit({ type: "result", ...summary, completion: completionForReport(report), ...(orphanSessions === undefined ? {} : { orphanSessions }), ...(goalRounds === undefined ? {} : { goalRounds }), ...(runLimit === undefined ? {} : { runLimit }), ...(guardStop === undefined ? {} : { guardStop }), execution, exitCode });
      terminal = true;
    },
    error(message, exitCode) {
      if (terminal) return false;
      emit({ type: "error", message: message || lastError || "the run was refused", exitCode });
      terminal = true;
      return true;
    },
    noteError(line) { lastError = line.replace(/\x1b\[[0-9;]*m/g, ""); },
    dispose() {
      stopPolling();
      process.stdout.removeListener("error", onStdoutError);
    }
  };
}
