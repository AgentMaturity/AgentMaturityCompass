import { describe, expect, it, vi } from "vitest";
import { gateToolCallsOnApproval } from "../src/agent/approvalGate.js";
import type { AgentToolSeam } from "../src/agent/toolSeam.js";

/**
 * A call made from inside a Code Mode program is asked about through the gate the inner seam binds: a granted call
 * carries the approval request it was granted under (none when an answerer granted it without the engine), and a
 * refused one returns nothing to run under.
 */
function bound(decision: Record<string, unknown>, signal?: AbortSignal) {
  let gate: { ask: (execution: Record<string, unknown>, intent: unknown) => Promise<unknown> } | undefined;
  const inner = { schemas: () => [], executionMode: () => "exclusive", execute: vi.fn(), bindApprovalGate: (bound: typeof gate) => { gate = bound; } } as unknown as AgentToolSeam;
  const request = vi.fn(async () => decision);
  gateToolCallsOnApproval(inner, { request } as never, { actionClass: "WRITE_LOW", riskTier: "low" });
  const execution = { signal, callId: "c1", name: "fs.write", rootCallId: "root-1", arguments: { path: "a.txt" } };
  return { ask: () => gate!.ask(execution, null), request };
}

describe("program calls through the approval gate", () => {
  it("returns the engine request a granted call ran under, or none for an answerer's grant", async () => {
    expect(await bound({ proceed: true, approvalRequestId: "apprreq_1" }).ask()).toEqual({ approvalRequestIds: ["apprreq_1"] });
    expect(await bound({ proceed: true, approvalRequestId: null }).ask()).toEqual({ approvalRequestIds: [] });
  });

  it("returns nothing for a refused call, and asks with the program's call named", async () => {
    const { ask, request } = bound({ proceed: false, approvalRequestId: null });
    expect(await ask()).toBeNull();
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ toolCallId: "c1", toolName: "fs.write",
      question: "The agent wants to call \"fs.write\" from inside the program of call root-1.", display: { arguments: { path: "a.txt" } } }));
  });
});

it("a stopped check leaves a late answer unused", async () => {
  const controller = new AbortController();
  const execute = vi.fn<AgentToolSeam["execute"]>();
  const inner: AgentToolSeam = { schemas: () => [], executionMode: () => "exclusive", execute };
  const request = vi.fn(async () => {
    controller.abort();
    return { proceed: true, approvalRequestId: "apprreq_1", answer: "allow" as const, answeredBy: "owner", reason: "reviewed",
      approvalId: "yes", requestEventId: "ask", answerEventId: "reply" };
  });
  const gate = gateToolCallsOnApproval(inner, { request }, { actionClass: "WRITE_HIGH", riskTier: "high" });
  const result = await gate.execute({ toolName: "bash", rawArguments: "{}", sessionId: "one", callId: "check", turn: 1, step: 1,
    signal: controller.signal, parentToken: null, dispatch: "native" });
  expect(request).toHaveBeenCalledTimes(1);
  expect(execute).not.toHaveBeenCalled();
  expect(result.outcome).toBe("CANCELLED");
});

it("a program call stopped while waiting receives no authority", async () => {
  const controller = new AbortController();
  const { ask } = bound({ proceed: true, approvalRequestId: "apprreq_1" }, controller.signal);
  const answer = ask();
  controller.abort();
  await expect(answer).resolves.toBeNull();
});
