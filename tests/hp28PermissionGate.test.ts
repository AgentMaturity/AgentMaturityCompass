import { describe, expect, test, vi } from "vitest";
import { gateToolCallsOnApproval } from "../src/agent/approvalGate.js";
import { pipelineToolSeam } from "../src/agent/pipelineToolSeam.js";
import { PERMISSION_HOOK_LABEL } from "../src/agent/commandHookEvents.js";
import type { ApprovalDecision } from "../src/approvals/seam/approvalSeamTypes.js";
import type { NativeHookRuntime } from "../src/extensions/nativeHookRuntime.js";
import { ToolPipeline } from "../src/tools/toolPipeline.js";
import { ToolRegistry } from "../src/tools/toolRegistry.js";
import type { ToolDenial, ToolExecution } from "../src/tools/toolTypes.js";

/**
 * HP-28 PermissionRequest in the pipeline and the approval gate: it runs after every guard (so no hook sees a call a
 * guard or the organisation floor refused), before a person is asked; its refusal skips the question; its "ask" puts a
 * call no question covers to a person; it never lets anything through that would not have run anyway.
 */
const workspace = "/tmp/amc-hp28-permission";
const parameters = { type: "object", properties: {}, additionalProperties: false };
const granted = { proceed: true, answer: "allow", answeredBy: "tester", reason: "ok", approvalId: "apr_1", approvalRequestId: null } as unknown as ApprovalDecision;

function compose(opts: { guard?: (execution: ToolExecution) => string | undefined; answer: ToolDenial | "ask" | null; classOf?: "WRITE_LOW" | "READ_ONLY";
  handles?: boolean | ((event: string, toolName?: string) => boolean); forcedQuestions?: boolean }) {
  const registry = new ToolRegistry();
  const body = vi.fn(() => ({ ok: true, output: "ran" }));
  registry.define({ name: "bash", actionClass: opts.classOf ?? "WRITE_LOW", description: "fixture", parameters, body });
  registry.guard("floor", opts.guard ?? (() => undefined));
  const beforeAsk = vi.fn(async (_execution: ToolExecution, _gated: boolean) => opts.answer);
  const pipeline = new ToolPipeline({ registry, workspace, beforeAsk });
  const inner = pipelineToolSeam({ registry, pipeline, agentId: "agent" });
  const seam = { ...inner, supportsEffectGuard: true as const, schemas: () => inner.schemas(), executionMode: inner.executionMode,
    execute: inner.execute, extensionHooks: { handles: typeof opts.handles === "function" ? opts.handles : () => opts.handles ?? true } as unknown as NativeHookRuntime };
  const request = vi.fn(async () => granted);
  // The gate asks only about WRITE_LOW calls (an approval-mode-like class gate).
  const gated = gateToolCallsOnApproval(seam, { request }, { actionClass: "WRITE_LOW", riskTier: "low", gatesClasses: new Set(["WRITE_LOW"]),
    ...(opts.forcedQuestions === undefined ? {} : { forcedQuestions: opts.forcedQuestions }) });
  const run = () => gated.execute({ callId: "c1", toolName: "bash", rawArguments: "{}", sessionId: "s", turn: 1, step: 1, parentToken: null,
    dispatch: "native", signal: new AbortController().signal });
  return { body, request, run, beforeAsk };
}

