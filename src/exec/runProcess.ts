import { spawn, type ChildProcess } from "node:child_process";
import { OutputCollector } from "./outputCollector.js";
import { forwardSignals, ownProcessGroup, terminateTree, treeAlive, usesProcessGroups, waitForTreeExit } from "./processTree.js";
import type { ProcessOutcome, ProcessSpec, TerminateReason } from "./processTypes.js";

/**
 * One place a process is spawned (P4.2).
 *
 * Everything that used to be per-caller policy is spec'd here: the complete
 * environment, output bounds, scrubbing, the grace window, the timeout, and
 * cancellation. `spawnMonitoredProcess` had none of the last four, and its
 * version probe re-implemented spawning a fifth time with none of the first.
 *
 * How long the tree is given to prove it is gone once the direct child has
 * settled. Short, because this is the tail of a teardown a user is waiting on.
 */
const TREE_EXIT_PROOF_MS = 250;

export interface RunningProcess {
  readonly pid: number | null;
  /** Stop the tree. Idempotent; the first reason recorded is the one kept. */
  terminate(reason: TerminateReason): void;
  /**
   * Write to the child's stdin, resolving once the bytes have been FLUSHED.
   *
   * Asynchronous on purpose. A synchronous "accepted" answer is about the
   * parent's buffer, not the child: writing to a child that has closed its end
   * succeeds locally and fails later with EPIPE. A caller recording what it
   * sent would then produce evidence asserting input the process demonstrably
   * never received. Resolving at the flush callback is the first moment the
   * answer is about delivery.
   */
  write(chunk: Buffer): Promise<boolean>;
  /** Send EOF. A child blocked on stdin never finishes without it. */
  endStdin(): void;
  readonly done: Promise<ProcessOutcome>;
}

export function runProcess(spec: ProcessSpec): RunningProcess {
  const program = spec.argv[0];
  if (program === undefined || program.length === 0) {
    throw new Error("a process spec needs a program at argv[0]");
  }
  if (!Number.isFinite(spec.graceMs) || spec.graceMs <= 0) {
    throw new Error("graceMs must be a positive, finite number of milliseconds");
  }

  const startedAt = Date.now();
  const sink = (stream: "stdout" | "stderr", tee: boolean) => (text: string): void => {
    if (tee) (stream === "stdout" ? process.stdout : process.stderr).write(text);
    spec.onOutput?.(stream, text);
  };
  const stdout = new OutputCollector(spec.maxCaptureBytes, spec.scrubValues, sink("stdout", spec.stdout === "tee"), spec.namedValues);
  const stderr = new OutputCollector(spec.maxCaptureBytes, spec.scrubValues, sink("stderr", spec.stderr === "tee"), spec.namedValues);
  // Validate capture limits before the child can perform any effect.
  const child = spawn(program, [...spec.argv.slice(1)], {
    cwd: spec.cwd,
    env: { ...spec.env },
    // POSIX detachment gives the launcher its own group and session.
    detached: usesProcessGroups,
    stdio: [spec.stdin, spec.stdout === "ignore" ? "ignore" : "pipe", spec.stderr === "ignore" ? "ignore" : "pipe", ...(spec.extraFds ?? [])]
  });
  child.stdout?.on("data", (chunk: Buffer) => stdout.push(chunk));
  child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));

  const teardown = watchTeardown(child, spec);
  const done = new Promise<ProcessOutcome>((resolve, reject) => {
    let failed: Error | null = null;
    child.on("error", (error: Error) => { failed = error; });
    child.on("close", (exitCode, signal) => {
      stdout.end();
      stderr.end();
      void teardown.finish().then(result => {
        if (failed) { reject(failed); return; }
        resolve({ exitCode, signal, ...result, stdout: stdout.snapshot(), stderr: stderr.snapshot(),
          pid: child.pid ?? null, durationMs: Date.now() - startedAt });
      }, reject);
    });
  });

  return { pid: child.pid ?? null, terminate: teardown.terminate, ...childInput(child), done };
}

function childInput(child: ChildProcess): Pick<RunningProcess, "write" | "endStdin"> {
  const write = async (chunk: Buffer): Promise<boolean> => {
    const stdin = child.stdin;
    if (!stdin || stdin.destroyed || stdin.writableEnded || !stdin.writable) return false;
    if (child.exitCode !== null || child.signalCode !== null) return false;
    return new Promise<boolean>((resolve) => {
      try {
        // The callback carries EPIPE for a child that has closed its end. A
        // closed pipe is the child's decision, not an error worth throwing at
        // the operator mid-run.
        stdin.write(chunk, (error) => resolve(!error));
      } catch {
        resolve(false);
      }
    });
  };

  const endStdin = (): void => {
    try {
      child.stdin?.end();
    } catch {
      // Already closed.
    }
  };
  // A pipe nobody will ever write to must still be closed, or a child that
  // reads stdin waits forever for an EOF that is not coming.
  child.stdin?.on("error", () => undefined);

  return { write, endStdin };
}

function watchTeardown(child: ChildProcess, spec: ProcessSpec) {
  const group = usesProcessGroups && spec.reapOnExit === true ? ownProcessGroup(child) : undefined;
  const stopForwarding = forwardSignals(child, group?.signal);
  let terminatedBy: TerminateReason | null = null;
  let cancelEscalation: (() => void) | undefined;
  let escalationAt = 0;
  let exitProof: Promise<boolean> | undefined;
  let leftoversPossible = false;
  let drain: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    if (cancelEscalation) return;
    escalationAt = Date.now() + spec.graceMs;
    cancelEscalation = terminateTree(child, spec.graceMs, group);
  };
  const remaining = (): number => Math.max(0, escalationAt - Date.now()) + TREE_EXIT_PROOF_MS;
  const terminate = (reason: TerminateReason): void => {
    if (terminatedBy !== null) return;
    terminatedBy = reason;
    if ((group ? group.observe() : treeAlive(child)) !== false) stop();
  };
  const timeout = spec.timeoutMs === undefined ? undefined : setTimeout(() => terminate("timeout"), spec.timeoutMs);
  const abort = (): void => terminate("cancel");
  spec.signal?.addEventListener("abort", abort, { once: true });
  if (spec.signal?.aborted) abort();

  if (group) child.once("exit", () => {
    stopForwarding();
    clearTimeout(timeout);
    const present = group.observe();
    leftoversPossible = present !== false;
    if (present === true) stop();
    exitProof = present === false ? Promise.resolve(true) : waitForTreeExit(child, remaining(), group);
    // A process outside the tracked group might retain capture descriptors.
    drain = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); }, remaining());
  });

  return { terminate, async finish() {
    stopForwarding();
    clearTimeout(timeout);
    clearTimeout(drain);
    spec.signal?.removeEventListener("abort", abort);
    const treeExitProven = await (exitProof ?? waitForTreeExit(child, remaining(), group));
    cancelEscalation?.();
    const leftoverCleanup = group && leftoversPossible
      ? { count: null, requested: group.stopRequested, groupGone: () => group.observe() === false }
      : undefined;
    return { terminatedBy, treeExitProven, ...(leftoverCleanup ? { leftoverCleanup } : {}) };
  } };
}
