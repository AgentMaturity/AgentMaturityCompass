import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { FOLDER_TOOL } from "../toolhub/folderFields.js";
import type { ToolExecution } from "../tools/toolTypes.js";
import { runProcess } from "../exec/runProcess.js";
import type { ProcessOutcome } from "../exec/processTypes.js";
import { readContainedOrNull } from "../utils/containedFs.js";
import { sha256Hex } from "../utils/hash.js";
import { STARTED_BY_AI } from "../utils/providerKeys.js";
import type { NativeExtensionHookFailure } from "./nativeExtensionHooks.js";
import type { NativeExtensionHookEvent } from "./nativeExtensionHookSchema.js";
import type { NativeHookRuntime, PermissionHookAnswer } from "./nativeHookRuntime.js";
import { hookChildPath, outsideHookWorkspace, resolveHookProgram } from "./nativeCommandHookArgv.js";
import { inputsFor } from "./claudeHookInput.js";
import { hookAnswerOf, safeHookText } from "./nativeCommandHookAnswer.js";
import { filesAfter, filesBefore, StartedCalls, watchFiles, type ClosedRow } from "./hookFiles.js";
import { hookRunRow, type HookRunRecorder } from "./nativeCommandHookEvidence.js";
import { loadRunnableCommandHooks } from "./nativeCommandHookGate.js";
import { organisationHookSetup, type OrganisationHooks } from "./managedRequiredHooks.js";
import { isPersonHooks, loadPersonHooks, personHooksLeftOut, personHooksRoot, startForAllFolders } from "./personHooks.js";
import {
  commandHookMatches, FIRST_KEEP_AWAY, NATIVE_COMMAND_HOOK_LIMITS, staleCommandHookReferences,
  type NativeCommandHookEvent, type NativeCommandHookHandler, type NativeCommandHookLoad, type NativeCommandHookReference
} from "./nativeCommandHookConfig.js";

const MCP_OPENING_HOOK_BYTES = 128 * 1024;

/**
 * Runs the operator's `hooks.json` commands (SH-EXT-01, HP-28).
 *
 * WHAT A HOOK SEES. JSON on stdin with Claude Code's field names, and only what its event needs. PreToolUse and
 * PermissionRequest carry the exact frozen arguments that will run (`tool_input`, after HP-14 coercion) up to 32 KiB: a
 * guard that decides on bytes other than the ones that run is no guard, so the arguments are neither redacted nor
 * summarised; an input over the cap is DENIED unless the handler declared `acceptTruncatedInput`, in which case it sees
 * `tool_input: null` and the digest. PostToolUse carries the same input and the result's digest and size, never its text. UserPromptSubmit
 * carries the operator's prompt or the assembled opening message for MCP prompts. Session, compaction, sub-agent and
 * notification events carry names, counts and digests only. The process gets PATH and HOME only: no provider keys, no lease, no credentials.
 * AMC_HOOK_FILES names the files of a call (hookFiles.ts).
 *
 * WHAT A HOOK MAY SAY: see nativeCommandHookAnswer.ts. On a deciding event (PreToolUse, UserPromptSubmit,
 * PermissionRequest) every failure denies (fail closed). On the observe-only events a failure is reported and recorded,
 * and nothing is stopped (fail open, with a record): those events report what happened and cannot change it.
 *
 * EVIDENCE (HP-28). Every run leaves one row through `record` (event, handler, digest of its command, decision,
 * ignored answers, exit, duration), never argument values or the hook's own text. A row that cannot be written denies
 * a deciding event.
 *
 * THE BOUND FILES ARE RECHECKED BEFORE EVERY SPAWN, then the interpreter opens a private copy of the approved
 * bytes. The hook's current directory is private, while the input's cwd and AMC_WORKSPACE name the actual workspace.
 */