describe("HP-28 PermissionRequest ordering and answers", () => {
  test("a call a guard (the floor) refuses never reaches the PermissionRequest hook", async () => {
    // MUTATION (hook sees floor-denied call): call beforeAsk before the guards in earlyGuardDenial and this goes red.
    const { beforeAsk, request, body, run } = compose({ guard: () => "managed-floor: shell is refused", answer: null });
    const result = await run();
    expect(beforeAsk).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
    expect(result.content).toContain("managed-floor: shell is refused");
  });

  test("a refusal skips the question and the call does not run", async () => {
    const { beforeAsk, request, body, run } = compose({ answer: { stage: "guard", reason: "no deploys on Friday", guardLabel: PERMISSION_HOOK_LABEL } });
    const result = await run();
    expect(beforeAsk).toHaveBeenCalledWith(expect.objectContaining({ name: "bash", effectiveMode: "SIMULATE" }), true);
    expect(request).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
    expect(result.outcome).toBe("DENIED");
    expect(result.content).toContain("no deploys on Friday");
    expect(result.content).toContain("[amc: hook refusal"); // the hook's words reach the model fenced
  });

  test("on a gated call, ask and no answer both leave the question in place; nothing skips it", async () => {
    for (const answer of ["ask", null] as const) {
      const { request, body, run } = compose({ answer });
      expect((await run()).outcome).toBe("OK");
      expect(request).toHaveBeenCalledTimes(1);
      expect(body).toHaveBeenCalledTimes(1);
    }
  });

  test("ask puts an ungated call to a person, and a refused question stops it", async () => {
    const { beforeAsk, request, body, run } = compose({ answer: "ask", classOf: "READ_ONLY", forcedQuestions: true });
    await run();
    expect(beforeAsk).toHaveBeenCalledWith(expect.anything(), false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(body).toHaveBeenCalledTimes(1);
    const refused = compose({ answer: "ask", classOf: "READ_ONLY", forcedQuestions: true });
    refused.request.mockResolvedValueOnce({ proceed: false, answer: "deny", answeredBy: "tester", reason: "no", approvalId: "a", approvalRequestId: null } as unknown as ApprovalDecision);
    expect((await refused.run()).outcome).toBe("DENIED");
    expect(refused.body).not.toHaveBeenCalled();
  });

  test("an ungated call runs unasked when no hook answers, and the early look is skipped when no PermissionRequest hook exists", async () => {
    const quiet = compose({ answer: null, classOf: "READ_ONLY" });
    expect((await quiet.run()).outcome).toBe("OK");
    expect(quiet.request).not.toHaveBeenCalled();
    const none = compose({ answer: "ask", classOf: "READ_ONLY", handles: false });
    expect((await none.run()).outcome).toBe("OK");
    expect(none.beforeAsk).not.toHaveBeenCalled();
    expect(none.request).not.toHaveBeenCalled();
  });

  test("the pipeline's own approval stage and a bound sub-call gate also consult PermissionRequest first", async () => {
    const registry = new ToolRegistry();
    const body = vi.fn(() => ({ ok: true, output: "ran" }));
    registry.define({ name: "pay", actionClass: "WRITE_LOW", description: "fixture", parameters, body });
    const approve = vi.fn(async () => "allow" as const);
    const deny: ToolDenial = { stage: "guard", reason: "hook says no", guardLabel: PERMISSION_HOOK_LABEL };
    const pipeline = new ToolPipeline({ registry, workspace, approve, approvalRequiredFor: new Set(["WRITE_LOW"]), beforeAsk: async () => deny });
    expect((await pipeline.execute({ name: "pay", agentId: "agent", arguments: {}, requestedMode: "EXECUTE" })).denied).toEqual(deny);
    expect(approve).not.toHaveBeenCalled();
    const sub = new ToolPipeline({ registry, workspace, beforeAsk: async () => deny });
    const ask = vi.fn(async () => ({ approvalRequestIds: ["apr"] }));
    sub.bindApprovalGate({ gates: () => true, ask });
    expect((await sub.execute({ name: "pay", agentId: "agent", arguments: {}, requestedMode: "EXECUTE", parentToken: "program" })).denied?.reason).toBe("hook says no");
    expect(ask).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });
});

const deny = (reason: string): ToolDenial => ({ stage: "guard", reason, guardLabel: PERMISSION_HOOK_LABEL });
function subPipeline(opts: { answer: ToolDenial | "ask" | null; gates: boolean | null; forcedQuestions?: boolean; hooksFor?: (name: string) => boolean }) {
  const registry = new ToolRegistry();
  const body = vi.fn(() => ({ ok: true, output: "ran" }));
  registry.define({ name: "fs.write", actionClass: "WRITE_LOW", description: "fixture", parameters, body });
  const beforeAsk = vi.fn(async (_execution: ToolExecution, _gated: boolean) => opts.answer);
  const pipeline = new ToolPipeline({ registry, workspace, beforeAsk, permissionHooksFor: opts.hooksFor ?? (() => true) });
  const ask = vi.fn(async () => ({ approvalRequestIds: ["apr"] }));
  if (opts.gates !== null) pipeline.bindApprovalGate({ gates: () => opts.gates === true, ask, ...(opts.forcedQuestions === undefined ? {} : { forcedQuestions: opts.forcedQuestions }) });
  return { body, beforeAsk, ask, pipeline };
}

describe("HP-28 review: calls no gate asks about", () => {
  test("M2: a refusal of a call the gate would not ask about stops it, and nobody is asked", async () => {
    // MUTATION (review M1): in approvalGate, run an ungated call unless the hook said "ask"; this goes red.
    const { request, body, run } = compose({ answer: deny("no reads of prod"), classOf: "READ_ONLY" });
    const result = await run();
    expect(request).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
    expect(result.outcome).toBe("DENIED");
    expect(result.content).toContain("no reads of prod");
  });

  test("M1/M2: a Code Mode sub-call no bound gate covers reaches PermissionRequest; a refusal stops it", async () => {
    // MUTATION (review M1): drop the ungated sub-call check in the pipeline's entry; this goes red.
    const { body, beforeAsk, ask, pipeline } = subPipeline({ answer: deny("hook refuses the sub-call"), gates: false });
    const outcome = await pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE", parentToken: "program" });
    expect(beforeAsk).toHaveBeenCalledWith(expect.objectContaining({ name: "fs.write" }), false);
    expect(outcome.denied?.reason).toBe("hook refuses the sub-call");
    expect(ask).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
  });

  test("M1/M4: an ask on such a sub-call goes to the bound gate only when a person can answer; otherwise it is refused at once", async () => {
    const answerable = subPipeline({ answer: "ask", gates: false, forcedQuestions: true });
    await answerable.pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE", parentToken: "program" });
    expect(answerable.ask).toHaveBeenCalledTimes(1);
    const headless = subPipeline({ answer: "ask", gates: false });
    const outcome = await headless.pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE", parentToken: "program" });
    expect(headless.ask).not.toHaveBeenCalled();
    expect(headless.body).not.toHaveBeenCalled();
    expect(outcome.denied?.reason).toMatch(/nobody here can answer/);
  });

  test("M3: with no approval gate at all, a PermissionRequest refusal is honoured and an ask is refused; without such a handler nothing changes", async () => {
    // MUTATION (review M3): skip the no-gate check in the pipeline's entry; this goes red.
    const refused = subPipeline({ answer: deny("no writes"), gates: null });
    expect((await refused.pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE" })).denied?.reason).toBe("no writes");
    expect(refused.body).not.toHaveBeenCalled();
    const asked = subPipeline({ answer: "ask", gates: null });
    expect((await asked.pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE" })).denied?.reason).toMatch(/nobody here can answer/);
    const none = subPipeline({ answer: deny("never consulted"), gates: null, hooksFor: () => false });
    expect((await none.pipeline.execute({ name: "fs.write", agentId: "agent", arguments: {}, requestedMode: "EXECUTE" })).ok).toBe(true);
    expect(none.beforeAsk).not.toHaveBeenCalled();
  });

  test("M4: a forced question at the top level with nobody to answer is refused at once, never left pending", async () => {
    // MUTATION (review M4): ignore forcedQuestions in approvalGate and ask anyway; this goes red.
    const { request, body, run } = compose({ answer: "ask", classOf: "READ_ONLY" });
    const result = await run();
    expect(request).not.toHaveBeenCalled();
    expect(body).not.toHaveBeenCalled();
    expect(result.outcome).toBe("DENIED");
    expect(result.content).toMatch(/nobody here can answer/);
  });

  test("L5: the extra early look runs only for calls a PermissionRequest matcher matches", async () => {
    // MUTATION (review L5): ask handles() without the tool name; this goes red.
    const { beforeAsk, request, run } = compose({ answer: deny("x"), classOf: "READ_ONLY", handles: (_event, toolName) => toolName === undefined || toolName === "fs.write" });
    expect((await run()).outcome).toBe("OK");
    expect(beforeAsk).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});
