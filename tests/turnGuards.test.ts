import { rmSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalArguments, describeTurnStop, firstStop, projectTurnStops, sentByPerson, TurnGuards, TURN_GUARD_DEFAULTS, turnPolicies } from "../src/agent/turnGuards.js";
import { describeRunLimit, parseRunLimits, RunLimitTracker } from "../src/agent/runLimits.js";
import { extractEnvelope, isTurnCancelCause } from "../src/session/sessionTypes.js";
import { verifyLedgerIntegrity } from "../src/ledger/ledgerVerification.js";
import { canonicalTurnCancelCause, readTurnEndMeta } from "../src/session/turnLifecycleMeta.js";
import type { AgentToolSeam, ToolCallOutcome } from "../src/agent/toolSeam.js";
import type { ActionClass, EvidenceEvent } from "../src/types.js";
import type { StreamChunk } from "../src/llm/streamChunk.js";
import { AgentDriver } from "../src/agent/agentDriver.js";
import { withResolvers } from "../src/agent/agentDriverSupport.js";
import { readLoopInboxMeta } from "../src/session/loopEventMeta.js";
import { parseRequestHeaderMeta } from "../src/session/requestHeaderMeta.js";
import { AGENT_ENV_MARKERS } from "../src/vault/operatorContext.js";
import * as commandHooks from "../src/extensions/nativeCommandHooks.js";
import { NATIVE_BUILTIN_CAPABILITIES, NATIVE_DELEGATION_CAPABILITIES } from "../src/agent/nativeToolCapabilities.js";
import { labelUntrusted } from "../src/tools/builtin/nativeToolBreadth/governedFetch.js";
import { presentDelegateResult } from "../src/acp/client/acpDelegateClient.js";
import { presentDelegateReply } from "../src/agent/delegateTool.js";
import { LOOP_MODEL, LOOP_PROVIDER, loopHarness, ok, StubToolSeam, textStep, toolStep, toolStepMulti, type LoopHarness, type LoopHarnessOptions } from "./helpers/agentLoopHarness.js";

const denied = (content = "[amc] policy denied: no"): ToolCallOutcome => ({ outcome: "DENIED", content, exitCode: null, timedOut: false, denied: true });

/** A stub seam that names action classes, as the pipeline seam does. */
class ClassedSeam extends StubToolSeam {
  constructor(handlers: ConstructorParameters<typeof StubToolSeam>[0], private readonly classes: Readonly<Record<string, ActionClass>>) { super(handlers); }
  actionClassOf(name: string): ActionClass | null { return this.classes[name] ?? null; }
}

const harnesses: LoopHarness[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const harness of harnesses.splice(0)) {
    try { harness.finish(); } catch { /* already closed */ }
    rmSync(harness.dir, { recursive: true, force: true });
  }
});
function harnessFor(options: Parameters<typeof loopHarness>[0]): LoopHarness {
  const harness = loopHarness(options);
  harnesses.push(harness);
  return harness;
}
const rows = (events: readonly EvidenceEvent[], type: string) => events.filter(event => event.event_type === type);
const meta = (event: EvidenceEvent) => JSON.parse(event.meta_json) as Record<string, unknown>;
const lastEnd = (events: readonly EvidenceEvent[]) => readTurnEndMeta(rows(events, "turn/end").at(-1)!.meta_json);
const results = (events: readonly EvidenceEvent[]) => rows(events, "tool/result").map(event => meta(event));
/** Mark tool calls (all, or the one named) as names the request never offered, as the provider binding does. */
const unoffered = (chunks: StreamChunk[], only?: string): StreamChunk[] => chunks.map(chunk =>
  chunk.type === "tool-call-delta" && (only === undefined || chunk.name === only) ? { ...chunk, unoffered: true as const }
    : chunk.type === "block-end" && chunk.block.kind === "tool_use" && (only === undefined || chunk.block.name === only) ? { ...chunk, block: { ...chunk.block, unoffered: true as const } } : chunk);

const steeringOwner = { surface: "sdk", principalRef: "client:repeat-guard-test" } as const;

async function whileCountedCallRuns(options: Partial<Omit<LoopHarnessOptions, "tools">> & {
  readonly prepareStep?: (context: Parameters<NonNullable<AgentToolSeam["prepareStep"]>>[0]) => void;
} = {}) {
  for (const marker of AGENT_ENV_MARKERS) vi.stubEnv(marker, undefined);
  const entered = withResolvers(), release = withResolvers();
  const { prepareStep, ...rest } = options;
  const tools = Object.assign(new ClassedSeam({ read: async () => {
    entered.resolve();
    await release.promise;
    return ok("read succeeded");
  } }, { read: "READ_ONLY" }), { prepareStep: async (context: Parameters<NonNullable<AgentToolSeam["prepareStep"]>>[0]) => {
    prepareStep?.(context);
    return () => {};
  } });
  const harness = harnessFor({ tools, steeringOwner, runLimits: { limits: { repeatedCalls: 2 } },
    scripts: [toolStep("first", "read", "{}"), toolStep("second", "read", "{}"), textStep("Done")], ...rest });
  harness.driver.followup("Read the file.");
  await entered.promise;
  return { harness, release: release.resolve };
}

