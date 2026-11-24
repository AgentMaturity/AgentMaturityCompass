/** HP-36: timing from signed rows; anything inconsistent the agent could influence is unknown, never zero or smaller. */
import { describe, expect, it } from "vitest";
import { runTimingOf, scoredTimeMs } from "../../src/eval/runTiming.js";
import type { EvidenceEvent } from "../../src/types.js";

let seq = 0;
const row = (event_type: string, ts: number, meta: Record<string, unknown>, id = `e${seq += 1}`): EvidenceEvent =>
  ({ id, ts, event_type, meta_json: JSON.stringify(meta), session_id: "s" }) as unknown as EvidenceEvent;
const step = (s: number) => ({ turn: 1, step: s });
const turn = (rows: EvidenceEvent[], end = 400): EvidenceEvent[] => [row("turn/start", 0, { turn: 1 }), ...rows, row("turn/end", end, { turn: 1 })];
/** One step: request 1..10, call c1, result at 110. */
const phase = (extra: EvidenceEvent[]) => runTimingOf(turn([row("request/header", 1, step(1), "hx"), row("tool/call", 2, { ...step(1), toolCallId: "c1" }),
  row("request/response", 10, { ...step(1), headerEventId: "hx", durationMs: 9 }), row("tool/result", 110, { ...step(1), toolCallId: "c1" }), ...extra]));
const ask = (id: string, from: number, to: number, call = "c1") => [row("approval/request", from, { ...step(1), approvalId: id, toolCallId: call }), row("approval/answer", to, { ...step(1), approvalId: id })];

describe("timing from rows", () => {
  it("splits wall, model, tool and approval wait; tool time is the step's tool phase minus approval waits", () => {
    const rows = turn([row("request/header", 1, step(1), "h1"), row("tool/call", 30, { ...step(1), toolCallId: "c1" }),
      row("request/response", 40, { ...step(1), headerEventId: "h1", durationMs: 39 }), row("approval/request", 50, { turn: 1, step: null, approvalId: "a1", toolCallId: "c1" }),
      row("approval/answer", 250, { ...step(1), approvalId: "a1" }), row("tool/result", 300, { ...step(1), toolCallId: "c1" }),
      row("request/header", 301, step(2), "h2"), row("request/response", 320, { ...step(2), headerEventId: "h2", durationMs: 19 })], 330);
    const timing = runTimingOf(rows);
    expect(timing).toEqual({ wallMs: 330, modelMs: 58, toolMs: 60, approvalWaitMs: 200, unknown: [] });
    expect(scoredTimeMs(timing), "approval wait is not in the scored time").toBe(118);
    expect(phase([]).toolMs).toBe(100);
    expect(phase(ask("a", 20, 60)).toolMs).toBe(60);
  });

  it("no evidence at all is unknown time, never zero; a completed turn with no calls is zero tool time", () => {
    expect(runTimingOf([])).toEqual({ wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null, unknown: ["no-turn"] });
    expect(scoredTimeMs(runTimingOf([]))).toBeNull();
    const quiet = runTimingOf(turn([row("request/header", 1, step(1), "q"), row("request/response", 5, { ...step(1), headerEventId: "q", durationMs: 4 })], 6));
    expect(quiet).toEqual({ wallMs: 6, modelMs: 4, toolMs: 0, approvalWaitMs: 0, unknown: [] });
  });

  it("a missing row is unknown", () => {
    const timing = runTimingOf([row("turn/start", 0, { turn: 1 }), row("request/header", 1, step(1), "h9"), row("tool/call", 2, { ...step(1), toolCallId: "c9" })]);
    // HP-36 second review: a turn without its end makes every figure unknown (this asserted a known zero wait before).
    expect(timing).toEqual({ wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null, unknown: ["incomplete-turn"] });
    expect(phase([row("approval/request", 20, { ...step(1), approvalId: "x", toolCallId: "c1" })])).toMatchObject({ approvalWaitMs: null, toolMs: null });
    expect(phase(ask("y", 20, 60, "nope")), "a wait that names no recorded call").toMatchObject({ approvalWaitMs: 40, toolMs: null });
  });

});

