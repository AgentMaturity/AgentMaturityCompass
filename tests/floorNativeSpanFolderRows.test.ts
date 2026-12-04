// NativeSpanFolder (src/observability/nativeSessionSpans.ts) on hand-built session rows: the error and orphan paths a
// stub session never takes (failed turns, failed tools and requests, retries, release reasons, eviction, foreign rows).
import { describe, expect, it } from "vitest";
import { NativeSpanFolder } from "../src/observability/nativeSessionSpans.js";
import { SESSION_ENVELOPE_META_KEY } from "../src/session/sessionTypes.js";
import { traceIdFor, type OTelMetricPoint, type OTelSpan } from "../src/observability/otelValues.js";
import type { EvidenceEvent } from "../src/types.js";

let seq = 0;
function row(sessionId: string, eventType: string, meta: Record<string, unknown>, ts: number, opts: { turn?: number | null; synthetic?: boolean } = {}): EvidenceEvent {
  seq += 1;
  const envelope = { v: 1, sessionId, seq, prevSessionEventHash: "0".repeat(64), turn: opts.turn ?? null, step: null, synthetic: opts.synthetic ?? false, surface: { op: "none" } };
  return { id: `ev-${seq}`, ts, session_id: sessionId, runtime: "unknown", event_type: eventType, payload_path: null, payload_inline: null,
    payload_sha256: "0".repeat(64), meta_json: JSON.stringify({ [SESSION_ENVELOPE_META_KEY]: envelope, ...meta }), prev_event_hash: "", event_hash: "", writer_sig: "" } as unknown as EvidenceEvent;
}
const attr = (span: OTelSpan, key: string) => span.attributes.find((a) => a.key === key)?.value;
function feed(folder: NativeSpanFolder, rows: EvidenceEvent[]) {
  const spans: OTelSpan[] = []; const metrics: OTelMetricPoint[] = [];
  for (const event of rows) { const out = folder.ingest(event); if (out) { spans.push(...out.spans); metrics.push(...out.metrics); } }
  return { spans, metrics };
}
const header = { model: "example-model", providerId: "example-provider", params: {}, encoderId: "enc", encoderVersion: 1, systemPromptEventId: "sys",
  toolSchemaEventId: null, toolSchemaSha256: null, projectionCutoffEventId: "cut", projectionDigest: "d".repeat(64), sourceEventIds: [], requestDigest: "r".repeat(64) };