describe("repeat counters and turn-owned steering", () => {
  it("resets after the request includes the steer and lets the repeated call run", async () => {
    const reset = vi.spyOn(TurnGuards.prototype, "clearRepeats");
    let resetsAtPreparation: number | undefined;
    const { harness, release } = await whileCountedCallRuns({
      prepareStep: ({ step }) => { if (step === 2) resetsAtPreparation = reset.mock.calls.length; }
    });
    reset.mockClear();
    const pending = harness.driver.steerOwned("Read it again after my edit.", steeringOwner);
    release();
    await harness.driver.whenIdle();
    const requests = rows(harness.events(), "request/header");
    expect(requests).toHaveLength(3);
    expect(await pending).toEqual({ status: "consumed", turn: 1, requestEventId: requests[1]!.id });
    expect(parseRequestHeaderMeta(requests[1]!.meta_json)?.sourceEventIds).toContain(rows(harness.events(), "user/message")[1]!.id);
    expect(resetsAtPreparation).toBe(0);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(harness.tools.calls.map(call => call.callId)).toEqual(["first", "second"]);
  });

  it("retains the repeat count when the pre-step hook omits a claimed steer", async () => {
    const { harness, release } = await whileCountedCallRuns({ hooks: {
      preStep: async (_input, next) => {
        const decision = await next();
        return decision.kind === "enter" ? { ...decision, messages: decision.messages.filter(message => message.origin !== "steer") } : decision;
      }
    } });
    const pending = harness.driver.steerOwned("Claimed but excluded.", steeringOwner);
    release();
    await harness.driver.whenIdle();
    expect(await pending).toEqual({ status: "not-consumed", turn: 1, reason: "cancelled" });
    expect(harness.tools.calls.map(call => call.callId)).toEqual(["first"]);
    expect(lastEnd(harness.events())?.cancelCause).toMatchObject({ condition: "repeated-call", bound: 2 });
  });

  it("retains the repeat count when projected steering never reaches a request", async () => {
    const reset = vi.spyOn(TurnGuards.prototype, "clearRepeats");
    const { harness, release } = await whileCountedCallRuns({
      prepareStep: ({ step }) => { if (step === 2) throw new Error("Fixture refused model preparation."); }
    });
    reset.mockClear();
    const pending = harness.driver.steerOwned("Projected before request preparation.", steeringOwner);
    release();
    await harness.driver.whenIdle();
    expect(await pending).toEqual({ status: "not-consumed", turn: 1, reason: "error" });
    expect(rows(harness.events(), "user/message")).toHaveLength(2);
    expect(rows(harness.events(), "request/header")).toHaveLength(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it("retains the repeat count when a pending steer expires at the step limit", async () => {
    const reset = vi.spyOn(TurnGuards.prototype, "clearRepeats");
    const { harness, release } = await whileCountedCallRuns({ config: { maxStepsPerTurn: 1 } });
    reset.mockClear();
    const pending = harness.driver.steerOwned("Unused at the step limit.", steeringOwner);
    release();
    await harness.driver.whenIdle();
    expect(await pending).toEqual({ status: "not-consumed", turn: 1, reason: "max_steps" });
    expect(rows(harness.events(), "request/header")).toHaveLength(1);
    expect(reset).not.toHaveBeenCalled();
  });

  it("records the hook denial, leaves the steer out, and continues without clearing the repeat count", async () => {
    const reset = vi.spyOn(TurnGuards.prototype, "clearRepeats");
    const { harness, release } = await whileCountedCallRuns({ scripts: [toolStep("first", "read", "{}"), textStep("Done")] });
    reset.mockClear();
    vi.spyOn(commandHooks, "promptHookRefusal").mockResolvedValueOnce({ kind: "denied", text: "fixture rejected" });
    const reason = "A prompt hook in this workspace refused the prompt before it was queued. Nothing was sent to the model.";
    const pending = harness.driver.steerOwned("Refused steering must never reach the model.", steeringOwner);
    release();
    await harness.driver.whenIdle();
    expect(await pending).toEqual({ status: "refused", turn: 1, reason });
    expect(rows(harness.events(), "loop/inbox").map(row => readLoopInboxMeta(row.meta_json)?.steering?.disposition))
      .toContainEqual(expect.objectContaining({ status: "refused", turn: 1, reason: "hook-denied" }));
    expect(rows(harness.events(), "user/message")).toHaveLength(1);
    expect(rows(harness.events(), "request/header")).toHaveLength(2);
    expect(lastEnd(harness.events())?.reason).toBe("complete");
    expect(reset).not.toHaveBeenCalled();
  });
});

describe("TurnGuards (unit)", () => {
  it("reads arguments in canonical form and refuses what is not a JSON object", () => {
    expect(canonicalArguments('{"b":1,"a":{"d":2,"c":3}}')).toBe(canonicalArguments('{"a":{"c":3,"d":2},"b":1}'));
    expect(canonicalArguments("")).toBe("{}");
    expect(canonicalArguments("[1]")).toBeNull();
    expect(canonicalArguments("not json")).toBeNull();
  });

  it("refuses the third identical call in a turn and stops at the fifth", () => {
    const guards = new TurnGuards();
    const call = { name: "read", arguments: '{"path":"a"}' };
    expect(guards.beforeCall(call).answer).toBeNull();
    expect(guards.beforeCall({ ...call, arguments: '{ "path" : "a" }' }).answer).toBeNull();
    expect(guards.beforeCall(call).answer?.content).toMatch(/3 times in this turn, so it was not run/);
    expect(guards.beforeCall(call).answer?.denied).toBe(true);
    expect(guards.trip).toBeNull();
    guards.beforeCall(call);
    expect(guards.trip).toEqual({ kind: "limit", condition: "repeated-call", bound: 5, tools: ["read"] });
    guards.reset();
    expect(guards.trip).toBeNull();
    expect(guards.beforeCall(call).answer).toBeNull();
  });

  it("a workspace read whose result changed since its last run is progress, not a repeat (HL-28)", () => {
    const guards = new TurnGuards();
    const call = { name: "fs.read", arguments: '{"path":"build.log"}' };
    for (const result of ["a", "b"]) {
      const { answer, ticket } = guards.beforeCall(call);
      expect(answer).toBeNull();
      guards.afterCall(call.name, ok(result), "READ_ONLY", ticket);
    }
    expect(guards.beforeCall(call).answer).toBeNull();
  });

  it("a call that keeps returning the same result still counts (HL-28)", () => {
    const guards = new TurnGuards();
    const call = { name: "bash", arguments: '{"command":"git status"}' };
    for (let i = 0; i < 2; i++) {
      const { ticket } = guards.beforeCall(call);
      guards.afterCall(call.name, ok("a"), "READ_ONLY", ticket);
    }
    expect(guards.beforeCall(call).answer?.content).toMatch(/3 times in this turn/);
  });

  it("identical calls in one step count from the step's base: the first result seen resets nothing, a changed one does (HL-28)", () => {
    const call = { name: "fs.read", arguments: '{"path":"build.log"}' };
    const inOneStep = (results: readonly string[]) => {
      const guards = new TurnGuards();
      const tickets = results.map(() => guards.beforeCall(call).ticket);
      results.forEach((result, i) => guards.afterCall(call.name, ok(result), "READ_ONLY", tickets[i] ?? null));
      return guards.beforeCall(call).answer;
    };
    // Same result twice: the first result is not a change from a previous one, so the count stays 2 and this is the 3rd.
    expect(inOneStep(["a", "a"])?.content).toMatch(/3 times in this turn/);
    // The second result differs from the first: progress, so the count restarts at that call and this is the 2nd.
    expect(inOneStep(["a", "b"])).toBeNull();
  });

  it("counts per signature, so A,B,A,B alternation trips; an unoffered call in between shields nothing", () => {
    const guards = new TurnGuards();
    const a = { name: "read", arguments: '{"p":"a"}' }, b = { name: "read", arguments: '{"p":"b"}' };
    for (let i = 0; i < 4; i++) { guards.beforeCall(a); guards.beforeCall(b); guards.beforeCall({ name: "ghost", arguments: "{}", unoffered: true }); }
    expect(guards.trip).toBeNull();
    expect(guards.beforeCall(a).answer).not.toBeNull();
    expect(guards.trip).toMatchObject({ condition: "repeated-call" });
  });

  it("reads text arguments NFC-normalised, and does not count polling tools", () => {
    const guards = new TurnGuards({ repeatedCalls: 2 });
    guards.beforeCall({ name: "read", arguments: JSON.stringify({ p: "caf\u00e9" }) });
    expect(guards.beforeCall({ name: "read", arguments: JSON.stringify({ p: "cafe\u0301" }) }).answer).not.toBeNull();
    const polling = new TurnGuards({ repeatedCalls: 2 });
    for (let i = 0; i < 10; i++) expect(polling.beforeCall({ name: "job_output", arguments: '{"job_id":"j1"}' })).toEqual({ answer: null, ticket: null });
    expect(polling.trip).toBeNull();
  });

  it("clamps a configured bound to the defaults, so a typed caller cannot loosen it", () => {
    const loose = new TurnGuards({ repeatedCalls: Infinity, malformedResponses: 99, denials: Number.NaN });
    const call = { name: "read", arguments: "{}" };
    for (let i = 0; i < 5; i++) loose.beforeCall(call);
    expect(loose.trip).toMatchObject({ condition: "repeated-call", bound: 5 });
    const denials = new TurnGuards({ denials: 1e9 });
    for (let i = 0; i < 5; i++) denials.afterCall("x", denied(), "WRITE_HIGH", null);
    expect(denials.trip).toMatchObject({ condition: "denials", bound: 5 });
    const zero = new TurnGuards({ repeatedCalls: 0 });
    zero.beforeCall(call);
    expect(zero.trip).toBeNull();
  });

  it("a steer clears the repeat counts", () => {
    const guards = new TurnGuards();
    const call = { name: "read", arguments: "{}" };
    guards.beforeCall(call); guards.beforeCall(call);
    guards.clearRepeats();
    expect(guards.beforeCall(call).answer).toBeNull();
  });

  it("a successful write clears the other counts but never its own; a failed write or an unknown class clears nothing", () => {
    const guards = new TurnGuards();
    const read = { name: "read", arguments: "{}" }, write = { name: "write", arguments: '{"x":1}' };
    guards.beforeCall(read); guards.beforeCall(read);
    let ticket = guards.beforeCall(write).ticket;
    guards.afterCall("write", ok("done"), "WRITE_LOW", ticket);
    expect(guards.beforeCall(read).answer).toBeNull();
    expect(guards.beforeCall(read).answer).toBeNull();
    // Unknown class is not a write: the read count (2) stands.
    ticket = guards.beforeCall({ name: "mystery", arguments: "{}" }).ticket;
    guards.afterCall("mystery", ok("x"), null, ticket);
    expect(guards.beforeCall(read).answer).not.toBeNull();
    // The same successful write, repeated, still counts.
    ticket = guards.beforeCall(write).ticket;
    guards.afterCall("write", ok("done"), "WRITE_LOW", ticket);
    expect(guards.beforeCall(write).answer).not.toBeNull();
    // A failed write is not a change of state.
    const again = new TurnGuards();
    again.beforeCall(read); again.beforeCall(read);
    again.afterCall("write", { ...ok("no"), outcome: "ERROR" }, "WRITE_LOW", again.beforeCall(write).ticket);
    expect(again.beforeCall(read).answer).not.toBeNull();
  });

  it("a write that started after a call does not clear that call's count (settle order in a parallel pool)", () => {
    const guards = new TurnGuards();
    const read = { name: "read", arguments: "{}" };
    const slowWrite = guards.beforeCall({ name: "fetch", arguments: "{}" }).ticket;
    guards.beforeCall(read); guards.beforeCall(read);
    guards.afterCall("fetch", ok("done"), "NETWORK_EXTERNAL", slowWrite);
    expect(guards.beforeCall(read).answer).not.toBeNull();
  });

  it("counts denials per turn, names the tools sorted, and leaves its own refusals out", () => {
    const guards = new TurnGuards({ denials: 2 });
    guards.afterCall("zeta", denied(), "WRITE_HIGH", null);
    expect(guards.trip).toBeNull();
    guards.afterCall("alpha", denied(), "WRITE_HIGH", null);
    expect(guards.trip).toEqual({ kind: "limit", condition: "denials", bound: 2, tools: ["alpha", "zeta"] });
  });

  it("ends the turn after the third malformed step in a row; a clean step resets", () => {
    const guards = new TurnGuards();
    const bad = { name: "read", arguments: "{oops" };
    guards.beforeCall(bad); guards.endStep();
    guards.beforeCall({ name: "nope", arguments: "{}", unoffered: true }); guards.endStep();
    guards.beforeCall({ name: "read", arguments: "{}" }); guards.endStep();
    guards.beforeCall(bad); guards.endStep();
    guards.beforeCall(bad); guards.endStep();
    expect(guards.trip).toBeNull();
    guards.beforeCall(bad); guards.endStep();
    expect(guards.trip).toEqual({ kind: "limit", condition: "malformed-responses", bound: 3 });
  });

  it("policies run in order and the first stop wins", () => {
    const guards = new TurnGuards({ malformedResponses: 1 });
    guards.beforeCall({ name: "x", arguments: "[]" }); guards.endStep();
    const tracker = new RunLimitTracker({ maxTotalTokens: 1 });
    expect(firstStop(turnPolicies(null, guards))).toMatchObject({ scope: "turn", cause: { condition: "malformed-responses" } });
    tracker.recordUsage({ inputTokens: 5, outputTokens: 5, cacheRead: null, cacheWrite: null, reasoningTokens: null });
    expect(firstStop(turnPolicies(tracker, guards))).toMatchObject({ scope: "run", cause: { condition: "max-tokens" } });
  });
});

describe("which tools may start their repeat count again (HL-28)", () => {
  /** 8 identical calls: the call number of the first refusal and of the turn stop (null when none). */
  const eight = (name: string, actionClass: ActionClass | null, content: (n: number) => string) => {
    const guards = new TurnGuards();
    let refusedAt: number | null = null, stoppedAt: number | null = null;
    for (let n = 1; n <= 8; n++) {
      const { answer, ticket } = guards.beforeCall({ name, arguments: '{"a":1}' });
      if (guards.trip?.condition === "repeated-call") stoppedAt ??= n;
      if (answer !== null) { refusedAt ??= n; continue; }
      guards.afterCall(name, ok(content(n)), actionClass, ticket);
    }
    return { refusedAt, stoppedAt };
  };
  const acp = () => presentDelegateResult("d1", { text: "same reply", stopReason: "end_turn", droppedBytes: 0, protocolError: null, promptSent: true }).output;

  it.each<[string, ActionClass | null, (n: number) => string]>([
    ["web_fetch", "NETWORK_EXTERNAL", () => labelUntrusted("https://example.test/a", "same page")],
    ["web_fetch", "NETWORK_EXTERNAL", n => labelUntrusted("https://example.test/a", "page " + n)],
    ["web_search", "NETWORK_EXTERNAL", () => labelUntrusted("search provider x", "same results")],
    ["acp_delegate", "DATA_EXPORT", acp],
    ["delegate", "READ_ONLY", () => presentDelegateReply("reviewer", "same reply")],
    ["delegate", "READ_ONLY", n => presentDelegateReply("reviewer", "reply " + n)],
    ["delegate_continue", "READ_ONLY", () => presentDelegateReply("reviewer", "same reply")],
    ["workflow", "READ_ONLY", n => JSON.stringify({ runId: "tok_" + n, outputs: { a: presentDelegateReply("a", "same") } })],
    ["todo", "READ_ONLY", n => "1 item\n[amc: todo revision " + n + ", sha256 " + n + "]"],
    ["plan", "READ_ONLY", n => "1 step\n[amc: plan revision " + n + ", sha256 " + n + "]"],
    ["ask_user", "READ_ONLY", n => "yes\n[amc: signed answer to q_" + n + "]"],
    ["tool_search", "READ_ONLY", n => JSON.stringify({ activation: { revision: n, evidenceRef: "ev" + n } })],
    ["job_start", "WRITE_HIGH", n => JSON.stringify({ id: "x:bash-" + n, startedAt: n })],
    ["terminal_open", "WRITE_HIGH", n => JSON.stringify({ terminal_id: "terminal-" + n })],
    ["terminal_send", "WRITE_HIGH", n => JSON.stringify({ output: "same", readiness: { elapsedMs: n } })],
    ["bash", "WRITE_HIGH", n => "FAIL 1 test\nDuration " + n + "ms"],
    ["run_code", null, n => "console: " + n],
    ["mcp__srv__status", "READ_ONLY", n => "status " + n],
    ["skill.load", "READ_ONLY", n => "body " + n],
    ["health", "READ_ONLY", n => "status " + n],
    ["unknown_tool", null, n => "x " + n]
  ])("A: %s (%s) is counted although its result differs on every call", (name, actionClass, content) => {
    expect(eight(name, actionClass, content)).toEqual({ refusedAt: 3, stoppedAt: 5 });
  });

  it.each(["fs.read", "ls", "glob", "grep", "memory_search"])("B: %s whose result differs on every call is never refused", name => {
    expect(eight(name, "READ_ONLY", n => "listing " + n)).toEqual({ refusedAt: null, stoppedAt: null });
  });

  it.each(["fs.read", "ls", "glob", "grep", "memory_search"])("C: %s whose result never changes is refused at 3 and stopped at 5", name => {
    expect(eight(name, "READ_ONLY", () => "listing")).toEqual({ refusedAt: 3, stoppedAt: 5 });
  });

  it("C: fs.read returning A, then B on every later call, restarts once: refused at 4, stopped at 6", () => {
    expect(eight("fs.read", "READ_ONLY", n => n === 1 ? "A" : "B")).toEqual({ refusedAt: 4, stoppedAt: 6 });
  });

  it("D: every built-in is on a named side", () => {
    const all = [...NATIVE_BUILTIN_CAPABILITIES, ...NATIVE_DELEGATION_CAPABILITIES];
    expect(all.filter(c => c.readsWorkspace === true).map(c => c.name).sort()).toEqual(["amc_look", "folder_read", "fs.read", "glob", "grep", "ls", "memory_search"]);
    expect(all.filter(c => c.actionClass === "READ_ONLY" && c.readsWorkspace !== true && c.polls !== true).map(c => c.name).sort()).toEqual([
      "ask_user", "delegate", "delegate_continue", "get_goal", "job_kill", "plan", "plan_exit", "session.spill_inspect", "session.spill_query", "session.spill_read", "skill.load", "todo", "tool_search", "workflow"
    ]);
  });

  it("E: the refusal says 'no change in its result' only for a workspace-reading tool", () => {
    const refusal = (name: string) => {
      const guards = new TurnGuards();
      guards.beforeCall({ name, arguments: "{}" }); guards.beforeCall({ name, arguments: "{}" });
      return guards.beforeCall({ name, arguments: "{}" }).answer?.content ?? "";
    };
    expect(refusal("fs.read")).toContain("(same tool, same arguments, and no change in its result)");
    for (const name of ["bash", "delegate"]) {
      expect(refusal(name)).toContain("(same tool, same arguments)");
      expect(refusal(name)).not.toContain("no change in its result");
    }
  });
});

describe("run limits: cost and stricter-only guard forms", () => {
  it("parses max-cost-usd and the guard forms, and refuses a looser guard", () => {
    expect(parseRunLimits(["max-cost-usd:0.50", "repeated-calls:3", "malformed-responses:1", "denials:2"])).toMatchObject({ ok: true,
      limits: { maxCostUsd: 0.5, repeatedCalls: 3, malformedResponses: 1, denials: 2 } });
    for (const loose of ["repeated-calls:6", "repeated-calls:1", "malformed-responses:4", "denials:6", "max-cost-usd:0", "max-cost-usd:-1", "max-cost-usd:1e3", "max-cost-usd:0.1234567"]) {
      expect(parseRunLimits([loose]).ok, loose).toBe(false);
    }
    expect(parseRunLimits(["repeated-calls:9"])).toMatchObject({ reason: expect.stringMatching(/only be made stricter than the default of 5/) });
    expect(parseRunLimits(["denials:2", "denials:3"])).toMatchObject({ ok: false, reason: "duplicate denials stop condition" });
    expect(TURN_GUARD_DEFAULTS).toMatchObject({ repeatedCalls: 5, malformedResponses: 3, denials: 5 });
  });

  it("the cost limit fails closed on any request without a known cost and stops past the bound", () => {
    const view = (status: "complete" | "partial" | "unavailable" | "invalid", attributedSubtotalUsd: number | null, unknownRequests = 0) =>
      () => ({ status, attributedSubtotalUsd, partialRequests: 0, unknownRequests });
    const tracker = (cost: ReturnType<typeof view>) => new RunLimitTracker({ maxCostUsd: 1 }, 0, false, cost);
    expect(new RunLimitTracker({}, 0, false, () => { throw new Error("not read without a limit"); }).recordCost()).toBeNull();
    expect(tracker(view("complete", 0.4)).recordCost()).toBeNull();
    expect(tracker(view("unavailable", null)).recordCost()).toBeNull();
    expect(tracker(view("complete", 1.01)).recordCost()).toEqual({ kind: "limit", condition: "max-cost-usd", bound: 1 });
    // Checked at admission too: a session already past the limit opens no turn.
    expect(tracker(view("complete", 1.01)).turnAllowed(7)).toEqual({ kind: "limit", condition: "max-cost-usd", bound: 1 });
    for (const status of ["partial", "invalid"] as const) {
      expect(tracker(view(status, 0.1)).recordCost()).toEqual({ kind: "limit", condition: "max-cost-usd", bound: 1, unmeasured: true });
    }
    expect(tracker(view("unavailable", null, 1)).recordCost()?.unmeasured).toBe(true);
    expect(describeRunLimit({ kind: "limit", condition: "max-cost-usd", bound: 0.5, unmeasured: true })).toMatch(/no known cost/);
  });

  it("a guard cause is a valid, canonical signed cause; a malformed one is refused", () => {
    expect(isTurnCancelCause({ kind: "limit", condition: "denials", bound: 5, tools: ["b", "a"] })).toBe(true);
    expect(isTurnCancelCause({ kind: "limit", condition: "max-cost-usd", bound: 0.25 })).toBe(true);
    expect(isTurnCancelCause({ kind: "limit", condition: "max-tokens", bound: 0.25 })).toBe(false);
    expect(isTurnCancelCause({ kind: "limit", condition: "denials", bound: 5, tools: [] })).toBe(false);
    expect(isTurnCancelCause({ kind: "limit", condition: "stuck", bound: 5 })).toBe(false);
    expect(canonicalTurnCancelCause({ kind: "limit", condition: "denials", bound: 5, tools: ["b", "a", "b"] })).toEqual({ kind: "limit", condition: "denials", bound: 5, tools: ["a", "b"] });
  });

  it("guard-only --stop with --workflow-plan is refused with words that say why; the rounds of a goal take it", async () => {
    const { resolveContinuityRun } = await import("../src/cli/agentLoopContinuityOptions.js");
    for (const [extra, refused] of [[{ goalRounds: "3" }, false], [{ workflowPlan: "plan.json" }, true]] as const) {
      const errors: string[] = [];
      const io = { log: () => undefined, error: (line: string) => { errors.push(line); }, fail: () => undefined };
      const run = resolveContinuityRun(io, { stop: ["denials:2"], ...extra } as never, { workspace: "/w", agentId: "a", wantsDelegation: false, toolMode: "workspace", namedByPreset: false, checks: undefined });
      expect(run === null).toBe(refused);
      if (refused) expect(errors.join(" ")).toMatch(/make the root turn's guards stricter.*runs no root turn.*keeps the default guards/);
    }
  });

  it("says each stop in plain words", () => {
    expect(describeTurnStop({ condition: "repeated-call", bound: 5, tools: ["read_file"] })).toBe('The agent made the same tool call 5 times in one turn ("read_file"), so AMC ended the turn.');
    expect(describeTurnStop({ condition: "denials", bound: 5, tools: ["bash"] })).toMatch(/refused in one turn \("bash"\).*Nothing refused was run/);
    expect(describeTurnStop({ condition: "max-cost-usd", bound: 2, unmeasured: true })).toMatch(/no known cost/);
    for (const condition of ["malformed-responses", "max-cost-usd", "max-tokens", "max-turns", "deadline", "unknown"]) expect(describeTurnStop({ condition, bound: 1 })).toMatch(/stopped|ended/);
  });
});

describe("turn guards in the driver", () => {
  it("does not run the third identical call, ends the turn at the fifth, and signs the stop", async () => {
    const tools = new StubToolSeam({ spin: async () => ok("same") });
    const args = ['{"a":1,"b":2}', '{"b":2,"a":1}', '{"a":1,"b":2}', '{"a":1,"b":2}', '{"a":1,"b":2}'];
    const harness = harnessFor({ scripts: [...args.map((value, i) => toolStep(`c${i}`, "spin", value)), textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    const events = harness.events();
    expect(tools.calls).toHaveLength(2);
    const answered = results(events);
    expect(answered).toHaveLength(5);
    expect(answered.slice(2).every(row => row.denied === true)).toBe(true);
    const end = lastEnd(events);
    expect(end?.reason).toBe("cancelled");
    expect(end?.cancelCause).toEqual({ kind: "limit", condition: "repeated-call", bound: 5, tools: ["spin"] });
    const cancel = meta(rows(events, "loop/cancel").at(-1)!);
    expect(cancel).toMatchObject({ requestedBy: "turn-guard", keepInbox: true, cause: { condition: "repeated-call" } });
    expect(harness.driver.turnGuardEnding).toMatchObject({ condition: "repeated-call" });
    expect(harness.driver.runLimitEnding).toBeNull();
    expect(projectTurnStops(events, harness.sessionId)).toEqual([expect.objectContaining({ turn: 1, condition: "repeated-call",
      text: 'The agent made the same tool call 5 times in one turn ("spin"), so AMC ended the turn.' })]);
    harness.finish();
    const verdict = await verifyLedgerIntegrity(harness.dir);
    expect(verdict.chain.ok, verdict.chain.errors.join("; ")).toBe(true);
  });

  it("a guard stop ends only the turn: the next turn starts fresh and runs the same call", async () => {
    const tools = new StubToolSeam({ spin: async () => ok("same") });
    const harness = harnessFor({ scripts: [toolStep("a", "spin", "{}"), toolStep("b", "spin", "{}"), textStep("next turn"), toolStep("c", "spin", "{}"), textStep("done")],
      tools, runLimits: { limits: { repeatedCalls: 2 } } });
    harness.driver.followup("one");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.cancelCause).toMatchObject({ condition: "repeated-call", bound: 2 });
    harness.driver.followup("two");
    await harness.driver.whenIdle();
    harness.driver.followup("three");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.reason).toBe("complete");
    expect(tools.calls).toHaveLength(2);
  });

  it("read, edit, read is not a repeat, however often the edits change", async () => {
    const tools = new ClassedSeam({ read: async () => ok("text"), edit: async () => ok("edited") }, { read: "READ_ONLY", edit: "WRITE_LOW" });
    const scripts = [0, 1, 2, 3, 4, 5].flatMap(i => [toolStep(`r${i}`, "read", '{"p":"a"}'), toolStep(`e${i}`, "edit", `{"n":${i}}`)]);
    const harness = harnessFor({ scripts: [...scripts, textStep("done")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(12);
    expect(lastEnd(harness.events())?.reason).toBe("complete");
  });

  it("the same successful write-class call repeated (bash cat, a hundred times) ends the turn at the fifth", async () => {
    const tools = new ClassedSeam({ bash: async () => ok("log line") }, { bash: "WRITE_HIGH" });
    const harness = harnessFor({ scripts: [...Array.from({ length: 100 }, (_, i) => toolStep(`b${i}`, "bash", '{"command":"cat out.log"}')), textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(2);
    expect(lastEnd(harness.events())?.cancelCause).toEqual({ kind: "limit", condition: "repeated-call", bound: 5, tools: ["bash"] });
  });

  it("A,B,A,B read-only alternation ends the turn", async () => {
    const tools = new ClassedSeam({ read: async () => ok("x") }, { read: "READ_ONLY" });
    const scripts = Array.from({ length: 10 }, (_, i) => toolStep(`c${i}`, "read", i % 2 === 0 ? '{"p":"a"}' : '{"p":"b"}'));
    const harness = harnessFor({ scripts: [...scripts, textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.cancelCause).toMatchObject({ condition: "repeated-call", bound: 5 });
    expect(tools.calls).toHaveLength(4);
  });

  it("polling a silent job past the threshold is not a repeat", async () => {
    const tools = new ClassedSeam({ job_output: async () => ok("(no new output)") }, { job_output: "READ_ONLY" });
    const poll = '{"job_id":"j1","cursor":120,"wait":true,"timeout_ms":30000}';
    const harness = harnessFor({ scripts: [...Array.from({ length: 8 }, (_, i) => toolStep(`p${i}`, "job_output", poll)), textStep("the job finished")], tools });
    harness.driver.followup("Wait for the build.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(8);
    expect(lastEnd(harness.events())?.reason).toBe("complete");
  });

  it("re-reading a file that changes each time is not a repeat (HL-28)", async () => {
    let n = 0;
    const tools = new ClassedSeam({ "fs.read": async () => ok(`status ${++n}`) }, { "fs.read": "READ_ONLY" });
    const harness = harnessFor({ scripts: [...Array.from({ length: 8 }, (_, i) => toolStep(`h${i}`, "fs.read", '{"path":"build.log"}')), textStep("up")], tools });
    harness.driver.followup("Wait for the service.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(8);
    expect(lastEnd(harness.events())?.reason).toBe("complete");
  });

  it("waiting on a status tool whose output changes each time is still refused at the third call (HL-28)", async () => {
    let n = 0;
    const tools = new ClassedSeam({ health: async () => ok(`status ${++n}`) }, { health: "READ_ONLY" });
    const harness = harnessFor({ scripts: [...Array.from({ length: 8 }, (_, i) => toolStep(`h${i}`, "health", '{"url":"http://localhost/health"}')), textStep("up")], tools });
    harness.driver.followup("Wait for the service.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(2);
    expect(results(harness.events())[2]?.denied).toBe(true);
    expect(lastEnd(harness.events())?.cancelCause).toEqual({ kind: "limit", condition: "repeated-call", bound: 5, tools: ["health"] });
  });

  it("the same delegate call repeated, freshly fenced each time, ends the turn at the fifth (HL-28)", async () => {
    const tools = new ClassedSeam({ delegate: async () => ok(presentDelegateReply("reviewer", "same reply")) }, { delegate: "READ_ONLY" });
    const harness = harnessFor({ scripts: [...Array.from({ length: 8 }, (_, i) => toolStep(`d${i}`, "delegate", '{"task":"review"}')), textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(2);
    expect(lastEnd(harness.events())?.cancelCause).toEqual({ kind: "limit", condition: "repeated-call", bound: 5, tools: ["delegate"] });
  });

  it("a steer delivered into the turn starts the counts again", async () => {
    const tools = new ClassedSeam({ read: async () => ok("x") }, { read: "READ_ONLY" });
    let steered = false;
    const harness = harnessFor({ scripts: [toolStep("a", "read", "{}"), toolStep("b", "read", "{}"), toolStep("c", "read", "{}"), textStep("done")], tools,
      hooks: { notify: (n) => { if (n.kind === "step-end" && n.step === 2 && !steered) { steered = true; harness.driver.steer("I changed the file; read it again."); } } } });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(3);
    expect(lastEnd(harness.events())?.reason).toBe("complete");
  });

  it("an inject or a context snapshot between repeats does not clear the counts; only a person's message does", () => {
    expect(sentByPerson({ origin: "steer" })).toBe(true);
    expect(sentByPerson({ origin: "followup" })).toBe(true);
    expect(sentByPerson({ origin: "inject" })).toBe(false);
    expect(sentByPerson({ origin: "tool" })).toBe(false);
    expect(sentByPerson({ origin: "steer", contextSnapshot: true })).toBe(false);
  });

  it("an injected message delivered into the turn does not start the counts again", async () => {
    const tools = new ClassedSeam({ read: async () => ok("x") }, { read: "READ_ONLY" });
    const harness = harnessFor({ scripts: [toolStep("a", "read", "{}"), toolStep("b", "read", "{}"), toolStep("c", "read", "{}"), textStep("done")], tools,
      hooks: { notify: (n) => { if (n.kind === "step-end" && n.step === 2) harness.driver.inject("reminder before the third read"); } } });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls).toHaveLength(2);
    const events = harness.events();
    expect(results(events).at(-1)?.denied).toBe(true);
    expect(rows(events, "user/message").map(event => extractEnvelope(event.meta_json)?.step)).toEqual([1, 3]);
    expect(rows(events, "step/end")).toHaveLength(4);
    expect(lastEnd(events)?.reason).toBe("complete");
  });

  it("the guard stop is per turn: a later turn that completes reports none", async () => {
    const tools = new StubToolSeam({ spin: async () => ok("same") });
    const harness = harnessFor({ scripts: [toolStep("a", "spin", "{}"), toolStep("b", "spin", "{}"), textStep("second turn done")],
      tools, runLimits: { limits: { repeatedCalls: 2 } } });
    harness.driver.followup("one");
    await harness.driver.whenIdle();
    expect(harness.driver.turnGuardEnding).toMatchObject({ condition: "repeated-call" });
    harness.driver.followup("two");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.reason).toBe("complete");
    expect(harness.driver.turnGuardEnding).toBeNull();
  });

  it("ends the turn after three malformed responses in a row", async () => {
    // Unoffered names here: a call with unparseable arguments already fails the next request on this route's encoder.
    const tools = new StubToolSeam({ read: async () => ok("x") });
    const harness = harnessFor({ scripts: [unoffered(toolStep("a", "ghost", "{}")), unoffered(toolStepMulti([{ id: "b", name: "read", args: "{}" }, { id: "b2", name: "phantom", args: "{}" }]), "phantom"),
      unoffered(toolStep("c", "ghost", '{"n":1}')), textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(tools.calls.map(call => call.toolName)).toEqual(["read"]);
    expect(lastEnd(harness.events())?.cancelCause).toEqual({ kind: "limit", condition: "malformed-responses", bound: 3 });
  });

  it("ends the turn after five refusals and names the refused tools; it approves nothing", async () => {
    const tools = new StubToolSeam({ deploy: async () => denied(), publish: async () => denied() });
    const scripts = [0, 1, 2, 3, 4].map(i => toolStep(`d${i}`, i % 2 === 0 ? "deploy" : "publish", `{"n":${i}}`));
    const harness = harnessFor({ scripts: [...scripts, textStep("never")], tools });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    const events = harness.events();
    expect(results(events).every(row => row.denied === true)).toBe(true);
    expect(lastEnd(events)?.cancelCause).toEqual({ kind: "limit", condition: "denials", bound: 5, tools: ["deploy", "publish"] });
  });

  it("a cost limit on a route with no price stops the run after the first step, as unmeasured", async () => {
    const tools = new StubToolSeam({ read: async () => ok("x") });
    const harness = harnessFor({ scripts: [toolStep("a", "read", "{}"), textStep("never")], tools, runLimits: { limits: { maxCostUsd: 5 } } });
    harness.driver.followup("Go.");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.cancelCause).toEqual({ kind: "limit", condition: "max-cost-usd", bound: 5, unmeasured: true });
    expect(harness.driver.runLimitEnding).toMatchObject({ condition: "max-cost-usd" });
    expect(() => harness.driver.followup("more")).toThrow(/run limit reached/);
  });

  it("a resumed session with an earlier request of unknown cost sends no further request under a cost limit", async () => {
    const tools = new StubToolSeam({});
    const harness = harnessFor({ scripts: [textStep("first run, no limit"), textStep("must not be sent")], tools });
    harness.driver.followup("one");
    await harness.driver.whenIdle();
    const headers = rows(harness.events(), "request/header").length;
    const resumed = new AgentDriver({ session: harness.session, llm: harness.llm, tools, systemPromptEventId: harness.systemPromptEventId,
      route: { providerId: LOOP_PROVIDER, model: LOOP_MODEL, params: { max_tokens: 256 } }, runLimits: { limits: { maxCostUsd: 5 } } });
    resumed.followup("two");
    await resumed.whenIdle();
    expect(rows(harness.events(), "request/header")).toHaveLength(headers);
    expect(resumed.runLimitEnding).toEqual({ kind: "limit", condition: "max-cost-usd", bound: 5, unmeasured: true });
  });

  it("after a step that throws, the next turn is refused by the cost limit before any request", async () => {
    const tools = new StubToolSeam({});
    const boom = (): AsyncIterable<StreamChunk> => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("stream broke")) }) });
    const harness = harnessFor({ scripts: [boom, textStep("must not be sent")], tools, retry: { mode: "normal", maxRetries: 0 }, runLimits: { limits: { maxCostUsd: 5 } } });
    harness.driver.followup("one");
    await harness.driver.whenIdle();
    expect(lastEnd(harness.events())?.reason).toBe("error");
    const headers = rows(harness.events(), "request/header").length;
    expect(() => harness.driver.followup("two")).not.toThrow();
    await harness.driver.whenIdle();
    expect(rows(harness.events(), "request/header")).toHaveLength(headers);
    expect(harness.driver.runLimitEnding).toMatchObject({ condition: "max-cost-usd", unmeasured: true });
  });
});