export interface NativeCommandHookRun {
  readonly handler: NativeCommandHookHandler;
  readonly decision: "deny" | "abstain" | "ask";
  readonly reason?: string;
  /** `allow` / `approve` answers that were not honoured (a hook grants nothing). */
  readonly ignored: readonly string[];
  readonly exitCode: number | null;
  readonly terminatedBy: string | null;
  readonly durationMs: number;
  readonly stderr: string;
}

/** Copy only the bytes that match the trusted tree, preserving relative paths for local imports. */
function stageHookFiles(root: string, directory: string, references: readonly NativeCommandHookReference[]): void {
  for (const { rel, sha256 } of references) {
    const bytes = readContainedOrNull(root, rel, NATIVE_COMMAND_HOOK_LIMITS.referenceBytes);
    if (bytes === null || sha256Hex(bytes) !== sha256) throw new Error(`${rel} changed since this machine trusted it`);
    const path = join(directory, ...rel.split("/"));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, bytes, { mode: 0o600, flag: "wx" });
  }
}

/** What a person can do about a hook for all folders that AMC does not start in a folder. The page Hooks has both switches. */
const PERSON_CAN = "On the page Hooks a person can switch this hook off, or all of these hooks in this folder.";
/** For a hook for all folders that ends with code 127, with which a shell says that a command is not there. */
const NO_COMMAND = "The script did not find a command. A hook for all folders gets only the folders of PATH where no AI works.";

async function spawnHook(handler: NativeCommandHookHandler, input: Record<string, unknown>, workspace: string,
  references: readonly NativeCommandHookReference[], root: string, signal?: AbortSignal, files?: readonly string[]): Promise<ProcessOutcome | string> {
  let outcome: ProcessOutcome | string;
  let directory: string | undefined;
  try {
    const parent = outsideHookWorkspace(workspace, tmpdir());
    if (parent === null) return "hook temporary directory must be outside the workspace";
    directory = mkdtempSync(join(parent, "amc-command-hook-"));
    const script = handler.argv[1];
    if (script !== undefined) {
      if (!references.some(reference => reference.rel === script)) return "hook script is not bound to the accepted trust value";
      stageHookFiles(root, directory, references);
    }
    // A hook for all folders starts only a program that stands where no AI works, and gets only such folders as its PATH. The sentence is the reason of the refusal.
    const personal = isPersonHooks(root);
    const leftOut = personal ? personHooksLeftOut(workspace) : null;
    if (leftOut !== null) return leftOut;
    const everywhere = personal ? startForAllFolders(workspace, handler.argv[0]!) : undefined;
    if (typeof everywhere === "string") return `${everywhere} ${PERSON_CAN}`;
    const program = everywhere?.program ?? resolveHookProgram(handler.argv[0]!, workspace);
    const argv = script === undefined ? [program] : [program, join(directory, ...script.split("/")), ...handler.argv.slice(2)];
    const running = runProcess({ argv, cwd: directory,
      env: { PATH: everywhere?.path ?? hookChildPath(workspace, process.env.PATH), HOME: process.env.HOME ?? "", AMC_HOOK_EVENT: handler.event, AMC_WORKSPACE: workspace, [STARTED_BY_AI]: "1",
        ...(files === undefined ? {} : { AMC_HOOK_FILES: files.join("\n") }) },
      stdin: "pipe", stdout: "capture", stderr: "capture", maxCaptureBytes: NATIVE_COMMAND_HOOK_LIMITS.outputBytes, scrubValues: [],
      graceMs: 500, timeoutMs: handler.timeoutMs, ...(signal === undefined ? {} : { signal }) });
    try { await running.write(Buffer.from(JSON.stringify(input), "utf8")); } catch { /* a child that exited first still answers through its exit code */ }
    running.endStdin();
    outcome = await running.done;
  } catch (error) {
    outcome = `hook could not be started: ${safeHookText(error instanceof Error ? error.message : "spawn failed")}`;
  } finally {
    if (directory !== undefined) {
      try { rmSync(directory, { recursive: true, force: true, maxRetries: 2 }); }
      catch { outcome = "hook temporary files could not be removed"; }
    }
  }
  return outcome;
}

