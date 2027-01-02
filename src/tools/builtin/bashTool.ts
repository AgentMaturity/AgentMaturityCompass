import { statSync } from "node:fs";
import { z } from "zod";
import { LONGEST_COMMAND_MINUTES, type CommandLimits } from "../../agent/commandLimits.js";
import { harnessCheckLabel } from "../../agent/nativeValidation.js";
import { runProcess } from "../../exec/runProcess.js";
import { controlCheckpointRoot } from "../../lifecycle/controlCheckpointStorage.js";
import { NON_INTERACTIVE_ENV, commandEnv } from "../../utils/providerKeys.js";
import { defineTool } from "../toolRegistry.js";
import { DefiniteFailureError, type ToolBodyResult, type ToolDefinition, type ToolExecution } from "../toolTypes.js";
import type { SandboxOutcome } from "../../sandbox/sandboxTypes.js";
import { signedTimes } from "../../sandbox/nativeSandboxPolicy.js";
import type { ShellProcessCleanup } from "../../exec/processTypes.js";
import { insideWorkspace } from "./fsTools.js";
import { droppedNotice, withLocatorEdges, type FullCapture } from "./fullCapture.js";

/**
 * The one-shot shell tool (P4.3).
 *
 * A thin body over `runProcess`, which is the entire point of having built the
 * P4.2 substrate: tree termination, output bounding, credential scrubbing and
 * the timeout all come from there. A bash tool that spawned its own child
 * would be the fourth way this repo starts a process and the first one with
 * none of those.
 *
 * ON ITS ACTION CLASS, HONESTLY. `WRITE_HIGH` is the closest single class, and
 * it understates what a shell can reach: `bash "git push"` is a DEPLOY that
 * `git.push` would have to declare, and `bash "curl …"` is network egress that
 * the NETWORK_EXTERNAL guard cannot see because this tool is not in that
 * class. A shell is not one action class; it is all of them.
 *
 * That is not a hole this tool can close by choosing a different label — no
 * single class is right — so the control is elsewhere and stays elsewhere: the
 * signed `tools.yaml` argv deny-patterns and binary allowlist, applied by
 * `toolhubAllowlistGuard`, and the OS sandbox that P4.4 adds. A deployment
 * that composes this tool without those has given an agent a shell.
 */

const bashArgs = z.object({
  command: z.string().min(1),
  workdir: z.string().min(1).optional(),
  description: z.string().min(1).max(200).optional(),
  // Background execution requires the governed job tools, not an ignored flag.
  run_in_background: z.never().optional(),
  timeoutMs: z.number().int().positive().max(600_000).default(120_000)
});

/** The call's own `description` when it is a valid one: agent-supplied and unverified, for receipts and approval questions. */
export function bashDescription(args: Readonly<Record<string, unknown>>): string | null {
  const parsed = bashArgs.shape.description.safeParse(args.description);
  // Control and format characters (newlines, bidi overrides) could redraw what an approver reads: dropped, not shown.
  return parsed.success && parsed.data !== undefined && !/[\p{Cc}\p{Cf}]/u.test(parsed.data) ? parsed.data : null;
}

/** Per stream. Output past this is counted and reported, never silently lost. */
export const outputBytes = (limits?: CommandLimits): number => (limits?.outputKb ?? 64) * 1_000;

/** Between SIGTERM and SIGKILL when the deadline passes. */
const GRACE_MS = 2_000;

export interface BashToolDeps {
  /** Values removed from output before anyone sees them, e.g. a live lease. */
  readonly scrubValues?: readonly string[];
  /** Native Linux composition supplies a fail-closed, receipt-recording launcher. */
  /** `onOutput`, when given, receives the confined command's already-scrubbed output per stream as it arrives (HL-20). */
  readonly runConfined?: (execution: ToolExecution, command: string, timeoutMs: number, cwd: string,
    onOutput?: (stream: "stdout" | "stderr", text: string) => void) => Promise<SandboxOutcome>;
  /** HL-20: a sink for the whole output of one call, or null to keep none (src/tools/builtin/fullCapture.ts). */
  readonly fullCapture?: (execution: ToolExecution) => FullCapture | null;
  /** Whether the AI may start a background command here (job_start), so a hint may name it. */
  readonly hasJobs?: () => boolean;
  /** The numbers of this chat. They count for the AI, not for the checks of the workspace. */
  readonly limits?: CommandLimits | undefined;
  readonly onRun?: (execution: ToolExecution, result: Promise<ToolBodyResult>) => void;
  readonly recordCleanup?: (execution: ToolExecution, cleanup: ShellProcessCleanup, groupExitProven: boolean) => void;
}

