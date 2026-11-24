/**
 * HP-36: where an attempt's time went, read from its signed session rows only, never from a clock the runner kept.
 *
 * - wall: each turn from its `turn/start` row to its `turn/end` row, paired by turn number.
 * - model: the sum of `durationMs` on the one settlement (`request/response` or `request/failure`) of each request.
 * - tool: per step, from the step's last request settlement to its last `tool/result`, minus the approval waits for that
 *   step's tool calls. Tool calls are recorded while the model streams, so a call row's own time would count stream time
 *   twice; measuring the step's tool phase also counts parallel calls once.
 * - approval wait: each `approval/request` row to its `approval/answer` row. Reported, never scored.
 *
 * The agent under test influences these rows, so anything that does not add up gives `null` (unknown), never 0, never a
 * clamp and never an estimate (HP-36 review): no turn at all (an absent attempt is not a zero-time one), a turn without
 * one start and one end or ending before it starts, a request without exactly one settlement, a repeated id, a result
 * with no call, a call with no result, an unknown tool outcome, an approval without exactly one answer, an answer before
 * its question, a wait outside its step's tool phase or overlapping another, an unreadable row.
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
interface Wait { readonly toolCallId: string | null; readonly from: number; readonly to: number }

const SETTLEMENTS = new Set(["request/response", "request/failure"]);
const stepKey = (meta: Meta): string => `${String(meta.turn ?? "")}:${String(meta.step ?? "")}`;
const str = (value: unknown): string | null => typeof value === "string" ? value : null;
const ofType = (rows: readonly Row[], type: string): Row[] => rows.filter((r) => r.row.event_type === type);
const finite = (value: number): number | null => Number.isFinite(value) && value >= 0 ? value : null;

/** One row per key, or null when a key is missing or repeats. */
function uniqueBy(rows: readonly Row[], key: (r: Row) => string | null): Map<string, Row> | null {
  const out = new Map<string, Row>();
  for (const r of rows) {
    const k = key(r);
    if (k === null || out.has(k)) return null;
    out.set(k, r);
  }
  return out;
}

function wallTime(rows: readonly Row[]): number | null {
  const starts = uniqueBy(ofType(rows, "turn/start"), (r) => String(r.meta.turn ?? ""));
  const ends = uniqueBy(ofType(rows, "turn/end"), (r) => String(r.meta.turn ?? ""));
  if (starts === null || ends === null || starts.size === 0 || starts.size !== ends.size) return null;
  // HP-36 third review: turns in order and each starting at or after the previous one ended; a clock that went back
  // between turns makes the wall time unknown, never a sum of overlapping spans.
  let total = 0, previousEnd = -Infinity;
  for (const [turn, start] of [...starts].sort((a, b) => Number(a[0]) - Number(b[0]))) {
    const end = ends.get(turn);
    const span = end === undefined || start.row.ts < previousEnd ? null : finite(end.row.ts - start.row.ts);
    if (span === null) return null;
    total += span;
    previousEnd = end!.row.ts;
  }
  return total;
}

function modelTime(rows: readonly Row[]): number | null {
  const headers = uniqueBy(ofType(rows, "request/header"), (r) => r.row.id);
  const settled = uniqueBy(rows.filter((r) => SETTLEMENTS.has(r.row.event_type)), (r) => str(r.meta.headerEventId));
  if (headers === null || settled === null || headers.size !== settled.size || [...settled.keys()].some((id) => !headers.has(id))) return null;
  let total = 0;
  for (const r of settled.values()) {
    const ms = typeof r.meta.durationMs === "number" ? finite(r.meta.durationMs) : null;
    if (ms === null) return null;
    total += ms;
  }
  return total;
}

/** Every approval with exactly one answer at or after its question; null otherwise. */
function approvalWaits(rows: readonly Row[]): Wait[] | null {
  const requests = uniqueBy(ofType(rows, "approval/request"), (r) => str(r.meta.approvalId));
  const answers = uniqueBy(ofType(rows, "approval/answer"), (r) => str(r.meta.approvalId));
  if (requests === null || answers === null || requests.size !== answers.size) return null;
  const waits: Wait[] = [];
  for (const [id, request] of requests) {
    const answer = answers.get(id);
    if (answer === undefined || finite(answer.row.ts - request.row.ts) === null) return null;
    waits.push({ toolCallId: str(request.meta.toolCallId), from: request.row.ts, to: answer.row.ts });
  }
  // Waits overlapping anywhere in the attempt (across steps and turns too) do not add up: no wait figure at all.
  const sorted = [...waits].sort((a, b) => a.from - b.from);
  return sorted.some((wait, index) => index > 0 && wait.from < sorted[index - 1]!.to) ? null : waits;
}