/** Run one trusted handler with one input, and the files of the call when there are any. `root`: where its scripts stand, when that is not the folder. The CLI test command uses the same execution path. */
export async function runNativeCommandHook(handler: NativeCommandHookHandler, input: Record<string, unknown>, workspace: string,
  references: readonly NativeCommandHookReference[], signal?: AbortSignal, files?: readonly string[], root = workspace): Promise<NativeCommandHookRun> {
  const started = performance.now();
  let inputs: readonly Record<string, unknown>[];
  try { inputs = inputsFor(handler, input, workspace, files); } catch { return { ...NO_RUN, handler, reason: "AMC could not read this patch for the hook" }; }
  // A program that knows no patch runs once for each file of it. The first no counts, and a question counts more than nothing.
  let answer: NativeCommandHookRun | undefined;
  for (const one of inputs) {
    const run = await runOnce(handler, one, workspace, references, root, signal, files);
    if (answer === undefined || run.decision !== "abstain") answer = run;
    if (run.decision === "deny") break;
  }
  return { ...answer ?? { ...NO_RUN, handler, decision: "abstain" }, durationMs: Math.round(performance.now() - started) };
}
const NO_RUN = { decision: "deny" as const, ignored: [], exitCode: null, terminatedBy: null, durationMs: 0, stderr: "" };

async function runOnce(handler: NativeCommandHookHandler, input: Record<string, unknown>, workspace: string, references: readonly NativeCommandHookReference[], root: string, signal: AbortSignal | undefined, files: readonly string[] | undefined): Promise<NativeCommandHookRun> {
  const outcome = await spawnHook(handler, input, workspace, references, root, signal, files);
  if (typeof outcome === "string") return { ...NO_RUN, handler, reason: outcome };
  const answer = hookAnswerOf(outcome, handler.event);
  const common = { handler, exitCode: outcome.exitCode, terminatedBy: outcome.terminatedBy, durationMs: 0, stderr: safeHookText(outcome.stderr.text) };
  if (answer.kind === "deny") return { ...common, decision: "deny", reason: outcome.exitCode === 127 && isPersonHooks(root) ? `${answer.reason}. ${NO_COMMAND}` : answer.reason, ignored: [] };
  return { ...common, decision: answer.kind, ignored: answer.kind === "abstain" ? answer.ignored : [] };
}

/** The stdin JSON for one event. `tool_input` is the frozen arguments or null when they exceed the cap. */
export function nativeCommandHookInput(event: NativeCommandHookEvent, base: { readonly sessionId: string | null; readonly cwd: string }, detail: Record<string, unknown>): Record<string, unknown> {
  return { hook_event_name: event, session_id: base.sessionId, cwd: base.cwd, ...detail };
}

const EVENT_OF: Partial<Record<NativeExtensionHookEvent["kind"], NativeCommandHookEvent>> = { "tool-end": "PostToolUse", "turn-end": "Stop" };
/** The fields of a tool call a deciding hook sees; the arguments are the frozen ones that will run. */
function callDetail(execution: ToolExecution): { readonly detail: Record<string, unknown>; readonly truncated: boolean } {
  const serialized = JSON.stringify(execution.arguments);
  const truncated = Buffer.byteLength(serialized) > NATIVE_COMMAND_HOOK_LIMITS.inputBytes;
  return { truncated, detail: { tool_name: execution.name, tool_use_id: execution.callId, action_class: execution.actionClass, requested_mode: execution.requestedMode,
    tool_input: truncated ? null : execution.arguments, tool_input_truncated: truncated, tool_input_sha256: sha256Hex(serialized), tool_input_bytes: Buffer.byteLength(serialized) } };
}
type Decided = { readonly deny: string } | { readonly ask: true } | undefined;
export interface NativeCommandHooksContext {
  readonly workspace: string;
  readonly sessionId: () => string | null;
  /** Where each run's evidence row goes (the session writer). Absent: no row (a caller with no session yet). */
  readonly record?: HookRunRecorder;
  /** Where the row goes that names the files a hook changed, in its closed part only. Absent: going back then takes them for somebody else's change. */
  readonly recordClosed?: (row: ClosedRow) => unknown;
  /** A delegated child's toolset: its session is covered by SubagentStart/SubagentStop in the parent, not SessionStart/End. */
  readonly delegated?: boolean;
  /** HP-22 phase 2: these are the organisation floor's required hooks; their programs are rechecked instead of a folder tree. */
  readonly organisation?: OrganisationHooks;
  /** These are the person's own hooks for all folders: their files stand in AMC's own folder (personHooks.ts). */
  readonly person?: true;
}

