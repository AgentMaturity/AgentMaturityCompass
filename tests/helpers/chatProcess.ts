/** Scripted terminal and child process for the connected chat tests. */
import type { SpawnOptions } from "node:child_process";
import type { EventEmitter } from "node:events";
import { vi } from "vitest";

const seam = vi.hoisted(() => ({
  answers: [] as string[], commands: [] as string[][], results: [] as { body: unknown; code: number }[], stdins: [] as string[],
  signals: [] as unknown[], cancelWhileApproving: false, abortedAtKill: false,
  questionSignal: undefined as AbortSignal | undefined,
  cancelApproval: vi.fn(), closeApproval: vi.fn(), preview: "", selectionChecks: 0, changedSelectionAt: 0,
  withdrawCalls: [] as string[], withdrawStatus: "withdrawn",
  presetOptions: {} as Record<string, unknown>, reviewers: 0,
  terminal: undefined as EventEmitter | undefined, duringTurn: undefined as ((child: EventEmitter) => void) | undefined,
  steerFrames: [] as Record<string, unknown>[], steerResult: undefined as Record<string, unknown> | undefined,
  ipc: [] as boolean[]
}));

vi.mock("node:readline", async importOriginal => {
  const actual = await importOriginal<typeof import("node:readline")>();
  const { EventEmitter } = await import("node:events");
  return { ...actual, createInterface: () => {
    const terminal = new EventEmitter();
    seam.terminal = terminal;
    let closed = false;
    return Object.assign(terminal, {
      question: (prompt: string, options: { signal: AbortSignal }, answer: (line: string) => void) => {
        if (prompt.startsWith("Approval:")) {
          seam.questionSignal = options.signal;
          queueMicrotask(() => { terminal.emit("SIGINT"); terminal.emit("SIGINT"); answer("approve"); });
        } else queueMicrotask(() => answer(seam.answers.shift() ?? "/exit"));
      },
      close: () => { if (!closed) { closed = true; terminal.emit("close"); } }
    });
  } };
});
vi.mock("node:child_process", async importOriginal => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  const { EventEmitter } = await import("node:events");
  const { PassThrough } = await import("node:stream");
  return { ...actual, spawn: (_executable: string, argv: string[], options: SpawnOptions) => {
    if (options.env?.AMC_CHAT_NEXT_RUN === "1") throw new Error("This chat starts no program before its question.");
    seam.commands.push([...argv]);
    const connected = Array.isArray(options.stdio) && options.stdio.includes("ipc");
    seam.ipc.push(connected);
    const result = seam.results.shift() ?? { code: 1, body: {} };
    let closed = false;
    const stdin = new PassThrough();
    const stdins = seam.stdins;
    let written = "";
    stdin.on("data", (chunk: Buffer) => { written += chunk.toString("utf8"); });
    stdin.on("end", () => { stdins.push(written); });
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null, signalCode: null, connected,
      send: (frame: Record<string, unknown>, callback?: (error: Error | null) => void) => {
        seam.steerFrames.push(frame);
        callback?.(null);
        if (seam.steerResult !== undefined) child.emit("message", {
          type: "amc/native-chat-steer-result", v: 1, clientRequestId: frame.clientRequestId, result: seam.steerResult
        });
        return true;
      },
      kill: (signal: unknown) => {
        seam.signals.push(signal); seam.abortedAtKill = seam.questionSignal?.aborted === true;
        queueMicrotask(finish); return true;
      }
    });
    function finish() {
      if (closed) return;
      closed = true;
      child.stdout.end(JSON.stringify(result.body)); child.stderr.end(); child.exitCode = result.code; child.connected = false;
      queueMicrotask(() => child.emit("close", result.code));
    }
    queueMicrotask(() => {
      if (seam.preview) child.stderr.write(seam.preview);
      seam.duringTurn?.(child);
      if (!seam.cancelWhileApproving) finish();
    });
    return child;
  } };
});

export { seam };