describe("NativeSpanFolder on hand-built rows", () => {
  it("returns null for a row without a session envelope", () => {
    const folder = new NativeSpanFolder();
    const foreign = { ...row("s0", "session/open", {}, 1), meta_json: JSON.stringify({ agentId: "x" }) };
    expect(folder.ingest(foreign)).toBeNull();
    expect(folder.ingest({ ...foreign, meta_json: "not json" })).toBeNull();
    expect(folder.size()).toBe(0);
  });

  it("a failed tool, a failed turn, a retry event and a release with its reason each land on the right span", () => {
    const folder = new NativeSpanFolder();
    const { spans, metrics } = feed(folder, [
      row("s1", "session/open", { agentId: "agent-z", harnessVersion: "h1" }, 1_000),
      row("s1", "turn/start", { turn: 1, trigger: "user" }, 1_100, { turn: 1 }),
      row("s1", "loop/retry", { attempt: 2 }, 1_150, { turn: 1 }),
      row("s1", "tool/call", { toolCallId: "c1", toolName: "shell.run", dispatch: "native", argsSha256: "a".repeat(64) }, 1_200, { turn: 1 }),
      row("s1", "tool/result", { toolCallId: "c1", outcome: "ERROR", exitCode: 2, timedOut: true, denied: false }, 1_700, { turn: 1 }),
      // A result for a call that was never opened is ignored, as is a turn end for a turn that never started.
      row("s1", "tool/result", { toolCallId: "nobody", outcome: "OK" }, 1_710, { turn: 1 }),
      row("s1", "turn/end", { turn: 9, reason: "complete" }, 1_720, { turn: 9 }),
      row("s1", "turn/end", { turn: 1, reason: "cancelled" }, 1_800, { turn: 1 }),
      row("s1", "loop/cancel", {}, 1_850),
      row("s1", "session/release", { reason: "handoff" }, 1_900)
    ]);
    expect(folder.size()).toBe(0);
    const tool = spans.find((span) => span.name === "execute_tool shell.run")!;
    expect(tool.status).toEqual({ code: 2, message: "ERROR" });
    expect(attr(tool, "error.type")).toEqual({ stringValue: "ERROR" });
    expect(attr(tool, "amc.tool.exit_code")).toBeDefined();
    expect(attr(tool, "amc.tool.timed_out")).toEqual({ boolValue: true });
    const turn = spans.find((span) => span.name === "turn 1")!;
    expect(turn.status).toEqual({ code: 2, message: "turn ended cancelled" });
    expect(turn.events.map((event) => event.name)).toEqual(["loop/retry"]);
    const segment = spans.find((span) => span.name === "invoke_agent agent-z")!;
    expect(attr(segment, "amc.session.end")).toEqual({ stringValue: "handoff" });
    expect(segment.events.map((event) => event.name)).toEqual(["loop/cancel"]);
    expect(segment.status).toEqual({ code: 1 });
    expect(metrics.find((metric) => metric.name === "amc.tool.duration")!.value).toBeCloseTo(0.5);
    expect(new Set(spans.map((span) => span.traceId))).toEqual(new Set([traceIdFor("s1")]));
  });

  it("a failed request closes its chat span as an error with no token or cost values, and its duration sets the end", () => {
    const folder = new NativeSpanFolder();
    const open = row("s2", "session/open", { agentId: "agent-r" }, 5_000);
    const head = row("s2", "request/header", header, 5_100);
    const { spans, metrics } = feed(folder, [
      open,
      row("s2", "request/header", { model: 42 }, 5_050),
      head,
      row("s2", "request/response", { headerEventId: "never-opened" }, 5_150),
      row("s2", "request/failure", { headerEventId: head.id, durationMs: 250, failure: { code: "UPSTREAM_TIMEOUT" } }, 9_999),
      row("s2", "session/close", {}, 10_000)
    ]);
    const chat = spans.find((span) => span.name === "chat example-model")!;
    expect(chat.kind).toBe(3);
    expect(chat.status).toEqual({ code: 2, message: "UPSTREAM_TIMEOUT" });
    expect(attr(chat, "error.type")).toEqual({ stringValue: "UPSTREAM_TIMEOUT" });
    expect(chat.endTimeUnixNano).toBe(String(BigInt(5_350) * 1_000_000n));
    expect(chat.attributes.some((a) => a.key.startsWith("gen_ai.usage."))).toBe(false);
    expect(metrics.some((metric) => metric.name === "gen_ai.client.token.usage" || metric.name === "amc.request.cost.usd")).toBe(false);
    const duration = metrics.find((metric) => metric.name === "gen_ai.client.operation.duration")!;
    expect(duration.value).toBeCloseTo(0.25);
    expect(duration.attributes.find((a) => a.key === "error.type")?.value).toEqual({ stringValue: "UPSTREAM_TIMEOUT" });
    expect(spans.filter((span) => span.name.startsWith("chat ")).length).toBe(1);
    expect(attr(spans.find((span) => span.name === "invoke_agent agent-r")!, "amc.session.end")).toEqual({ stringValue: "close" });
  });

  it("a second open closes the first segment as unterminated; a synthetic closer marks spans interrupted", () => {
    const folder = new NativeSpanFolder();
    const { spans } = feed(folder, [
      row("s3", "session/open", { agentId: "agent-a" }, 100),
      row("s3", "tool/call", { toolName: "fs.read" }, 110),
      row("s3", "session/resume", {}, 200),
      row("s3", "session/release", {}, 300, { synthetic: true })
    ]);
    const first = spans.find((span) => span.name === "invoke_agent agent-a" && attr(span, "amc.session.segment")?.stringValue === "open")!;
    expect(attr(first, "amc.span.unterminated")).toEqual({ boolValue: true });
    const tool = spans.find((span) => span.name === "execute_tool fs.read")!;
    expect(attr(tool, "amc.span.unterminated")).toEqual({ boolValue: true });
    expect(attr(tool, "amc.span.interrupted")).toEqual({ boolValue: true });
    const second = spans.find((span) => attr(span, "amc.session.segment")?.stringValue === "resume")!;
    expect(attr(second, "amc.session.end")).toEqual({ stringValue: "release" });
    expect(attr(second, "amc.span.interrupted")).toEqual({ boolValue: true });
  });

  it("past its session limit it evicts the oldest session's open spans as unterminated", () => {
    const folder = new NativeSpanFolder(1);
    feed(folder, [row("old", "session/open", { agentId: "agent-old" }, 1), row("old", "turn/start", {}, 2, { turn: 4 })]);
    expect(folder.size()).toBe(2);
    const out = folder.ingest(row("new", "session/open", { agentId: "agent-new" }, 3))!;
    expect(out.spans.map((span) => span.name).sort()).toEqual(["invoke_agent agent-old", "turn 4"]);
    for (const span of out.spans) { expect(span.traceId).toBe(traceIdFor("old")); expect(attr(span, "amc.span.unterminated")).toEqual({ boolValue: true }); }
    expect(folder.size()).toBe(1);
    expect(folder.drain(50).spans.map((span) => span.name)).toEqual(["invoke_agent agent-new"]);
    expect(folder.size()).toBe(0);
  });
});