export class NativeCommandHooks implements NativeHookRuntime {
  private readonly failures: NativeExtensionHookFailure[] = [];
  private readonly prepared = new WeakMap<ToolExecution, string | undefined>();
  private readonly started: StartedCalls;
  private readonly said = new Set<string>();
  constructor(private readonly load: Exclude<NativeCommandHookLoad, { status: "absent" }>, private readonly context: NativeCommandHooksContext) {
    this.started = new StartedCalls(context.workspace);
  }
  get active(): boolean { return true; }
  get sha256(): string | null { return this.load.sha256; }
  reports(): readonly NativeExtensionHookFailure[] { return this.failures.map(report => ({ ...report })); }
  handles(event: NativeCommandHookEvent, key?: string): boolean { return this.handlers(event, key).length > 0; }

  /** Every hook of a file begins the same way, because a chat on the page knows the refusal of a hook by these words (console/assets/chat/workFacts.js). */
  private identity(handler?: NativeCommandHookHandler): string {
    const source = this.context.organisation === undefined ? `hooks.json sha256 ${this.sha256 ?? "unreadable"}` : `managed-floor: required hook of the organisation floor ${this.context.organisation.label}`;
    return `${source}${handler === undefined ? "" : ` ${handler.event} #${handler.index}${this.context.person === true ? ": one of your hooks for all folders" : ""}`}`;
  }
  /** `manifestDigest` is null, never a made-up digest, when the file could not be read. */
  private report(kind: NativeExtensionHookEvent["kind"], code: string): NativeExtensionHookFailure {
    const report = Object.freeze({ extensionId: "hooks.json", manifestDigest: this.sha256, kind, code });
    this.failures.push(report);
    if (this.failures.length > 128) this.failures.shift();
    return report;
  }
  /** One evidence row; the reason it could not be written, or undefined. Never thrown: the caller decides what it costs. */
  private write(event: NativeCommandHookEvent, run: NativeCommandHookRun | { readonly code: string; readonly decision: string }, extra: Record<string, unknown> = {}): string | undefined {
    if (this.context.record === undefined) return undefined;
    const floor = this.context.organisation === undefined ? this.context.person === true ? { everywhere: true } : {} : { managedFloor: this.context.organisation.label };
    try { this.context.record(hookRunRow(event, this.sha256, run, { sessionId: this.base().sessionId, ...floor, ...extra })); return undefined; }
    catch (error) { return `the hook's evidence row could not be written (${safeHookText(error instanceof Error ? error.message : String(error))})`; }
  }
  /** Observe-only events: a row that cannot be written is said on stderr, never swallowed, and stops nothing. */
  private writeObserved(event: NativeCommandHookEvent, run: Parameters<NativeCommandHooks["write"]>[1], extra?: Record<string, unknown>): void {
    const failed = this.write(event, run, extra);
    if (failed !== undefined) process.stderr.write(`AMC: ${event} hook ran, but ${failed}.\n`);
  }
  /**
   * At a moment where a hook only watches, nothing is refused that would carry a reason. So AMC writes to stderr why it
   * did not start a hook for all folders, what such a hook said when it ended with code 2, and that a script did not find a
   * command (code 127). Each line once. A terminal shows it (the terminal chat, `amc agent-loop run`), and an editor gets it
   * from `amc acp`. A chat on the page does not show it (sdk/nativeShellWarnings.ts passes other words on). There "Try it"
   * on the page Hooks shows the sentence.
   */
  private sayWhy(run: NativeCommandHookRun): void {
    if (this.context.person !== true || run.decision !== "deny" || run.terminatedBy !== null || ![null, 2, 127].includes(run.exitCode)) return;
    const line = `one of your hooks for all folders (${run.handler.event} #${run.handler.index}) ${run.exitCode === null ? `did not start: ${run.reason ?? "AMC could not start it"}` : `${run.exitCode === 2 ? "ended with code 2" : "failed"}: ${run.reason ?? "it gave no reason"}`}`;
    if (this.said.has(line)) return;
    this.said.add(line);
    process.stderr.write(`AMC: ${line}\n`);
  }
  private handlers(event: NativeCommandHookEvent, key?: string): readonly NativeCommandHookHandler[] {
    if (this.load.status !== "trusted") return [];
    return this.load.handlers.filter(handler => handler.event === event && (key === undefined || commandHookMatches(handler.matcher, key)));
  }
  private base() {
    let sessionId: string | null = null;
    try { sessionId = this.context.sessionId(); } catch { /* a root toolset before its session is bound */ }
    return { sessionId, cwd: this.context.workspace };
  }
  /** Not-trusted and invalid files, and a bound workspace script that changed since trust, fail closed on every deny-capable event. */
  private refusal(): string | undefined {
    if (this.load.status !== "trusted") return `${this.identity()}: ${this.load.reason}`;
    const stale = this.stale();
    return stale === undefined ? undefined : `${this.identity()}: ${stale}`;
  }
  /** A trusted load's per-spawn recheck: the bound folder tree, or for the organisation's hooks their root-owned programs. */
  private stale(): string | undefined {
    if (this.load.status !== "trusted") return undefined;
    return this.context.organisation !== undefined ? this.context.organisation.recheck() : this.staleFiles(this.load);
  }
  private get root(): string { return this.context.person === true ? personHooksRoot() : this.context.workspace; }
  private staleFiles(load: Extract<NativeCommandHookLoad, { status: "trusted" }>): string | undefined {
    if (this.context.person !== true) return staleCommandHookReferences(this.root, load);
    // The mark binds both the personal list of hooks and the files they run to this chat.
    const now = loadPersonHooks(this.context.workspace);
    if (now.status === "trusted" && now.mark === load.mark) return undefined;
    return `${now.status === "invalid" ? now.reason : "a file of your hooks for all folders changed, or AMC cannot start one of their programs any more. A person has to look at them on the page Hooks"}. When they are fine there, start this chat again`;
  }
  private refusalCode(): string { return this.load.status === "invalid" ? "HOOKS_INVALID" : "HOOKS_UNTRUSTED"; }

