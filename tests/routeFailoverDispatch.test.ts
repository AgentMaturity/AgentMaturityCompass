/**
 * HP-09 review fixes at the RouteFailover seam (the composed-loop behaviour is in routeFailover.test.ts): which refusals
 * pass over a fallback that has sent nothing, which end the step, the outage record, and the run-limit check before a
 * move. The session is a small in-memory row list; the residency check runs for real against a fresh workspace.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { initWorkspace } from "../src/workspace.js";
import { RouteFailover, type FailoverContext, type RouteAttempt } from "../src/agent/routeFailover.js";
import type { LoopRoute } from "../src/agent/stepRunner.js";
import { DataFlowRefused } from "../src/dataflow/purposePolicy.js";
import { LlmCapabilityError } from "../src/llm/adapter/providerCapabilities.js";
import { LlmError } from "../src/llm/llmFailure.js";
import { RequestEncodingError } from "../src/llm/request/requestSpec.js";
import type { SettledStream } from "../src/llm/adapter/streamRecorder.js";
import type { SessionService } from "../src/session/sessionService.js";
import type { EvidenceEvent } from "../src/types.js";

const route = (providerId: string): LoopRoute => ({ providerId, model: "m", params: { max_tokens: 8 } });
let workspace: string;
beforeAll(() => { workspace = realpathSync(mkdtempSync(join(tmpdir(), "amc-hp09-seam-"))); initWorkspace({ workspacePath: workspace, agentId: "default", trustBoundaryMode: "isolated" }); });
afterAll(() => { rmSync(workspace, { recursive: true, force: true }); });

function harness(behaviour: Record<string, (rows: EvidenceEvent[], n: number) => unknown>, beforeMove?: () => boolean) {
  const rows: EvidenceEvent[] = [];
  let id = 0;
  const push = (event_type: string, meta: Record<string, unknown>): string => {
    const row = { id: `r${(id += 1)}`, session_id: "s", event_type, meta_json: JSON.stringify(meta) } as EvidenceEvent;
    rows.push(row);
    return row.id;
  };
  const session = { workspace, readEvents: () => rows,
    recordProjectedEvidence: (row: { meta: Record<string, unknown> }) => ({ eventId: push("audit", row.meta) }) } as unknown as SessionService;
  const notes: string[] = [], words: string[] = [];
  const calls = new Map<string, number>();
  const attempt: RouteAttempt = async (target, handOver) => {
    const n = (calls.get(target.providerId) ?? 0) + 1;
    calls.set(target.providerId, n);
    const result = behaviour[target.providerId]!(rows, n);
    if (result === "503") {
      push("step/start", {});
      const header = push("request/header", { providerId: target.providerId, model: target.model });
      const failure = push("request/failure", { outcome: "failed", headerEventId: header, httpStatus: 503, blocks: [], failure: { code: "SERVER" } });
      push("loop/retry", { decision: "give-up", outcomeEventId: failure });
      handOver({ outcomeEventId: failure, headerEventId: header });
      throw new LlmError("unavailable", "SERVER", { status: 503 });
    }
    if (result instanceof Error) throw result;
    if (result === "sent-then-refused") { push("request/header", { providerId: target.providerId, model: target.model }); throw new RequestEncodingError("refused after a request was sent"); }
    push("request/header", { providerId: target.providerId, model: target.model });
    return { outcomeEventId: "ok", failure: null, assembly: {} } as unknown as SettledStream;
  };
  const ctx: FailoverContext = { session, turn: 1, step: 1, signal: new AbortController().signal,
    llm: { prepare: () => { throw new Error("unused"); }, pin: input => ({ ...input, baseUrl: `http://${input.providerId}.invalid`,
      adapter: { envelope: () => ({ url: `http://${input.providerId}.invalid/v1` }) } }) as never },
    notify: notification => { if (notification.kind === "route-failover") words.push(notification.words); },
    noteFinalFailure: outcome => { notes.push(outcome); }, ...(beforeMove === undefined ? {} : { beforeMove }) };
  const failover = new RouteFailover(route("a"), [route("b"), route("c")]);
  const audits = () => rows.filter(row => row.event_type === "audit").map(row => JSON.parse(row.meta_json) as Record<string, unknown>);
  return { run: () => failover.dispatch(route("a"), attempt, ctx), audits, notes, words, failover };
}

describe("RouteFailover after a move", () => {
  for (const [name, refusal, reason] of [["data flow", new DataFlowRefused("baa_required"), "data-flow"],
    ["capability", new LlmCapabilityError("image-input", "unsupported"), "capability"],
    ["history replay", new RequestEncodingError("cannot carry these ids"), "history-replay"]] as const) {
    it(`passes over a fallback its ${name} admission refuses before any header, with a skip row, and uses the next (review M2)`, async () => {
      // MUTATION: return null for this class in preHeaderRefusal and the step ends at b.
      const h = harness({ a: () => "503", b: () => refusal, c: () => "ok" });
      await h.run();
      expect(h.audits().map(meta => [meta.decision, (meta.to as { providerId?: string } | undefined)?.providerId ?? meta.reason])).toEqual([["switch", "b"], ["skip", reason], ["switch", "c"]]);
      expect(h.failover.current(route("a")).providerId).toBe("c");
    });
  }

  it("ends the step, recording the outage once, on a refusal that is not a pass-over (audit failure) (review L2)", async () => {
    const h = harness({ a: () => "503", b: () => new DataFlowRefused("audit_failed"), c: () => "ok" });
    await expect(h.run()).rejects.toThrow(/audit_failed/);
    expect(h.notes).toHaveLength(1);
    expect(h.audits().map(meta => meta.decision)).toEqual(["switch"]);
  });

  it("does not pass over a route that already sent a request since the move (review M2, the 'nothing sent since the move' guard)", async () => {
    // b sends a request after the move, then a later attempt of the same step is refused before its header: that is the
    // session's route refusing, not a pass-over. MUTATION: drop the sentSince check and b is skipped and c used.
    const h = harness({ a: () => "503", b: () => "sent-then-refused", c: () => "ok" });
    await expect(h.run()).rejects.toThrow(/refused after a request was sent/);
    expect(h.audits().map(meta => meta.decision)).toEqual(["switch"]);
  });

  it("does not move when the run's limits refuse it, and records the outage (review L6)", async () => {
    const h = harness({ a: () => "503", b: () => "ok", c: () => "ok" }, () => false);
    await expect(h.run()).rejects.toThrow(/unavailable/);
    expect(h.audits()).toEqual([]);
    expect(h.notes).toHaveLength(1);
  });

  it("gives a child the route in use as data, never the list (review L1)", async () => {
    const h = harness({ a: () => "503", b: () => "ok", c: () => "ok" });
    const view = h.failover.view(route("a"));
    expect({ ...view }).toEqual(route("a"));
    await h.run();
    expect({ ...view }).toEqual(route("b"));
    expect(Object.hasOwn(h.failover.current(route("a")), "failover")).toBe(false);
  });

  it("starts a resumed session on the route its last switch row moved it to, and refuses one moved outside the list", () => {
    const moved = [{ id: "x", session_id: "s", event_type: "audit", meta_json: JSON.stringify({ auditType: "NATIVE_ROUTE_FAILOVER", decision: "switch", to: { providerId: "c", model: "m" } }) }] as EvidenceEvent[];
    expect(new RouteFailover(route("a"), [route("b"), route("c")], moved).current(route("a")).providerId).toBe("c");
    expect(() => new RouteFailover(route("a"), [route("b")], moved)).toThrow(/not on this run's signed route list/);
  });
});

describe("validation repair and the route list (review M5)", () => {
  it("repair sends on the session's route in use, with no list, so it never moves and writes no skip rows", async () => {
    const { NativeValidationRepair } = await import("../src/agent/nativeValidationRepair.js");
    const session = { workspace, recordProjectedEvidence: () => ({ eventId: "x" }), readEvents: () => [] } as unknown as SessionService;
    const repair = new NativeValidationRepair(session, { configSha256: "c" } as never, { allowedEditPaths: [] } as never, new AbortController().signal, 1);
    const failover = new RouteFailover(route("a"), [route("b")]);
    const init = { route: { ...route("a"), failover }, tools: { schemas: () => [], execute: async () => { throw new Error("unused"); } }, config: {},
      llm: { prepare: () => { throw new Error("unused"); } } } as never;
    // MUTATION: drop `route:` from NativeValidationRepair.stepInit and the repair init keeps the list (and can move).
    const repaired = repair.stepInit(init);
    expect(repaired.route).toEqual(route("a"));
    expect(Object.hasOwn(repaired.route, "failover")).toBe(false);
  });
});