export function bashTool(deps: BashToolDeps = {}): ToolDefinition {
  return defineTool({
    name: "bash",
    argumentDrift: {},
    actionClass: "WRITE_HIGH",
    description: "Run a shell command in the workspace and return its output. Background processes in the shell's process group are stopped when the call ends.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", minLength: 1, description: "the shell command" },
        workdir: { type: "string", minLength: 1, description: "existing directory inside the workspace; defaults to the workspace" },
        description: { type: "string", minLength: 1, maxLength: 200, description: "short human-readable purpose of this command" },
        timeoutMs: { type: "integer", minimum: 1, maximum: 600_000, description: "milliseconds before the process tree is killed" }
      },
      required: ["command"]
    },
    body: async (execution) => {
      // Invalid arguments start no process: a definite failure, never an unknown outcome (P1-03).
      const parsed = bashArgs.safeParse(execution.arguments);
      if (!parsed.success) throw new DefiniteFailureError(parsed.error.message, { cause: parsed.error });
      // The time of a background command comes from job_start, which allows more than the ten minutes of this tool.
      const check = harnessCheckLabel(execution.rootCallId).harnessCheck !== undefined, signed = check || deps.runConfined === undefined ? null : signedTimes(execution.workspace);
      const longest = check ? 600_000 : Math.min((deps.limits?.minutes ?? LONGEST_COMMAND_MINUTES) * 60_000, signed?.longest ?? 600_000);
      const asked = execution.arguments["timeoutMs"] === undefined && signed !== null ? signed.usual : parsed.data.timeoutMs;
      const args = { ...parsed.data, timeoutMs: Math.min(asked, longest), longest: signed?.longest, ...execution.background };
      let cwd: string;
      try {
        cwd = insideWorkspace(execution.workspace, args.workdir ?? ".").full;
        if (!statSync(cwd).isDirectory()) throw new Error(`workdir is not a directory: ${args.workdir}`);
      } catch (error) {
        throw new DefiniteFailureError(error instanceof Error ? error.message : "Invalid shell workdir", { cause: error });
      }
      if (execution.effectiveMode === "SIMULATE") {
        return { ok: true, output: `SIMULATE bash in ${cwd}${args.description ? ` (${args.description})` : ""}: ${args.command}`, exitCode: null };
      }

      const capture = deps.fullCapture?.(execution) ?? null;
      const ran = deps.runConfined ? runConfinedBash(deps, deps.runConfined, execution, args, cwd, capture) : runHostBash(deps, execution, args, cwd, capture);
      // The scratch descriptor closes on every exit path, a thrown body included.
      const result = ran.finally(() => capture?.close());
      deps.onRun?.(execution, result);
      return result;
    }
  });
}

async function runConfinedBash(deps: BashToolDeps, run: NonNullable<BashToolDeps["runConfined"]>, execution: ToolExecution,
  args: z.output<typeof bashArgs> & { readonly longest?: number | undefined }, cwd: string, capture: FullCapture | null): Promise<ToolBodyResult> {
  const outcome = await run(execution, args.command, args.timeoutMs, cwd, capture === null ? undefined : (stream, text) => capture.write(stream, text));
  const sections = [outcome.stdout, outcome.stderr].filter(Boolean);
  // The confined backends cap each stream at the same bytes as the host shell.
  const kept = outcome.droppedBytes && capture !== null ? await capture.keep(sections.join("\n"), execution.signal) : null;
  if (outcome.droppedBytes) sections.push(droppedNotice(outcome.droppedBytes, outputBytes(deps.limits), kept));
  if (outcome.timedOut) sections.push(timeNotice(deps, execution, args.timeoutMs, outcome.treeExitProven === true, args.longest));
  if (outcome.cancelled) sections.push("[amc: shell cancelled]");
  if (outcome.exitCode !== 0) sections.push(`[amc: exit ${outcome.exitCode ?? "unknown"}]`);
  appendCleanupNotice(sections, outcome, deps);
  withLocatorEdges(sections, kept);
  // No trustworthy command exit exists when the fence did not hold, lost its
  // receipt or left a process behind. A command that never started did nothing.
  // Proven exits retain their orthogonal exit/timeout facts; ok:false keeps
  // nonzero, timed-out and stopped commands on the failure path.
  if (!outcome.confined || outcome.failure || outcome.treeExitProven !== true) {
    const words = [outcome.failure?.reason ?? (outcome.confined && !outcome.cancelled ? "AMC did not see every program of this command end, so its result is not known."
      : `Confined shell did not complete successfully (exit ${outcome.exitCode ?? "unknown"}).`), ...sections].join("\n");
    throw outcome.notStarted === true ? new DefiniteFailureError(words) : new Error(words);
  }
  return { ok: outcome.exitCode === 0 && !outcome.timedOut && !outcome.cancelled, output: sections.join("\n"), exitCode: outcome.exitCode, timedOut: outcome.timedOut };
}