  /** The observe-only chain shared by PostToolUse/Stop and the HP-28 events: every handler runs; failures are reported. */
  private async runObserved(event: NativeCommandHookEvent, key: string | undefined, detail: Record<string, unknown>, extra: Record<string, unknown>, signal?: AbortSignal, places?: readonly string[]):
    Promise<{ readonly runs: readonly NativeCommandHookRun[]; readonly refused?: string }> {
    const runs: NativeCommandHookRun[] = [];
    const refuse = (code: string) => { this.writeObserved(event, { code, decision: "not-run" }, extra); return { runs, refused: code }; };
    if (this.load.status !== "trusted") return refuse(this.refusalCode());
    for (const handler of this.handlers(event, key)) {
      if (this.stale() !== undefined) return refuse("HOOKS_UNTRUSTED");
      const handed = places === undefined ? undefined : filesAfter(this.context.workspace, places);
      const run = await runNativeCommandHook(handler, nativeCommandHookInput(event, this.base(), detail), this.context.workspace, this.load.references, signal, handed?.files, this.root);
      this.writeObserved(event, run, handed === undefined || handed.leftOut === 0 ? extra : { ...extra, filesLeftOut: handed.leftOut });
      this.sayWhy(run);
      runs.push(run);
    }
    return { runs };
  }