describe("timing from rows: inconsistencies and bounds", () => {
  it("repeated ids, orphan answers and results, and unknown outcomes are unknown", () => {
    expect(phase([...ask("a", 20, 60), row("tool/call", 3, { ...step(1), toolCallId: "c1" })]).toolMs, "a repeated call id").toBeNull();
    expect(phase([...ask("a", 20, 60), row("approval/request", 21, { ...step(1), approvalId: "a", toolCallId: "c1" })]).toolMs, "a repeated approval id").toBeNull();
    expect(phase([row("tool/result", 111, { ...step(1), toolCallId: "c1" })]).toolMs, "a duplicate result").toBeNull();
    expect(phase([row("approval/answer", 30, { ...step(1), approvalId: "orphan" })]).approvalWaitMs, "an orphan answer").toBeNull();
    expect(phase([row("tool/result", 100, { ...step(1), toolCallId: "ghost" })]).toolMs, "a result with no call").toBeNull();
    expect(runTimingOf(turn([row("request/header", 1, step(1), "hu"), row("tool/call", 2, { ...step(1), toolCallId: "u" }), row("request/response", 10, { ...step(1), headerEventId: "hu", durationMs: 9 }),
      row("tool/result", 50, { ...step(1), toolCallId: "u", outcome: "TOOL_OUTCOME_UNKNOWN" })])).toolMs, "an unknown tool outcome").toBeNull();
  });

  it("waits outside the phase, overlapping or longer than it are unknown, never a smaller tool time", () => {
    expect(phase(ask("b", 20, 500)).toolMs, "a wait longer than its step").toBeNull();
    expect(phase(ask("o", 5, 50)).toolMs, "a wait starting before the phase").toBeNull();
    expect(phase([...ask("p", 20, 60), ...ask("q", 50, 80)]).toolMs, "overlapping waits").toBeNull();
    expect(phase([...ask("p", 20, 40), ...ask("q", 50, 80)]).toolMs, "disjoint waits").toBe(50);
    expect(phase(ask("n", 20, 5)), "a negative wait").toMatchObject({ approvalWaitMs: null, toolMs: null });
  });

  it("wall time pairs turns by number and refuses a backwards turn; model time needs one settlement per request", () => {
    expect(runTimingOf([row("turn/start", 10, { turn: 1 }), row("turn/end", 5, { turn: 1 })]).wallMs, "backwards").toBeNull();
    expect(runTimingOf([row("turn/start", 0, { turn: 1 }), row("turn/end", 5, { turn: 2 })]).wallMs, "mismatched turns").toBeNull();
    const twice = turn([row("request/header", 1, step(1), "h"), row("request/response", 3, { ...step(1), headerEventId: "h", durationMs: 2 }), row("request/failure", 4, { ...step(1), headerEventId: "h", durationMs: 3 })]);
    expect(runTimingOf(twice).modelMs, "two settlements for one request").toBeNull();
    expect(runTimingOf(turn([row("request/response", 3, { ...step(1), headerEventId: "h", durationMs: "7" })])).modelMs, "a malformed duration").toBeNull();
    expect(runTimingOf([{ ...row("turn/start", 0, {}), meta_json: "not json" } as EvidenceEvent]).unknown).toEqual(["meta-unreadable"]);
  });

  it("scored time accepts only finite, safe, non-negative durations", () => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE]) expect(scoredTimeMs({ modelMs: bad, toolMs: 0 }), String(bad)).toBeNull();
    expect(scoredTimeMs({ modelMs: Number.MAX_SAFE_INTEGER, toolMs: Number.MAX_SAFE_INTEGER }), "an overflowing sum").toBeNull();
    expect(scoredTimeMs({ modelMs: 3, toolMs: 4 })).toBe(7);
  });
});