describe("HL-17: check runs fold into run_check spans", () => {
  const cfg = "c".repeat(64), args = "e".repeat(64);
  const check = (sessionId: string, kind: string, phase: string, meta: Record<string, unknown>, ts: number, turn = 1) =>
    row(sessionId, "audit", { kind, version: 1, phase, turn, configSha256: cfg, ...meta }, ts, { turn });
  const start = (s: string, kind: string, checkId: string, callId: string, ts: number, extra: Record<string, unknown> = {}) =>
    check(s, kind, "check-start", { checkId, callId, toolName: "bash", argumentsSha256: args, ...extra }, ts);
  const result = (s: string, kind: string, checkId: string, callId: string, status: string, ts: number, extra: Record<string, unknown> = {}) =>
    check(s, kind, "check-result", { checkId, callId, status, exitCode: status === "passed" ? 0 : status === "failed" ? 1 : null, timedOut: false,
      reason: status === "passed" ? null : status === "failed" ? "nonzero-exit" : "execution-unavailable", toolOutcome: status === "passed" ? "OK" : "ERROR", ...extra }, ts);

  it("each check kind the code writes opens run_check <checkId> under its turn, closed by its result with that status; only ids, digests and counts", () => {
    const folder = new NativeSpanFolder();
    const { spans } = feed(folder, [
      row("k1", "session/open", { agentId: "agent-k" }, 1_000),
      row("k1", "turn/start", { turn: 1 }, 1_010, { turn: 1 }),
      start("k1", "native-verify-baseline", "lint", "validation-b", 1_020),
      result("k1", "native-verify-baseline", "lint", "validation-b", "failed", 1_030),
      start("k1", "native-validation", "lint", "validation-v", 1_100, { round: 1 }),
      result("k1", "native-validation", "lint", "validation-v", "passed", 1_350, { round: 1 }),
      start("k1", "native-goal-check", "tests", "validation-g", 1_400),
      result("k1", "native-goal-check", "tests", "validation-g", "unavailable", 1_410),
      row("k1", "turn/end", { turn: 1, reason: "complete" }, 1_500, { turn: 1 }),
      row("k1", "session/close", {}, 1_600)
    ]);
    const turn = spans.find((span) => span.name === "turn 1")!;
    const checks = spans.filter((span) => span.name.startsWith("run_check "));
    expect(checks.map((span) => [span.name, attr(span, "amc.check.kind")?.stringValue, span.status])).toEqual([
      ["run_check lint", "native-verify-baseline", { code: 2, message: "check failed" }],
      ["run_check lint", "native-validation", { code: 1 }],
      ["run_check tests", "native-goal-check", { code: 0 }]
    ]);
    for (const span of checks) { expect(span.parentSpanId).toBe(turn.spanId); expect(span.traceId).toBe(traceIdFor("k1")); }
    const passed = checks[1]!;
    expect(passed.startTimeUnixNano).toBe(String(1_100n * 1_000_000n));
    expect(passed.endTimeUnixNano).toBe(String(1_350n * 1_000_000n));
    expect(Object.fromEntries(passed.attributes.map((a) => [a.key, Object.values(a.value)[0]]))).toEqual({
      "amc.check.id": "lint", "amc.check.call_id": "validation-v", "amc.check.kind": "native-validation", "amc.check.round": 1,
      "amc.check.config_sha256": cfg, "amc.check.args_sha256": args, "amc.turn": 1,
      "amc.check.status": "passed", "amc.check.exit_code": 0, "amc.check.timed_out": false, "amc.check.duration_ms": 250 });
    expect(attr(checks[0]!, "amc.check.reason")).toEqual({ stringValue: "nonzero-exit" });
    expect(attr(checks[2]!, "amc.check.status")).toEqual({ stringValue: "unavailable" });
    expect(folder.size()).toBe(0);
  });

  it("a result with no start is ignored; a start with no result closes at its turn's end as unknown; other audit kinds and phases fold nothing", () => {
    const folder = new NativeSpanFolder();
    const { spans } = feed(folder, [
      row("k2", "session/open", { agentId: "agent-k" }, 2_000),
      row("k2", "turn/start", { turn: 1 }, 2_010, { turn: 1 }),
      result("k2", "native-validation", "orphan", "validation-x", "passed", 2_020),
      check("k2", "native-validation", "requested", { checks: [{ id: "lint", title: "Lint" }] }, 2_030),
      check("k2", "native-verify-on-stop", "round-start", { round: 1 }, 2_035),
      check("k2", "native-validation-repair", "check-start", { checkId: "repair", callId: "validation-r" }, 2_036),
      start("k2", "native-validation", "lint", "validation-y", 2_040),
      row("k2", "turn/start", { turn: 2 }, 2_050, { turn: 2 }),
      row("k2", "turn/end", { turn: 2, reason: "complete" }, 2_060, { turn: 2 }),
      row("k2", "turn/end", { turn: 1, reason: "complete" }, 2_100, { turn: 1 }),
      row("k2", "session/close", {}, 2_200)
    ]);
    const checks = spans.filter((span) => span.name.startsWith("run_check "));
    expect(checks.map((span) => span.name)).toEqual(["run_check lint"]);
    expect(checks[0]!.status).toEqual({ code: 0 });
    expect(attr(checks[0]!, "amc.check.status")).toEqual({ stringValue: "unknown" });
    expect(checks[0]!.endTimeUnixNano).toBe(String(2_100n * 1_000_000n));
    expect(attr(checks[0]!, "amc.span.unterminated")).toBeUndefined();
  });

  it("a start still open at release is unterminated; open checks count in size() and drain()", () => {
    const folder = new NativeSpanFolder();
    feed(folder, [row("k3", "session/open", { agentId: "agent-k" }, 1), start("k3", "native-validation", "lint", "validation-z", 2)]);
    expect(folder.size()).toBe(2);
    const drained = folder.drain(10);
    expect(drained.spans.map((span) => span.name).sort()).toEqual(["invoke_agent agent-k", "run_check lint"]);
    const released = feed(new NativeSpanFolder(), [row("k4", "session/open", { agentId: "agent-k" }, 1), start("k4", "native-validation", "lint", "validation-w", 2),
      row("k4", "session/release", { reason: "handoff" }, 3)]).spans.find((span) => span.name === "run_check lint")!;
    expect(attr(released, "amc.span.unterminated")).toEqual({ boolValue: true });
  });

  it("status table: failed, timed out and denied are ERROR; passed is OK; any other unavailable is UNSET", () => {
    const rows = [row("k7", "session/open", { agentId: "agent-k" }, 1), row("k7", "turn/start", { turn: 1 }, 2, { turn: 1 })];
    const cases: Array<[string, Record<string, unknown>, unknown]> = [
      ["failed", { status: "failed", reason: "nonzero-exit" }, { code: 2, message: "check failed" }],
      ["timed-out", { status: "unavailable", timedOut: true, reason: "deadline-exceeded" }, { code: 2, message: "check timed out" }],
      ["denied", { status: "unavailable", reason: "execution-denied" }, { code: 2, message: "check denied" }],
      ["passed", { status: "passed", reason: null }, { code: 1 }],
      ["cancelled", { status: "unavailable", reason: "cancelled" }, { code: 0 }],
      ["unknown-exit", { status: "unavailable", reason: "execution-unavailable" }, { code: 0 }]];
    cases.forEach(([id, extra], index) => rows.push(start("k7", "native-validation", id, `validation-${id}`, 10 + index * 2), result("k7", "native-validation", id, `validation-${id}`, "unavailable", 11 + index * 2, extra)));
    const spans = feed(new NativeSpanFolder(), rows).spans;
    for (const [id, , status] of cases) expect(spans.find((span) => span.name === `run_check ${id}`)!.status, id).toEqual(status);
  });

  it("a check started outside any open turn hangs under the session segment", () => {
    const { spans } = feed(new NativeSpanFolder(), [row("k8", "session/open", { agentId: "agent-k" }, 1), start("k8", "native-goal-check", "tests", "validation-s", 2, {}),
      result("k8", "native-goal-check", "tests", "validation-s", "passed", 3), row("k8", "session/close", {}, 4)]);
    expect(spans.find((span) => span.name === "run_check tests")!.parentSpanId).toBe(spans.find((span) => span.name === "invoke_agent agent-k")!.spanId);
  });

  it("a check skipped for an earlier layer writes no check rows, so it has no span; the finished row folds nothing", () => {
    const { spans } = feed(new NativeSpanFolder(), [
      row("k5", "session/open", { agentId: "agent-k" }, 1),
      row("k5", "turn/start", { turn: 1 }, 2, { turn: 1 }),
      start("k5", "native-validation", "types", "validation-1", 3),
      result("k5", "native-validation", "types", "validation-1", "failed", 4),
      check("k5", "native-validation", "finished", { status: "failed", checks: [
        { id: "types", status: "failed" }, { id: "e2e", status: "unavailable", reason: "earlier-layer-failed" }] }, 5),
      row("k5", "turn/end", { turn: 1, reason: "complete" }, 6, { turn: 1 })
    ]);
    expect(spans.filter((span) => span.name.startsWith("run_check ")).map((span) => span.name)).toEqual(["run_check types"]);
  });

  it("re-folding a session with check rows changes no existing span: the list minus run_check equals the fold without the check rows", () => {
    const rows = [
      row("k6", "session/open", { agentId: "agent-k" }, 1_000),
      row("k6", "turn/start", { turn: 1 }, 1_010, { turn: 1 }),
      row("k6", "tool/call", { toolCallId: "c1", toolName: "fs.edit", argsSha256: "a".repeat(64) }, 1_020, { turn: 1 }),
      row("k6", "tool/result", { toolCallId: "c1", outcome: "OK" }, 1_030, { turn: 1 }),
      start("k6", "native-validation", "lint", "validation-a", 1_040),
      result("k6", "native-validation", "lint", "validation-a", "failed", 1_050),
      start("k6", "native-validation", "lint", "validation-b", 1_060),
      row("k6", "turn/end", { turn: 1, reason: "complete" }, 1_100, { turn: 1 }),
      row("k6", "session/close", {}, 1_200)
    ];
    const withChecks = feed(new NativeSpanFolder(), rows).spans;
    const without = feed(new NativeSpanFolder(), rows.filter((r) => r.event_type !== "audit")).spans;
    expect(withChecks.filter((span) => span.name.startsWith("run_check ")).length).toBe(2);
    expect(withChecks.filter((span) => !span.name.startsWith("run_check "))).toEqual(without);
  });
});