  async observe(event: NativeExtensionHookEvent, signal?: AbortSignal): Promise<readonly NativeExtensionHookFailure[]> {
    const mapped = EVENT_OF[event.kind];
    if (mapped === undefined) return [];
    if (this.stale() !== undefined) return [this.report(event.kind, "HOOKS_UNTRUSTED")];
    // Only the hooks of a call that worked get its files: the others may name one that the call never touched.
    const call = this.started.take(event.callId), places = call === undefined || event.ok !== true ? [] : call.places;
    const detail = mapped === "PostToolUse"
      ? { tool_name: event.toolName ?? null, tool_use_id: event.callId ?? null, turn: event.turn ?? null, step: event.step ?? null, ...call?.input,
        tool_response: { ok: event.ok ?? null, output_sha256: event.outputSha256 ?? null, output_bytes: event.outputBytes ?? null } }
      : { turn: event.turn ?? null };
    const extra = mapped === "PostToolUse" ? { toolName: event.toolName ?? null, callId: event.callId ?? null } : {};
    const writeChanged = watchFiles(this.context.workspace, places, event.callId ?? "", this.context.recordClosed);
    const { runs, refused } = await this.runObserved(mapped, mapped === "PostToolUse" ? event.toolName ?? "" : undefined, detail, extra, signal, mapped === "PostToolUse" ? places : undefined);
    try { writeChanged(); } catch (error) { process.stderr.write(`AMC: a hook changed files, but AMC could not write down which (${safeHookText(error instanceof Error ? error.message : String(error))}).\n`); }
    return [...runs.filter(run => run.decision !== "abstain")
      .map(run => this.report(event.kind, run.terminatedBy === "timeout" ? "HOOK_TIMEOUT" : run.exitCode === null ? "HOOK_SPAWN_FAILED" : "HOOK_FAILED")),
    ...(refused === undefined ? [] : [this.report(event.kind, refused)])];
  }

  /**
   * HP-28 observe-only events (SessionStart, SessionEnd, PreCompact, PostCompact, SubagentStart, SubagentStop,
   * Notification). `key` is what the handler's matcher is compared with (source, trigger, definition name, kind).
   * Never throws and never stops anything: a refusal or failure is a row, not a veto.
   */
  async fire(event: NativeCommandHookEvent, key: string, detail: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    if (this.context.delegated === true && (event === "SessionStart" || event === "SessionEnd")) return;
    // Nothing to run and nothing to say: a trusted file without a matching handler, or an untrusted one that never named the event.
    if (this.load.status === "trusted" ? this.handlers(event, key).length === 0 : this.load.status === "untrusted" && !this.load.handlers.some(handler => handler.event === event)) return;
    await this.runObserved(event, key, detail, {}, signal);
  }

