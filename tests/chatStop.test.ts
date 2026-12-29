/** After a stop the chat speaks itself. A sentence of the program that works would stand in the middle of the answer. */
import chalk from "chalk";
import { afterEach, expect, test, vi } from "vitest";
import { armTurnSignals } from "../src/cli-agent-options.js";
import { LIVE_FRAME_ENV } from "../src/llm/adapter/liveTextPreview.js";

const level = chalk.level;
afterEach(() => { chalk.level = level; vi.unstubAllEnvs(); });

test.each([["1", 0], [undefined, 1]])("a stop is said by the program only outside the chat (%s)", (live, times) => {
  chalk.level = 1;
  vi.stubEnv(LIVE_FRAME_ENV, live);
  const said: string[] = [], cancel = vi.fn();
  const before = process.listeners("SIGINT");
  const disarm = armTurnSignals({ cancel, shutdown: async () => {} } as never, { log: () => {}, error: line => { said.push(line); }, fail: () => {} });
  try { (process.listeners("SIGINT").find(one => !before.includes(one)) as () => void)(); } finally { disarm(); }
  expect(cancel).toHaveBeenCalledWith({ kind: "user" });
  expect(said).toHaveLength(times);
  expect(said.join("")).toBe(times === 0 ? "" : "\u001b[33m\u001b[39m\n\u001b[33mcancelling the turn (cause: user)…\u001b[39m");
});

test.each([["SIGHUP", "signal:SIGHUP"], ["disconnect", "chat:gone"]] as const)("a lost chat cancels its turn on %s", (event, by) => {
  vi.stubEnv(LIVE_FRAME_ENV, "1");
  const cancel = vi.fn(), shutdown = vi.fn(), error = vi.fn();
  const listeners = new Set(process.listeners(event));
  const streams = [process.stdout, process.stderr].map(stream => ({ stream, before: new Set(stream.listeners("error")) }));
  const disarm = armTurnSignals({ cancel, shutdown } as never, { log: vi.fn(), error, fail: vi.fn() });
  try {
    const lost = process.listeners(event).find(listener => !listeners.has(listener));
    expect(lost).toBeDefined();
    (lost as () => void)();
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ kind: "user" }, { by });
    expect(shutdown).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally {
    disarm();
    for (const { stream, before } of streams) for (const fn of stream.listeners("error")) if (!before.has(fn)) stream.removeListener("error", fn);
  }
  expect(new Set(process.listeners(event))).toEqual(listeners);
});

import { resolveBreadthRun } from "../src/cli/agentLoopBreadthOptions.js";

test.each(["SIGHUP", "SIGTERM", "SIGINT", "disconnect"] as const)("a goal stops with its chat on %s and releases its listeners", event => {
  const channel = ["connected", "send"] as const;
  const saved = channel.map(name => [name, Object.getOwnPropertyDescriptor(process, name)] as const);
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", "disconnect"] as const;
  const before = signals.map(name => [name, process.listeners(name)] as const);
  const streams = [process.stdout, process.stderr].map(out => [out, out.listeners("error")] as const);
  try {
    Object.defineProperty(process, "connected", { configurable: true, value: true });
    Object.defineProperty(process, "send", { configurable: true, value: vi.fn() });
    const io = { log: vi.fn(), error: vi.fn(), fail: vi.fn() };
    const run = resolveBreadthRun(io, { goalRounds: "2", interactiveAskUser: true },
      { agentId: "default", toolMode: "workspace", wantsDelegation: true, hasValidation: true })!;
    try {
      run.armCancel();
      const signal = run.turn.goalRounds!.signal;
      expect(signal.aborted).toBe(false);
      const stop = (name: typeof event): void => {
        const prior = before.find(([which]) => which === name)![1];
        const handler = process.listeners(name).find(listener => !prior.some(earlier => earlier === listener));
        expect(handler).toBeDefined();
        handler!();
      };
      stop(event);
      expect(signal.aborted).toBe(true);
      expect(io.error).toHaveBeenCalledTimes(event === "SIGTERM" || event === "SIGINT" ? 1 : 0);
      stop("SIGHUP");
      stop("disconnect");
      for (const [out, listeners] of streams) {
        expect(out.listenerCount("error")).toBe(listeners.length + 1);
        const closed = out.listeners("error").find(listener => !listeners.includes(listener))!;
        expect(() => closed(new Error("closed terminal"))).not.toThrow();
      }
    } finally { run.dispose(); }
    for (const [name, listeners] of before) expect(process.listeners(name)).toEqual(listeners);
    for (const [out, listeners] of streams) expect(out.listeners("error")).toEqual(listeners);
  } finally {
    for (const [name, old] of saved) {
      if (old) Object.defineProperty(process, name, old);
      else Reflect.deleteProperty(process, name);
    }
  }
});

test("a goal without a chat has no parent to watch", () => {
  const before = process.listeners("disconnect");
  const run = resolveBreadthRun({ log: vi.fn(), error: vi.fn(), fail: vi.fn() }, { goalRounds: "2" },
    { agentId: "default", toolMode: "workspace", wantsDelegation: true, hasValidation: true })!;
  try {
    run.armCancel();
    expect(process.listeners("disconnect")).toEqual(before);
  } finally { run.dispose(); }
});
