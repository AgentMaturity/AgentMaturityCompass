/**
 * HP-54 (history rule 2): a reply cut off by a failed request is never sent back as history when the loop asks the same
 * request again, while a session that started on rule 1 (an older build) keeps its old behaviour and both re-derive
 * byte for byte. The provider is a scripted chunk list; nothing here is a claim about a live provider.
 */
import { rmSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { deriveRecordedRequest } from "../src/llm/request/deriveRequest.js";
import { LLM_FAILURE_CODE, LlmError } from "../src/llm/llmFailure.js";
import { toolCallId, type StreamChunk } from "../src/llm/streamChunk.js";
import { verifySessionChains } from "../src/ledger/sessionVerification.js";
import { openLedger } from "../src/ledger/ledger.js";
import { renderSessionTranscript } from "../src/session/sessionTranscript.js";
import { readAgentRunSummary, verifyAgentRun } from "../src/agent/runReport.js";
import { failedRequestBlocks, historyRuleProblems, sessionHistoryRule } from "../src/session/historyRule.js";
import type { HttpRequest, HttpResponse } from "../src/llm/adapter/transport.js";
import { bodyFromChunks } from "../src/llm/adapter/transport.js";
import type { EvidenceEvent } from "../src/types.js";
import { loopHarness, ok, recordingRetryRuntime, StubToolSeam, textStep, type LoopHarness, type ScriptedStream } from "./helpers/agentLoopHarness.js";

// An older build wrote no `historyRule` on its headers; forcing the send path to rule 1 reproduces exactly that header.
const forced = vi.hoisted(() => ({ rule: null as 1 | null }));
vi.mock("../src/session/historyRule.js", async (original) => {
  const actual = await original<typeof import("../src/session/historyRule.js")>();
  return { ...actual, sessionHistoryRule: (events: readonly EvidenceEvent[]) => forced.rule ?? actual.sessionHistoryRule(events) };
});

const PARTIAL = "PARTIAL-REPLY-CUT-OFF";
const DANGLING = "toolu_dangling_hp54";

/** Text that streams, optionally a tool call closed before the failure, then a retryable server failure mid-stream. */
function cutOff(withToolCall: boolean): ScriptedStream {
  return async function* (): AsyncIterable<StreamChunk> {
    yield { type: "block-start", index: 0, blockKind: "text" };
    yield { type: "text-delta", index: 0, text: PARTIAL };
    if (withToolCall) {
      yield { type: "block-start", index: 1, blockKind: "tool_use" };
      yield { type: "tool-call-delta", index: 1, id: toolCallId(DANGLING), name: "echo", argumentsDelta: "{}" };
      yield { type: "block-end", index: 1, block: { kind: "tool_use", id: toolCallId(DANGLING), name: "echo", arguments: "{}" } };
    }
    throw new LlmError("upstream overloaded", LLM_FAILURE_CODE.SERVER);
  };
}

const bodies: string[] = [];
const capture = async (request: HttpRequest): Promise<HttpResponse> => {
  bodies.push(request.body.toString("utf8"));
  return { status: 200, headers: { "content-type": "text/event-stream" }, body: bodyFromChunks([]) };
};

const open: LoopHarness[] = [];
afterEach(() => {
  forced.rule = null;
  bodies.length = 0;
  for (const harness of open.splice(0)) {
    try { harness.finish(); } catch { /* already closed */ }
    rmSync(harness.dir, { recursive: true, force: true });
  }
});

async function run(scripts: readonly ScriptedStream[], tools?: StubToolSeam): Promise<{ harness: LoopHarness; events: EvidenceEvent[] }> {
  const harness = loopHarness({ scripts, transport: capture, retryRuntime: recordingRetryRuntime(), ...(tools === undefined ? {} : { tools }) });
  open.push(harness);
  harness.driver.followup("say hello");
  await harness.driver.whenIdle();
  harness.finish();
  return { harness, events: harness.events() };
}

const rowsOf = (events: readonly EvidenceEvent[], type: string) => events.filter(event => event.event_type === type);
const metaOf = (event: EvidenceEvent) => JSON.parse(event.meta_json) as Record<string, unknown>;

async function expectReconstructs(harness: LoopHarness, events: EvidenceEvent[]): Promise<void> {
  const headers = rowsOf(events, "request/header");
  expect(headers.length).toBe(bodies.length);
  headers.forEach((header, index) => {
    const derived = deriveRecordedRequest({ workspace: harness.dir, events, headerEventId: header.id });
    expect(derived.status, derived.detail ?? "").toBe("reconstructed");
    expect(derived.bytes?.toString("utf8")).toBe(bodies[index]);
  });
  const errors: string[] = [];
  const ledger = openLedger(harness.dir);
  try { verifySessionChains(ledger, errors); } finally { ledger.close(); }
  expect(errors).toEqual([]);
  // `agent-loop verify`: the operator's command re-derives every request under the rule its header recorded.
  const report = await verifyAgentRun(harness.dir, harness.sessionId);
  expect(report.requests.map(request => request.status)).toEqual(headers.map(() => "reconstructed"));
  expect(report.sessionChainErrors).toEqual([]);
  expect(report.ok).toBe(true);
}

describe("HP-54: a retried cut-off reply is not history (rule 2)", () => {
  test("the retry is built from the history before the attempt; the partial stays signed, labelled and out of the report", async () => {
    const { harness, events } = await run([cutOff(false), textStep("the complete answer")]);
    const [first, second] = rowsOf(events, "request/header");
    expect(rowsOf(events, "request/header")).toHaveLength(2);
    expect(metaOf(first!).historyRule).toBe(2);
    expect(metaOf(second!).historyRule).toBe(2);
    const partial = rowsOf(events, "assistant/block")[0]!;
    // The cut-off block is recorded and named by the failure, and the loop asked again.
    expect(failedRequestBlocks(events).get(partial.id)).toBe(true);
    expect(rowsOf(events, "loop/retry").map(row => metaOf(row).decision)).toEqual(["retry"]);
    // The retry's bytes equal the first attempt's: the same question, no partial.
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toBe(bodies[0]);
    expect(bodies[1]).not.toContain(PARTIAL);
    expect(metaOf(second!).sourceEventIds).not.toContain(partial.id);
    await expectReconstructs(harness, events);
    expect(historyRuleProblems(events)).toEqual([]);
    const transcript = renderSessionTranscript(harness.dir, events, null).lines.join("\n");
    expect(transcript).toContain("[cut off: the request failed and was asked again; this partial reply was not sent back to the model]");
    expect(readAgentRunSummary(harness.dir, harness.sessionId, harness.driver.status).assistantText).toEqual(["the complete answer"]);
  });

  test("a tool call closed before the failure is never run and leaves no orphan tool_use in the retry", async () => {
    const tools = new StubToolSeam({ echo: async () => ok("must not run") });
    const { harness, events } = await run([cutOff(true), textStep("done")], tools);
    expect(tools.calls).toEqual([]);
    const dangling = rowsOf(events, "tool/call").find(row => metaOf(row).toolCallId === DANGLING)!;
    expect(failedRequestBlocks(events).get(dangling.id)).toBe(true);
    expect(rowsOf(events, "tool/result")).toEqual([]);
    expect(bodies[1]).not.toContain(DANGLING);
    expect(bodies[1]).not.toContain("tool_use");
    expect(bodies[1]).not.toContain("tool_result");
    expect(metaOf(rowsOf(events, "request/header")[1]!).sourceEventIds).not.toContain(dangling.id);
    await expectReconstructs(harness, events);
  });

  test("a failed request the loop gives up on: its text stays history, its never-run tool call does not", async () => {
    // Before the fix the next turn carried the closed tool_use with no tool_result, a request Anthropic refuses.
    // MUTATION: drop the `kind === "tool_use"` clause in skippedByRuleTwo and bodies[1] carries the dangling call.
    const giveUp: ScriptedStream = async function* (): AsyncIterable<StreamChunk> {
      yield { type: "block-start", index: 0, blockKind: "text" };
      yield { type: "text-delta", index: 0, text: PARTIAL };
      yield { type: "block-start", index: 1, blockKind: "tool_use" };
      yield { type: "tool-call-delta", index: 1, id: toolCallId(DANGLING), name: "echo", argumentsDelta: "{}" };
      yield { type: "block-end", index: 1, block: { kind: "tool_use", id: toolCallId(DANGLING), name: "echo", arguments: "{}" } };
      throw new LlmError("malformed request", LLM_FAILURE_CODE.INVALID_REQUEST);
    };
    const tools = new StubToolSeam({ echo: async () => ok("must not run") });
    const harness = loopHarness({ scripts: [giveUp, textStep("later")], tools, transport: capture, retryRuntime: recordingRetryRuntime() });
    open.push(harness);
    harness.driver.followup("one");
    await harness.driver.whenIdle();
    harness.driver.followup("two");
    await harness.driver.whenIdle();
    harness.finish();
    const events = harness.events();
    expect(tools.calls).toEqual([]);
    expect(rowsOf(events, "loop/retry").map(row => metaOf(row).decision)).not.toContain("retry");
    const dangling = rowsOf(events, "tool/call").find(row => metaOf(row).toolCallId === DANGLING)!;
    expect(failedRequestBlocks(events).get(dangling.id)).toBe(false);
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toContain(PARTIAL);
    expect(bodies[1]).not.toContain(DANGLING);
    expect(bodies[1]).not.toContain("tool_use");
    await expectReconstructs(harness, events);
  });

  test("the next turn's history also leaves the retried partial out", async () => {
    const harness = loopHarness({ scripts: [cutOff(false), textStep("first answer"), textStep("second answer")], transport: capture, retryRuntime: recordingRetryRuntime() });
    open.push(harness);
    harness.driver.followup("say hello");
    await harness.driver.whenIdle();
    harness.driver.followup("and again");
    await harness.driver.whenIdle();
    harness.finish();
    const events = harness.events();
    expect(bodies).toHaveLength(3);
    expect(bodies[2]).toContain("first answer");
    expect(bodies[2]).toContain("and again");
    expect(bodies[2]).not.toContain(PARTIAL);
    await expectReconstructs(harness, events);
  });
});

describe("HP-54: a session that started on rule 1 keeps rule 1 and still verifies", () => {
  test("an older session resent the partial on its retry, its headers record no rule, and every request re-derives", async () => {
    forced.rule = 1;
    const { harness, events } = await run([cutOff(false), textStep("the complete answer")]);
    forced.rule = null;
    const headers = rowsOf(events, "request/header");
    expect(headers.map(header => "historyRule" in metaOf(header))).toEqual([false, false]);
    expect(sessionHistoryRule(events)).toBe(1);
    // Rule 1: every surface entry is history, including the partial (the behaviour before HP-54).
    expect(bodies[0]).not.toContain(PARTIAL);
    expect(bodies[1]).toContain(PARTIAL);
    // Re-derived under the rule each header recorded, with no rule forced: the same bytes.
    await expectReconstructs(harness, events);
    expect(historyRuleProblems(events)).toEqual([]);
    expect(renderSessionTranscript(harness.dir, events, null).lines.join("\n"))
      .toContain("[cut off: the request failed and was asked again]");
  });
});

describe("history rule bookkeeping", () => {
  const row = (id: string, eventType: string, meta: Record<string, unknown>, sessionId = "s1"): EvidenceEvent =>
    ({ id, session_id: sessionId, event_type: eventType, meta_json: JSON.stringify(meta) }) as unknown as EvidenceEvent;

  test("a session with no header starts on rule 2; otherwise its first header's rule holds", () => {
    expect(sessionHistoryRule([])).toBe(2);
    expect(sessionHistoryRule([row("h1", "request/header", {}), row("h2", "request/header", { historyRule: 2 })])).toBe(1);
    expect(sessionHistoryRule([row("h1", "request/header", { historyRule: 2 })])).toBe(2);
    expect(sessionHistoryRule([{ ...row("h1", "request/header", {}), meta_json: "{not json" }])).toBe(1);
  });

  test("mixed and unknown rules are reported; separate sessions are judged separately", () => {
    expect(historyRuleProblems([row("h1", "request/header", {}), row("h2", "request/header", { historyRule: 2 })]))
      .toEqual(["request h2 uses history rule 2, but its session started on rule 1"]);
    expect(historyRuleProblems([row("h1", "request/header", { historyRule: 2 }), row("h2", "request/header", {})]))
      .toEqual(["request h2 uses history rule 1, but its session started on rule 2"]);
    expect(historyRuleProblems([row("h1", "request/header", { historyRule: 3 })])).toEqual(["request h1 records an unknown history rule"]);
    expect(historyRuleProblems([row("h1", "request/header", {}, "a"), row("h2", "request/header", { historyRule: 2 }, "b")])).toEqual([]);
  });

  test("only a retry decision naming the failure marks its blocks as asked again", () => {
    const failure = row("f1", "request/failure", { blocks: [{ eventId: "b1" }, { eventId: 7 }, null] });
    expect([...failedRequestBlocks([failure])]).toEqual([["b1", false]]);
    expect([...failedRequestBlocks([failure, row("r1", "loop/retry", { decision: "give-up", outcomeEventId: "f1" })])]).toEqual([["b1", false]]);
    expect([...failedRequestBlocks([failure, row("r1", "loop/retry", { decision: "retry", outcomeEventId: "f1" })])]).toEqual([["b1", true]]);
    expect([...failedRequestBlocks([failure, row("a1", "audit", { auditType: "CONTEXT_OVERFLOW_RECOVERY", decision: "retry", failureEventId: "f1" })])])
      .toEqual([["b1", true]]);
    expect([...failedRequestBlocks([row("f2", "request/failure", { blocks: "x" })])]).toEqual([]);
  });
});