  /** Deny-capable chain: the first denial wins; a handler failure is a denial (fail closed); any `ask` is kept. */
  private async decide(event: NativeCommandHookEvent, key: string | undefined, detail: Record<string, unknown>, truncated: boolean,
    extra: Record<string, unknown>, signal?: AbortSignal, completeMcpPrompt = false, call?: ToolExecution): Promise<Decided> {
    const refused = this.refusal();
    if (refused !== undefined || this.load.status !== "trusted") return { deny: this.write(event, { code: this.refusalCode(), decision: "deny" }, extra) ?? refused ?? this.identity() };
    const handlers = this.handlers(event, key), files = call === undefined || handlers.length === 0 ? undefined : filesBefore(this.context.workspace, call);
    if (files !== undefined && "refused" in files) return { deny: this.write(event, { code: "INPUT_TOO_LARGE", decision: "deny" }, extra) ?? `${this.identity()}: ${files.refused}` };
    let asked = false;
    for (const handler of handlers) {
      if (truncated && (completeMcpPrompt || !handler.acceptTruncatedInput)) {
        const cause = completeMcpPrompt ? `the MCP opening message exceeds ${MCP_OPENING_HOOK_BYTES} bytes and needs a full prompt screen`
          : `the input exceeds ${NATIVE_COMMAND_HOOK_LIMITS.inputBytes} bytes and the hook did not declare acceptTruncatedInput`;
        return { deny: this.write(event, { code: "INPUT_TOO_LARGE", decision: "deny" }, extra) ?? `${this.identity(handler)}: ${cause}` };
      }
      const stale = this.refusal(); // immediately before each spawn, not once per decision
      if (stale !== undefined) return { deny: this.write(event, { code: "HOOKS_UNTRUSTED", decision: "deny" }, extra) ?? stale };
      // The first version of AMC's own hook that keeps files away knows no file outside this folder. It finds the name in the input.
      const first = call?.name === FOLDER_TOOL && handler.matcher === FIRST_KEEP_AWAY;
      const run = await runNativeCommandHook(handler, nativeCommandHookInput(event, this.base(), first ? { ...detail, tool_files: files ?? null } : detail), this.context.workspace, this.load.references, signal, first ? undefined : files, this.root);
      const unwritten = this.write(event, run, extra);
      if (unwritten !== undefined) return { deny: `${this.identity(handler)}: ${unwritten}` };
      if (run.decision === "deny") return { deny: `${this.identity(handler)}: ${run.reason ?? "hook denied"}` };
      asked ||= run.decision === "ask";
    }
    return asked ? { ask: true } : undefined;
  }
  private static denial(decided: Decided): string | undefined { return decided !== undefined && "deny" in decided ? decided.deny : undefined; }

  /**
   * A hook runs before a person is asked and again before the call runs (UX-03), in every pipeline path, journaled and
   * Code Mode sub-calls included. `pre_approval: true` marks the first run: a hook that counts or rate-limits should
   * ignore it. A hook therefore sees the arguments of calls a person may go on to refuse.
   */
  readonly prepare = async (execution: ToolExecution): Promise<void> => {
    if (this.handlers("PostToolUse", execution.name).length > 0) {
      const { tool_input, tool_input_truncated } = callDetail(execution).detail;
      this.started.begin(execution, { tool_input, tool_input_truncated });
    }
    if (this.load.status === "trusted" && this.handlers("PreToolUse", execution.name).length === 0) { this.prepared.set(execution, undefined); return; }
    const { detail, truncated } = callDetail(execution), preApproval = execution.preApproval !== undefined;
    const extra = { toolName: execution.name, callId: execution.callId, preApproval };
    this.prepared.set(execution, NativeCommandHooks.denial(await this.decide("PreToolUse", execution.name, { ...detail, pre_approval: preApproval }, truncated, extra, execution.signal, false, execution)));
  };

  /** Synchronous: nothing separates the prepared decision from the tool effect. An unprepared call is denied. */
  readonly guard = (execution: ToolExecution): string | undefined => {
    if (!this.prepared.has(execution)) return `${this.identity()}: PreToolUse hooks were not evaluated for this call`;
    return this.prepared.get(execution);
  };

  /**
   * HP-28 PermissionRequest, after every guard passed and before a person is asked (`gated`), or for a call no question
   * covers (`gated: false`, run only when such hooks exist). `deny` skips the question and refuses the call; `ask` puts
   * the question to a person; an abstention leaves the call as it was. A Notification follows when a person will be asked.
   */
  async permissionRequest(execution: ToolExecution, gated: boolean): Promise<PermissionHookAnswer> {
    const { detail, truncated } = callDetail(execution);
    const decided = this.load.status === "trusted" && this.handlers("PermissionRequest", execution.name).length === 0 ? undefined
      : await this.decide("PermissionRequest", execution.name, { ...detail, would_ask: gated }, truncated, { toolName: execution.name, callId: execution.callId }, execution.signal, false, execution);
    const denied = NativeCommandHooks.denial(decided);
    if (denied !== undefined) return { deny: denied };
    const asked = decided !== undefined;
    if (gated || asked) await this.fire("Notification", "permission_prompt", { notification_type: "permission_prompt", tool_name: execution.name, tool_use_id: execution.callId,
      message: `AMC is asking a person to approve ${execution.name}` }, execution.signal);
    return asked ? "ask" : null;
  }

