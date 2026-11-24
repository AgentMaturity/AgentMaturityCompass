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
 * A missing row makes that figure `null` (unknown), never 0 and never an estimate: a request without its settlement, a
 * tool call without its result, an approval without its answer, a turn without its end.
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

/** Each approval's wait, by the tool call it asked about; null when a request has no answer. */
function approvalWaits(rows: readonly Row[]): Map<string | null, number> | null {
  const answers = new Map(rows.filter((r) => r.row.event_type === "approval/answer").map((r) => [str(r.meta.approvalId), r.row.ts] as const));
  const waits = new Map<string | null, number>();
  for (const r of rows.filter((x) => x.row.event_type === "approval/request")) {
    const answered = answers.get(str(r.meta.approvalId));
    if (answered === undefined) return null;
    const call = str(r.meta.toolCallId);
    waits.set(call, (waits.get(call) ?? 0) + (answered - r.row.ts));
  }
  return waits;
}

function toolTime(rows: readonly Row[], waits: Map<string | null, number> | null): number | null {
  const calls = rows.filter((r) => r.row.event_type === "tool/call");
  if (waits === null) return null;
  // A wait that names no recorded call cannot be taken out of any step: the human's time would stay in tool time.
  const callIds = new Set(calls.map((r) => str(r.meta.toolCallId)));
  if ([...waits.keys()].some((id) => id === null || !callIds.has(id))) return null;
  if (calls.length === 0) return 0;
  const results = new Map(rows.filter((r) => r.row.event_type === "tool/result").map((r) => [str(r.meta.toolCallId), r] as const));
  let total = 0;
  for (const key of new Set(calls.map((r) => stepKey(r.meta)))) {
    const inStep = calls.filter((r) => stepKey(r.meta) === key);
    const ends = inStep.map((r) => results.get(str(r.meta.toolCallId))?.row.ts);
    const settlements = rows.filter((r) => (r.row.event_type === "request/response" || r.row.event_type === "request/failure") && stepKey(r.meta) === key);
    if (ends.some((ts) => ts === undefined) || settlements.length === 0) return null;
    const start = Math.max(...settlements.map((r) => r.row.ts));
    const waited = inStep.reduce((sum, r) => sum + (waits.get(str(r.meta.toolCallId)) ?? 0), 0);
    total += Math.max(0, Math.max(...(ends as number[])) - start - waited);
  }
  return total;
}

/** The timing of one attempt from its session rows (already verified and selected by the caller). */
export function runTimingOf(sessionRows: readonly EvidenceEvent[]): RunTiming {
  const rows = sessionRows.map((row) => ({ row, meta: metaOf(row) }));
  const waits = approvalWaits(rows);
  let approvalWaitMs: number | null = null;
  if (waits !== null) approvalWaitMs = [...waits.values()].reduce((sum, wait) => sum + wait, 0);
  const timing = { wallMs: wallTime(rows), modelMs: modelTime(rows), toolMs: toolTime(rows, waits), approvalWaitMs };
  const unknown = Object.entries(timing).filter(([, value]) => value === null).map(([name]) => `${name.replace(/Ms$/, "")}-unknown`);
  return { ...timing, unknown };
}

/** Model plus tool time: the time basis ranking uses. Null when either is unknown. */
export function scoredTimeMs(timing: Pick<RunTiming, "modelMs" | "toolMs">): number | null {
  return timing.modelMs === null || timing.toolMs === null ? null : timing.modelMs + timing.toolMs;
}
