/** Owned jobs and terminals shared by the native toolset and kernel facades (WP16). */
import { randomUUID } from "node:crypto";
import { Context } from "../kernel/amcRuntime.js";
import { jobServices } from "../kernel/services/jobServices.js";
import { terminalServices } from "../kernel/services/terminalServices.js";
import { JobRegistry } from "../jobs/jobRegistry.js";
import { jobTools } from "../jobs/jobTools.js";
import { backgroundCall, backgroundCallId } from "../jobs/backgroundCommand.js";
import { NativeTerminalTools } from "../terminal/nativeTerminalTools.js";
import type { NativeTerminalHostOptions } from "../terminal/nativeTerminal.js";
import { redactSecrets } from "../shield/redaction/redactSecrets.js";
import type { SandboxOutcome } from "../sandbox/sandboxTypes.js";
import type { ToolPipeline } from "../tools/toolPipeline.js";
import { DefiniteFailureError, type ToolDefinition, type ToolExecution } from "../tools/toolTypes.js";
import { findToolDefinition, loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";

/** One command that was started to run on in the background, for the person of the chat. */
export interface BackgroundCommand {
  readonly id: string;
  readonly command: string;
  /** asks: it waits for a yes. */
  readonly state: "asks" | "runs" | "ended";
  readonly startedAt: number;
  readonly endedAt: number | null;
  /** How it ended: its own end, or somebody stopped it. */
  readonly ended: "done" | "failed" | "stopped" | null;
  /** The end of what it printed, with keys hidden. */
  readonly output: string;
  /** There was more than this. */
  readonly cut: boolean;
}
/** What the person of a chat sees of its background commands, and the end of one. `first` runs before the stop: when it throws, nothing is stopped. */
export interface PersonBackground { list(): readonly BackgroundCommand[]; stop(id: string, first: () => void): boolean }
/** `BEFORE_BYTES` are read too and not shown, so that a key at the cut is still known as one. */
const SHOWN_COMMANDS = 12, SHOWN_BYTES = 8_000, BEFORE_BYTES = 4_000;

export function composeNativeBackground(options: {
  readonly workspace: string;
  readonly sessionId: () => string;
  readonly pipeline: () => ToolPipeline;
  readonly confinedShell: () => boolean;
  readonly nativeTerminal?: NativeTerminalHostOptions;
}) {
  const registry = new JobRegistry({ cleanupGraceMs: 3_000 });
  const terminals = new NativeTerminalTools({ workspace: options.workspace, sessionId: options.sessionId,
    ...(options.nativeTerminal === undefined ? {} : { native: options.nativeTerminal }) });
  const ctx = new Context();
  const fibers = [ctx.plugin(jobServices, { registry }), ctx.plugin(terminalServices, { runtime: terminals })];
  const ready = Promise.all(fibers.map(fiber => fiber.await()));
  // A caller may close before a model ever asks for tools. Consume failed setup until a body can report it.
  void ready.catch(() => undefined);
  const running = new Map<string, { output: (text: string) => void; began: () => void; facts?: SandboxOutcome }>();
  /** The command behind each start. Some AIs count their calls anew in each answer, so the step belongs to the name. */
  const asked = new Map<string, string>(), startOf = (step: ToolExecution["ownerStep"] | null): string => `${step?.turn} ${step?.step} ${step?.callId}`;
  const hidden = (text: string): string => redactSecrets(text, () => "[hidden key]").redacted;
  let closed = false;
  let shutdown: Promise<boolean> | undefined;
  const jobs = jobTools({ registry, sessionId: options.sessionId,
    ownerStep: (execution: ToolExecution) => execution.ownerStep,
    asksFirst: execution => options.pipeline().asksFirst("bash", execution.agentId),
    run: async (execution: ToolExecution, signal: AbortSignal, output: (text: string) => void, began: () => void) => {
      // The start tool's journal receipt and turn to change files must settle before bash re-enters this pipeline.
      await new Promise<void>(resolve => setImmediate(resolve));
      if (signal.aborted || closed) return { ok: false, summary: "Job cancelled before shell dispatch.", cleanupConfirmed: true, effect: "not_applied" as const };
      // Some AIs count their calls anew in each answer, so the same number may still run.
      const usual = backgroundCallId(execution.callId), callId = running.has(usual) ? backgroundCallId(randomUUID()) : usual;
      const entry: { output: (text: string) => void; began: () => void; facts?: SandboxOutcome } = { output, began };
      running.set(callId, entry);
      try {
        const { arguments: command, timeoutMs } = backgroundCall(execution.arguments);
        asked.set(startOf(execution.ownerStep), hidden(String((command as { command?: unknown }).command ?? "")));
        const outcome = await options.pipeline().execute({ name: "bash", agentId: execution.agentId,
          arguments: command,
          background: { timeoutMs }, requestedMode: execution.requestedMode, callId, rootCallId: execution.rootCallId,
          parentToken: execution.token, signal,
          ...(execution.ownerStep === undefined ? {} : { ownerStep: execution.ownerStep }) });
        // What AMC says about the command comes with its end, after the last words of the command itself.
        const notes = outcome.output.split("\n").filter(line => line.startsWith("amc: "));
        if (notes.length > 0) output(`\n${notes.join("\n")}\n`);
        const facts = entry.facts;
        const neverStarted = outcome.denied !== null || outcome.action?.state === "cancelled";
        const cleanupConfirmed = neverStarted || facts?.treeExitProven === true;
        const known = cleanupConfirmed && outcome.effect !== "unknown" && outcome.action?.evidenceComplete !== false
          && outcome.action?.state !== "outcome_unknown" && outcome.action?.state !== "started";
        return { ok: outcome.ok && known, summary: outcome.output, cleanupConfirmed,
          exitCode: outcome.exitCode, timedOut: outcome.timedOut,
          effect: !known ? "unknown" as const : neverStarted ? "not_applied" as const : "applied" as const };
      } finally { running.delete(callId); }
    }
  });
  const tools: readonly ToolDefinition[] = [...jobs, ...terminals.tools()].map(tool => ({ ...tool,
    body: async execution => {
      await ready;
      if (closed) throw new DefiniteFailureError("The native background owner is closed.");
      if (tool.name === "job_start" && !options.confinedShell()) {
        return { ok: false, effect: "not_applied", output: "Background jobs require the admitted confined bash binding; no unconfined fallback is available." };
      }
      // HP-17: a terminal runs on this machine, so while the signed policy sends the shell to a remote backend it is refused.
      if (tool.name === "terminal_open" && remoteShellSelected(options.workspace)) {
        return { ok: false, effect: "not_applied", output: "Terminals are refused while the signed tools policy sends the shell to a remote execution backend: a terminal would run on this machine instead." };
      }
      return tool.body(execution);
    }
  }));
  const person: PersonBackground = {
    list: () => registry.list(options.sessionId()).slice(-SHOWN_COMMANDS).map(job => {
      const { totalBytes } = registry.readOutput(job.id, job.ownerSession, { maxBytes: 4 }), from = Math.max(0, totalBytes - SHOWN_BYTES - BEFORE_BYTES);
      const { segments } = registry.readOutput(job.id, job.ownerSession, { cursor: from, maxBytes: SHOWN_BYTES + BEFORE_BYTES + 4 }), text = hidden(segments.map(one => one.text).join(""));
      return { id: job.id, command: asked.get(startOf(job.ownerStep)) ?? hidden(job.label),
        state: job.outcome !== null ? "ended" as const : job.status === "waiting for a yes" ? "asks" as const : "runs" as const, startedAt: job.startedAt, endedAt: job.settledAt,
        ended: job.outcome === null ? null : job.stopRequested ? "stopped" as const : job.outcome.ok ? "done" as const : "failed" as const, output: text.slice(-SHOWN_BYTES), cut: from > 0 || text.length > SHOWN_BYTES };
    }),
    stop: (id, first) => {
      const owner = options.sessionId();
      if (registry.list(owner).find(job => job.id === id && job.outcome === null) === undefined) return false;
      first();
      registry.kill(id, owner, "stopped by the person of this chat");
      return true;
    }
  };
  return {
    tools, person,
    /** Whether the signed list lets the AI start a background command. */
    offered: (): boolean => signedTool(options.workspace, "job_start") !== null,
    captureShell(execution: ToolExecution, facts: SandboxOutcome): void { const entry = running.get(execution.callId); if (entry) entry.facts = facts; },
    outputShell(execution: ToolExecution, text: string): void { running.get(execution.callId)?.output(text); },
    ownsShell(execution: ToolExecution): boolean { return running.has(execution.callId); },
    /** The command starts now. Says whether it is one of these. */
    beganShell(execution: ToolExecution): boolean { const entry = running.get(execution.callId); entry?.began(); return entry !== undefined; },
    /** The AI gets the answer to its start when a person has answered the question about the command, as with every other command. */
    async answered(startCallId: string, signal: AbortSignal): Promise<void> {
      const owner = options.sessionId();
      let job = registry.list(owner).find(({ ownerStep }) => ownerStep?.callId === startCallId);
      while (job?.status === "waiting for a yes" && !signal.aborted) job = await registry.waitFor(job.id, owner, 30_000, signal);
    },
    hasOwnedWork(): boolean { return running.size > 0 || terminals.hasOwnedWork() || registry.hasOwnedWork(); },
    shutdown(): Promise<boolean> {
      if (shutdown) return shutdown;
      closed = true;
      // Closing admission is synchronous; all owners (including forks) are stopped before any await.
      const stops = registry.disposeAll();
      shutdown = (async () => {
        const [jobs, terminal] = await Promise.all([stops, terminals.dispose()]);
        const disposed = await Promise.allSettled(fibers.map(fiber => fiber.dispose()));
        return terminal && jobs.every(job => job.cleanup === "confirmed") && disposed.every(result => result.status === "fulfilled");
      })();
      return shutdown;
    }
  };
}

/** Whether the signed policy's bash entry names a remote execution backend (HP-17). An unreadable policy refuses elsewhere. */
const remoteShellSelected = (workspace: string): boolean => signedTool(workspace, "bash")?.nativeSandbox?.remote !== undefined;

function signedTool(workspace: string, name: string): ReturnType<typeof findToolDefinition> {
  const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
  return snapshot.signatureValid && snapshot.config !== null ? findToolDefinition(snapshot.config, name) : null;
}