  /**
   * UserPromptSubmit stops the turn before model dispatch. The typed line uses the 32 KiB limit; the assembled MCP
   * opening needs a full screen within 128 KiB. `skill` is the resolved skill or command name, or null.
   */
  async promptSubmit(prompt: string, signal?: AbortSignal, skill?: string, completeMcpPrompt = false): Promise<string | undefined> {
    const bytes = Buffer.byteLength(prompt);
    const truncated = bytes > (completeMcpPrompt ? MCP_OPENING_HOOK_BYTES : NATIVE_COMMAND_HOOK_LIMITS.inputBytes);
    const detail = { prompt: truncated ? null : prompt, prompt_truncated: truncated, prompt_sha256: sha256Hex(prompt), prompt_bytes: bytes, skill: skill ?? null };
    return NativeCommandHooks.denial(await this.decide("UserPromptSubmit", undefined, detail, truncated, {}, signal, completeMcpPrompt));
  }
}

type PromptHookInit = { readonly workspace: string; readonly prompt: string; readonly signal?: AbortSignal; readonly skill?: string;
  readonly sessionId?: string; readonly record?: HookRunRecorder; readonly completeMcpPrompt?: boolean };
/**
 * A refused prompt and why: `untrusted` when the workspace's hooks.json is not trusted on this machine (or does not load),
 * so it ran nothing and refused; `denied` when a trusted (or organisation) hook said no. `text` names local paths and is
 * the hook's own words: for this machine's terminal only, never for a remote host.
 */
export interface PromptHookRefusal { readonly kind: "untrusted" | "denied"; readonly text: string }

/** For the run path: the workspace's UserPromptSubmit denial, or undefined when there is no hooks.json or no denial. */
export async function denyPromptByCommandHooks(init: PromptHookInit): Promise<string | undefined> {
  return (await promptHookRefusal(init))?.text;
}

/** denyPromptByCommandHooks with its cause, for hosts that must say why without the local text (ACP, Studio, SDK). */
export async function promptHookRefusal(init: PromptHookInit): Promise<PromptHookRefusal | undefined> {
  // Folder trust and the floor switch, as for every other event (HP-28 review): an untrusted folder or a floor that turns
  // folder hooks off runs no UserPromptSubmit hook.
  const context = { workspace: init.workspace, sessionId: () => init.sessionId ?? null, ...(init.record === undefined ? {} : { record: init.record }) };
  // HP-22 phase 2: the organisation floor's required UserPromptSubmit hooks first, whatever folder trust says.
  const organisation = organisationHookSetup();
  const denied = organisation === null ? undefined : await new NativeCommandHooks(organisation.load, { ...context, organisation: organisation.organisation })
    .promptSubmit(init.prompt, init.signal, init.skill, init.completeMcpPrompt);
  if (denied !== undefined) return { kind: "denied", text: denied };
  for (const [load, more] of [[loadPersonHooks(init.workspace), { person: true as const }], [loadRunnableCommandHooks(init.workspace), {}]] as const) {
    if (load.status === "absent") continue;
    const text = await new NativeCommandHooks(load, { ...context, ...more }).promptSubmit(init.prompt, init.signal, init.skill, init.completeMcpPrompt);
    if (text !== undefined) return { kind: load.status === "trusted" ? "denied" : "untrusted", text };
  }
  return undefined;
}