/** One step's tool phase minus its waits, or null when the waits are not all inside it and disjoint. */
function stepToolTime(start: number, end: number, waits: readonly Wait[]): number | null {
  const phase = finite(end - start);
  if (phase === null) return null;
  const sorted = [...waits].sort((a, b) => a.from - b.from);
  let waited = 0, last = start;
  for (const wait of sorted) {
    if (wait.from < last || wait.to > end) return null; // overlapping, or outside the phase it is meant to be taken from
    waited += wait.to - wait.from;
    last = wait.to;
  }
  return phase - waited;
}

function toolTime(rows: readonly Row[], waits: readonly Wait[] | null): number | null {
  const calls = uniqueBy(ofType(rows, "tool/call"), (r) => str(r.meta.toolCallId));
  const results = uniqueBy(ofType(rows, "tool/result"), (r) => str(r.meta.toolCallId));
  if (waits === null || calls === null || results === null || results.size !== calls.size) return null;
  if ([...results.values()].some((r) => !calls.has(str(r.meta.toolCallId)!) || r.meta.outcome === "TOOL_OUTCOME_UNKNOWN")) return null;
  if (waits.some((wait) => wait.toolCallId === null || !calls.has(wait.toolCallId))) return null;
  let total = 0;
  for (const key of new Set([...calls.values()].map((r) => stepKey(r.meta)))) {
    const inStep = [...calls.values()].filter((r) => stepKey(r.meta) === key);
    const settlements = rows.filter((r) => SETTLEMENTS.has(r.row.event_type) && stepKey(r.meta) === key);
    if (settlements.length === 0) return null;
    const ids = new Set(inStep.map((r) => str(r.meta.toolCallId)));
    const settled = Math.max(...settlements.map((r) => r.row.ts));
    // Every result of the step after the model settled it: a result recorded before its settlement is a clock fault.
    if (inStep.some((r) => results.get(str(r.meta.toolCallId)!)!.row.ts < settled)) return null;
    const span = stepToolTime(settled, Math.max(...inStep.map((r) => results.get(str(r.meta.toolCallId)!)!.row.ts)),
      waits.filter((wait) => ids.has(wait.toolCallId)));
    if (span === null) return null;
    total += span;
  }
  return total;
}

function parsedRows(sessionRows: readonly EvidenceEvent[]): Row[] | null {
  const rows: Row[] = [];
  for (const row of sessionRows) {
    let meta: unknown;
    try { meta = JSON.parse(row.meta_json); } catch { return null; } // reported as meta-unreadable by the caller
    if (meta === null || typeof meta !== "object" || Array.isArray(meta)) return null;
    rows.push({ row, meta: meta as Meta });
  }
  return rows;
}

/** The timing of one attempt from its session rows (already verified and selected by the caller). */
export function runTimingOf(sessionRows: readonly EvidenceEvent[]): RunTiming {
  const rows = parsedRows(sessionRows);
  if (rows === null) return { wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null, unknown: ["meta-unreadable"] };
  if (!rows.some((r) => r.row.event_type === "turn/start")) return { wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null, unknown: ["no-turn"] };
  // A turn that started and never ended is an unfinished attempt: none of its figures may enter a comparison.
  if (wallTime(rows) === null) return { wallMs: null, modelMs: null, toolMs: null, approvalWaitMs: null, unknown: ["incomplete-turn"] };
  const waits = approvalWaits(rows);
  const timing = { wallMs: wallTime(rows), modelMs: modelTime(rows), toolMs: toolTime(rows, waits),
    approvalWaitMs: waits === null ? null : waits.reduce((sum, wait) => sum + (wait.to - wait.from), 0) };
  const unknown = Object.entries(timing).filter(([, value]) => value === null).map(([name]) => `${name.replace(/Ms$/, "")}-unknown`);
  return { ...timing, unknown };
}

/** A duration usable for ranking: a finite, safe, non-negative number; anything else is unknown. */
export function validDuration(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(Math.round(value)) && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Model plus tool time: the time basis ranking uses. Null when either is unknown or not a valid duration. */
export function scoredTimeMs(timing: Pick<RunTiming, "modelMs" | "toolMs">): number | null {
  const model = validDuration(timing.modelMs), tool = validDuration(timing.toolMs);
  return model === null || tool === null ? null : validDuration(model + tool);
}
