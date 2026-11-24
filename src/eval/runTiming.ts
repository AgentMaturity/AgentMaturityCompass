/**
 * HP-36: where an attempt's time went, read from its signed session rows only, never from a clock the runner kept.
 *
 * - wall: each turn from its `turn/start` row to its `turn/end` row.
 * - model: the sum of `durationMs` on every `request/response` and `request/failure` row (dispatch to termination).
 * - tool: per step, from the step's last request settlement to its last `tool/result`, minus the approval waits for that
 *   step's tool calls (matched by tool call id; a wait naming no recorded call makes tool time unknown). Tool calls are recorded while the model streams, so a call row's own time would count stream time twice;
 *   measuring the step's tool phase also counts parallel calls once.
 * - approval wait: each `approval/request` row to its `approval/answer` row. Reported, never scored.
 *
 * A missing or inconsistent row makes that figure `null` (unknown), never 0, never clamped and never an estimate: a
 * request without its settlement, a tool call without its result, a repeated tool call or approval id, an approval
 * without its answer or tied to no single call, a wait longer than its step, a negative span, a turn without its end.
 */
import type { EvidenceEvent } from "../types.js";

export interface RunTiming {
  readonly wallMs: number | null;
  readonly modelMs: number | null;
  readonly toolMs: number | null;
  readonly approvalWaitMs: number | null;
  /** Why a figure is unknown, as fixed codes; empty when every figure is known. */
  readonly unknown: readonly string[];
}

type Meta = Record<string, unknown>;
interface Row { readonly row: EvidenceEvent; readonly meta: Meta }

function metaOf(row: EvidenceEvent): Meta {
  try {
    const parsed: unknown = JSON.parse(row.meta_json);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Meta : {};
  } catch {
    return {}; // an unreadable meta matches no pairing below, so the figure it would feed becomes unknown
  }
}

const stepKey = (meta: Meta): string => `${String(meta.turn ?? "")}:${String(meta.step ?? "")}`;
const str = (value: unknown): string | null => typeof value === "string" ? value : null;

function wallTime(rows: readonly Row[]): number | null {
  const starts = rows.filter((r) => r.row.event_type === "turn/start");
  const ends = rows.filter((r) => r.row.event_type === "turn/end");
  if (starts.length === 0 || starts.length !== ends.length) return null;
  let total = 0;
  for (let index = 0; index < starts.length; index += 1) total += ends[index]!.row.ts - starts[index]!.row.ts;
  return total;
}

function modelTime(rows: readonly Row[]): number | null {
  const headers = rows.filter((r) => r.row.event_type === "request/header").map((r) => r.row.id);
  const settled = rows.filter((r) => r.row.event_type === "request/response" || r.row.event_type === "request/failure");
  const settledHeaders = new Set(settled.map((r) => str(r.meta.headerEventId)));
  if (headers.some((id) => !settledHeaders.has(id))) return null;
  let total = 0;
  for (const r of settled) {
    if (typeof r.meta.durationMs !== "number" || !Number.isFinite(r.meta.durationMs) || r.meta.durationMs < 0) return null;
    total += r.meta.durationMs;
  }
  return total;
}

const finite = (value: number): number | null => Number.isFinite(value) && value >= 0 ? value : null;

/**
 * Each approval's wait, counted once per approval id. Null when a request has no answer, an approval id repeats, or a
 * wait is negative or not finite: rows the agent could influence that do not add up give unknown, never a smaller time.
 */
function approvalWaits(rows: readonly Row[]): Array<{ toolCallId: string | null; ms: number }> | null {
  const answers = new Map<string | null, number>();
  for (const r of rows.filter((x) => x.row.event_type === "approval/answer")) {
    if (answers.has(str(r.meta.approvalId))) return null;
    answers.set(str(r.meta.approvalId), r.row.ts);
  }
  const requests = rows.filter((x) => x.row.event_type === "approval/request");
  if (new Set(requests.map((r) => str(r.meta.approvalId))).size !== requests.length) return null;
  const waits: Array<{ toolCallId: string | null; ms: number }> = [];
  for (const r of requests) {
    const answered = answers.get(str(r.meta.approvalId));
    const ms = answered === undefined ? null : finite(answered - r.row.ts);
    if (ms === null) return null;
    waits.push({ toolCallId: str(r.meta.toolCallId), ms });
  }
  return waits;
}

/** Each step's approval wait. Null unless every tool call id is unique and every wait ties to exactly one call. */
function waitsByStep(calls: readonly Row[], waits: ReadonlyArray<{ toolCallId: string | null; ms: number }>): Map<string, number> | null {
  const stepOfCall = new Map<string, string>();
  for (const call of calls) {
    const id = str(call.meta.toolCallId);
    if (id === null || stepOfCall.has(id)) return null; // a repeated or missing call id could subtract one wait twice
    stepOfCall.set(id, stepKey(call.meta));
  }
  const byStep = new Map<string, number>();
  for (const wait of waits) {
    const step = wait.toolCallId === null ? undefined : stepOfCall.get(wait.toolCallId);
    if (step === undefined) return null; // a wait tied to no recorded call would stay inside tool time
    byStep.set(step, (byStep.get(step) ?? 0) + wait.ms);
  }
  return byStep;
}

function toolTime(rows: readonly Row[], waits: ReadonlyArray<{ toolCallId: string | null; ms: number }> | null): number | null {
  if (waits === null) return null;
  const calls = rows.filter((r) => r.row.event_type === "tool/call");
  const byStep = waitsByStep(calls, waits);
  if (byStep === null) return null;
  const results = new Map(rows.filter((r) => r.row.event_type === "tool/result").map((r) => [str(r.meta.toolCallId), r] as const));
  let total = 0;
  for (const key of new Set(calls.map((r) => stepKey(r.meta)))) {
    const ends = calls.filter((r) => stepKey(r.meta) === key).map((r) => results.get(str(r.meta.toolCallId))?.row.ts);
    const settlements = rows.filter((r) => (r.row.event_type === "request/response" || r.row.event_type === "request/failure") && stepKey(r.meta) === key);
    if (ends.some((ts) => ts === undefined) || settlements.length === 0) return null;
    const phase = finite(Math.max(...(ends as number[])) - Math.max(...settlements.map((r) => r.row.ts)));
    const waited = byStep.get(key) ?? 0;
    // A wait longer than the step it sits in does not add up: unknown, never clamped to a smaller time.
    if (phase === null || waited > phase) return null;
    total += phase - waited;
  }
  return total;
}

/** The timing of one attempt from its session rows (already verified and selected by the caller). */
export function runTimingOf(sessionRows: readonly EvidenceEvent[]): RunTiming {
  const rows = sessionRows.map((row) => ({ row, meta: metaOf(row) }));
  const waits = approvalWaits(rows);
  const approvalWaitMs = waits === null ? null : waits.reduce((sum, wait) => sum + wait.ms, 0);
  const timing = { wallMs: wallTime(rows), modelMs: modelTime(rows), toolMs: toolTime(rows, waits), approvalWaitMs };
  const unknown = Object.entries(timing).filter(([, value]) => value === null).map(([name]) => `${name.replace(/Ms$/, "")}-unknown`);
  return { ...timing, unknown };
}

/** Model plus tool time: the time basis ranking uses. Null when either is unknown. */
export function scoredTimeMs(timing: Pick<RunTiming, "modelMs" | "toolMs">): number | null {
  return timing.modelMs === null || timing.toolMs === null ? null : timing.modelMs + timing.toolMs;
}