async function runHostBash(deps: BashToolDeps, execution: ToolExecution,
  args: z.output<typeof bashArgs>, cwd: string, capture: FullCapture | null): Promise<ToolBodyResult> {
  const running = runProcess({
    argv: ["/bin/sh", "-c", args.command],
    cwd,
    // An allow-list, as the confined shells use: a shell that can echo
    // $ANTHROPIC_API_KEY or $AMC_VAULT_PASSPHRASE into model context is a
    // credential disclosure with extra steps (WP36, DXB-14).
    env: { ...commandEnv(process.env), ...NON_INTERACTIVE_ENV, AMC_CONTROL_CHECKPOINT_DIR: controlCheckpointRoot(process.env, execution.workspace) },
    stdin: "ignore",
    stdout: "capture",
    stderr: "capture",
    maxCaptureBytes: outputBytes(deps.limits),
    scrubValues: deps.scrubValues ?? [],
    graceMs: GRACE_MS,
    reapOnExit: true,
    timeoutMs: args.timeoutMs,
    ...(execution.signal ? { signal: execution.signal } : {}),
    ...(capture === null ? {} : { onOutput: (stream: "stdout" | "stderr", text: string) => capture.write(stream, text) })
  });

  const outcome = await running.done;
  if (outcome.leftoverCleanup) deps.recordCleanup?.(execution, outcome.leftoverCleanup, outcome.treeExitProven);
  const sections: string[] = [];
  if (outcome.stdout.text.length > 0) sections.push(outcome.stdout.text);
  if (outcome.stderr.text.length > 0) sections.push(outcome.stderr.text);
  const dropped = outcome.stdout.droppedBytes + outcome.stderr.droppedBytes;
  const kept = dropped > 0 && capture !== null ? await capture.keep(sections.join("\n"), execution.signal) : null;
  if (dropped > 0) sections.push(droppedNotice(dropped, outputBytes(deps.limits), kept));
  const timedOut = outcome.terminatedBy === "timeout";
  const cancelled = outcome.terminatedBy === "cancel";
  if (timedOut) sections.push(timeNotice(deps, execution, args.timeoutMs, outcome.treeExitProven));
  if (cancelled) sections.push("[amc: shell cancelled]");
  // The status reaches the model in the text too, not only in the error flag.
  if (outcome.exitCode !== 0) sections.push(`[amc: exit ${outcome.exitCode ?? "unknown"}]`);
  appendCleanupNotice(sections, outcome, deps);
  withLocatorEdges(sections, kept);
  if (outcome.leftoverCleanup && !outcome.treeExitProven) {
    throw new Error(["Shell process-group cleanup could not be confirmed.", ...sections].join("\n"));
  }

  return {
    // A nonzero, unknown or timed-out exit is a failed call, as on the confined path (DXC-02, PXA-02).
    ok: outcome.exitCode === 0 && !timedOut && !cancelled,
    output: sections.join("\n"),
    // Orthogonal, as everywhere else: a killed process reports the timeout
    // AND whatever status the kernel gave it.
    exitCode: outcome.exitCode,
    timedOut
  };
}

/** What the AI reads when a command met its limit, and what helps when it needs longer. */
function timeNotice({ hasJobs, limits }: BashToolDeps, execution: ToolExecution, ms: number, stopped: boolean, signed?: number): string {
  const [count, unit] = ms >= 60_000 ? [ms / 60_000, "minute"] : [ms / 1_000, "second"], shown = Math.round(count * 100) / 100;
  return `[amc: ${stopped ? "stopped" : "the time ran out"} after ${shown} ${unit}${shown === 1 ? "" : "s"}${
    execution.background === undefined && limits !== undefined && limits.minutes * 60_000 === ms ? ", the longest time in this chat" : execution.background === undefined && signed === ms ? ", the longest time in this folder" : ""}.${
    execution.background === undefined && hasJobs?.() === true ? " A command that needs longer can be started with job_start." : ""}]`;
}

function appendCleanupNotice(sections: string[], outcome: Pick<SandboxOutcome, "leftoverCleanup" | "treeExitProven">, { hasJobs }: BashToolDeps): void {
  const cleanup = outcome.leftoverCleanup;
  if (!cleanup?.requested || outcome.treeExitProven !== true) return;
  const processes = cleanup.count === null ? "some background processes"
    : cleanup.count === 1 ? "1 background process" : `${cleanup.count} background processes`;
  sections.push(`Stopped ${processes}. Use ${hasJobs?.() === true ? "job_start" : "a terminal session"} for long-running work.`);
}
