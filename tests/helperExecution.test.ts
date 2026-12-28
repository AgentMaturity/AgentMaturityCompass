import { toolCallId } from "../src/llm/streamChunk.js";
import { afterEach, expect, test, vi } from "vitest";
import { rootIdentity } from "../src/agent/delegationIdentity.js";
import { spawnSubagent, type SubagentRunContext } from "../src/agent/subagentSpawn.js";
import { runToolCalls, type ToolCallsInput } from "../src/agent/toolCalls.js";
vi.mock("../src/fleet/delegationPacket.js", () => ({
  mintDelegationPacketAsync: async () => ({ packetId: "handover" }),
  UnsignablePacketError: class extends Error {}
}));
vi.mock("../src/fleet/handoffPacket.js", () => ({ removeHandoffPacketIfCurrent: vi.fn() }));
const signReceipt = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../src/agent/delegationEvidenceWriter.js", () => ({
  mintNativeDelegationReceipt: signReceipt,
  writeDelegationEvidence: vi.fn()
}));
vi.mock("../src/agent/turnVerification.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/agent/turnVerification.js")>(), READ_ONLY_TOOLS: new Set(["read"]) }));
afterEach(() => {
  vi.useRealTimers();
});
test("waiting for a person pauses the helper lifetime and the remaining time resumes once", async () => {
  vi.useFakeTimers();
  const session = { recordLoopEvent: vi.fn(), recordProjectedEvidence: vi.fn() };
  let child!: SubagentRunContext;
  const outcome = spawnSubagent({
    workspace: process.env.AMC_HOME!,
    parent: rootIdentity("shop"),
    request: { runAs: "reader", goal: "Review", stopConditions: ["timeout-ms:1000"] },
    mintSessionId: () => "child",
    session,
    runner: async (ctx) => {
      child = ctx;
      await new Promise<void>((resolve) => ctx.signal!.addEventListener("abort", () => resolve(), { once: true }));
      return { ok: false, text: "", reason: "cancelled" };
    }
  });
  await vi.advanceTimersByTimeAsync(400);
  child.personThinks!(true);
  await vi.advanceTimersByTimeAsync(2000);
  child.personThinks!(true);
  expect(child.signal!.aborted).toBe(false);
  child.personThinks!(false);
  await vi.advanceTimersByTimeAsync(599);
  expect(child.signal!.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(child.signal!.aborted).toBe(true);
  expect(await outcome).toMatchObject({ ok: false, reason: expect.stringContaining("timeout-ms:1000") });
});
function retainedChild() {
  const session = { recordLoopEvent: vi.fn(), recordProjectedEvidence: vi.fn() };
  const running = new Map<string, () => void>();
  const continuation = { close: vi.fn(), continue: vi.fn() };
  const runner = vi.fn(async () => ({ ok: true, text: "done", continuation }));
  const start = () =>
    spawnSubagent({
      workspace: process.env.AMC_HOME!,
      parent: rootIdentity("shop"),
      request: { runAs: "reader", goal: "Review", continuable: true },
      mintSessionId: () => "child",
      session,
      running,
      runner
    });
  return { start, session, running, runner, continuation };
}
test("a person can stop an idle helper once and it cannot take further work", async () => {
  const { start, session, running, continuation } = retainedChild();
  const child = await start();
  if (!child.ok || !child.handle) throw new Error("expected a live helper");
  expect(child.handle.settled).toBe(false);
  const stop = running.get(child.childSessionId)!;
  stop();
  stop();
  expect(child.handle.settled).toBe(true);
  expect(running.size).toBe(0);
  expect(await child.handle.continue("again")).toMatchObject({ ok: false });
  expect(continuation.continue).not.toHaveBeenCalled();
  expect(continuation.close).toHaveBeenCalledOnce();
  expect(session.recordLoopEvent).toHaveBeenCalledTimes(2);
  expect(session.recordLoopEvent).toHaveBeenLastCalledWith(
    expect.objectContaining({
      kind: "delegation-completed",
      settledAs: "cancelled",
      reason: expect.stringContaining("A person stopped this helper")
    })
  );
});
test("a helper stays stopped when the start receipt cannot be signed", async () => {
  const { start, session, runner, running } = retainedChild();
  signReceipt.mockRejectedValueOnce(new Error("signer offline"));
  expect(await start()).toMatchObject({ ok: false, reason: expect.stringContaining("signer offline") });
  expect(runner).not.toHaveBeenCalled();
  expect(running.size).toBe(0);
  expect(session.recordLoopEvent).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "delegation-completed", settledAs: "failed" }));
});
test("closing a helper reports a missing completion receipt even after releasing its resources", async () => {
  const { start, continuation, running } = retainedChild();
  const child = await start();
  if (!child.ok || !child.handle) throw new Error("expected a live helper");
  signReceipt.mockRejectedValueOnce(new Error("completion unsigned"));
  await expect(child.handle.close("reported", "done")).rejects.toThrow("completion unsigned");
  expect(continuation.close).toHaveBeenCalledOnce();
  expect(running.size).toBe(0);
});
function step() {
  const session = { sessionId: "chat", recordToolResult: vi.fn(), assertDispatchFence: vi.fn() };
  const tools = {
    executionMode: () => "parallel",
    schemas: () => [{ name: "write" }, { name: "read" }],
    execute: vi.fn(),
    recordUnofferedCall: vi.fn()
  };
  const beforeChanges = vi.fn().mockResolvedValue(undefined),
    acceptPicture = vi.fn(),
    acceptContext = vi.fn();
  const run = (names: string[], extra: Partial<ToolCallsInput> = {}) =>
    runToolCalls({
      turn: 1,
      step: 1,
      session: session as unknown as ToolCallsInput["session"],
      tools: tools as unknown as ToolCallsInput["tools"],
      signal: new AbortController().signal,
      maxParallel: 3,
      abandonGraceMs: 100,
      parentToken: null,
      beforeChanges,
      acceptContext,
      acceptPicture,
      calls: names.map((name, i) => ({
        kind: "tool_use" as const,
        id: toolCallId(String(i)),
        name,
        arguments: "{}",
        ...(name === "absent" ? { unoffered: true } : {})
      })),
      ...extra
    });
  return { run, session, tools, beforeChanges, acceptPicture, acceptContext };
}
test("a step takes one baseline before writing and commits pictures in model order", async () => {
  const { run, session, tools, beforeChanges, acceptPicture, acceptContext } = step();
  vi.useFakeTimers();
  let finishFirst!: () => void;
  const first = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  tools.execute.mockImplementation(async ({ callId }: { callId: string }) => {
    if (callId === "0") await first;
    return {
      outcome: "OK",
      content: callId,
      concludesTurn: true,
      pictures: [{ name: callId }],
      additionalContext: [callId]
    };
  });
  const result = run(["write", "write"]);
  await vi.advanceTimersByTimeAsync(0);
  expect(tools.execute).toHaveBeenCalledTimes(2);
  expect(acceptPicture).not.toHaveBeenCalled();
  expect(acceptContext).not.toHaveBeenCalled();
  finishFirst();
  expect(await result).toMatchObject({ concluded: true, aborted: false });
  expect(beforeChanges).toHaveBeenCalledOnce();
  expect(beforeChanges).toHaveBeenCalledBefore(tools.execute);
  expect(session.assertDispatchFence).toHaveBeenCalledTimes(2);
  expect(acceptPicture.mock.calls.flat()).toEqual([{ name: "0" }, { name: "1" }]);
  expect(acceptContext.mock.calls.flat()).toEqual(["0", "1"]);
});
test("an unoffered call is recorded but never dispatched and cannot end a sibling's turn", async () => {
  const { run, session, tools, beforeChanges } = step();
  tools.execute.mockResolvedValue({ outcome: "OK", content: "read", concludesTurn: true });
  expect(await run(["absent", "read"])).toMatchObject({ concluded: false });
  expect(tools.recordUnofferedCall).toHaveBeenCalledOnce();
  expect(tools.execute).toHaveBeenCalledOnce();
  expect(beforeChanges).not.toHaveBeenCalled();
  expect(session.recordToolResult.mock.calls[0]?.[0].content).toContain("write, read");
});

test("a cancelled step records every skipped call without preparing a write", async () => {
  const { run, tools, session, beforeChanges } = step();
  expect(await run(["read", "write"], { signal: AbortSignal.abort() })).toMatchObject({ aborted: true, concluded: false });
  expect(tools.execute).not.toHaveBeenCalled();
  expect(beforeChanges).not.toHaveBeenCalled();
  expect(session.recordToolResult.mock.calls.map(([row]) => [row.toolCallId, row.outcome])).toEqual([
    ["0", "CANCELLED"],
    ["1", "CANCELLED"]
  ]);
});
test("a stop-on-failure rule prevents the next write even for parallel tools", async () => {
  const { run, tools, session, beforeChanges } = step();
  tools.execute.mockResolvedValue({ outcome: "DENIED", content: "not allowed", denied: true });
  const gated = { ...tools, stopOnToolFailure: true } as unknown as ToolCallsInput["tools"];
  expect(await run(["read", "write"], { tools: gated })).toMatchObject({ halted: true, concluded: false });
  expect(tools.execute).toHaveBeenCalledOnce();
  expect(beforeChanges).not.toHaveBeenCalled();
  expect(session.recordToolResult.mock.calls.map(([row]) => row.outcome)).toEqual(["DENIED", "CANCELLED"]);
});
