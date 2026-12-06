/**
 * `amc trace query <name>` (HL-16): four fixed questions over native session rows, read through the verified reader
 * `amc usage` uses. No free-form filter and no SQL: a store that fails verification gives no numbers. Every bucket
 * carries its n, and "not recorded" is its own bucket, never folded into zero.
 */
import { budgetSessionAgent } from "../budgets/nativeBudgetUsage.js";
import { parseRequestHeaderMeta } from "../session/requestHeaderMeta.js";
import { extractEnvelope } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";
import { oneLineText } from "../utils/terminalEscape.js";
import { CHECK_KINDS } from "./nativeSessionSpans.js";
import { carriesCaseExecution, readVerifiedNativeRows, type UsageReport } from "./usageReport.js";

export const TRACE_QUERY_NAMES = ["tool-errors-by-model", "denials-by-guard", "repeat-calls-by-tool", "edit-refusals-by-kind"] as const;
export type TraceQueryName = typeof TRACE_QUERY_NAMES[number];
export const isTraceQueryName = (name: string): name is TraceQueryName => (TRACE_QUERY_NAMES as readonly string[]).includes(name);

const DEFINITIONS: Readonly<Record<TraceQueryName, string>> = {
  "tool-errors-by-model": "Failed tool calls (TOOL_CALL_FAILED) over all settled tool calls (allowed, denied or failed), by the provider and model on the request header of the same session, turn and step (the header a response answered, when the step has more than one). A call with no such header, or with no recorded turn and step, is counted under not recorded. Calls a check run made are not counted.",
  "denials-by-guard": "Denied tool calls (TOOL_CALL_DENIED) by the guard and stage that denied them. The rule id is not a field of the row, so it is not reported. A denial with no guard name is counted under not recorded. Calls a check run made are counted here.",
  "repeat-calls-by-tool": "Settled tool calls by tool; a repeat is a call with the same tool name and arguments digest (argsSha256) as an earlier failed call (TOOL_CALL_FAILED) in the same session, including one before the window. This is AMC's definition of a retry. A call whose arguments digest is not on a tool/call row is counted under not recorded. Calls a check run made are not counted.",
  "edit-refusals-by-kind": "Tool calls refused with an edit refusal kind (editRefusal), by kind. A failed fs.edit call with no kind is counted under not recorded."
};

/** The definitions as `--help` prints them. */
export function traceQueryHelp(): string {
  return ["", "Queries:", ...TRACE_QUERY_NAMES.map((name) => `  ${name}: ${DEFINITIONS[name]}`)].join("\n");
}

/** `key` is the name as printed: escaped and cut to NAME_MAX characters; `truncated` marks a cut name. */
interface QueryBucket { readonly key: string; readonly n: number; readonly matched: number | null; readonly truncated?: true }

/** Longest name from a row that is printed, before escaping. */
const NAME_MAX = 256;
/** `oneLineText` leaves U+2028 and U+2029 as they are (JSON.stringify does not escape them); they break a line, so escape them here. */
const LINE_SEPARATORS = /[\u2028\u2029]/g;
function shownName(raw: string): { readonly text: string; readonly truncated: boolean } {
  return { text: oneLineText(raw, NAME_MAX).replace(LINE_SEPARATORS, (c) => `\\u${c.charCodeAt(0).toString(16)}`), truncated: raw.length > NAME_MAX };
}

export interface TraceQueryResult {
  readonly schema: "amc.trace-query/v1";
  readonly query: TraceQueryName;
  readonly definition: string;
  readonly window: { readonly since: number; readonly until: number };
  readonly agentId: string | null;
  readonly verification: UsageReport["verification"];
  readonly buckets: readonly QueryBucket[];
  readonly notRecorded: QueryBucket;
  /** Settled tool calls in the window and agent filter left out as case executions; zero with `includeEval`. */
  readonly excluded: { readonly calls: number; readonly reason: "case-execution" };
}

interface QueryOptions { readonly since: number; readonly until: number; readonly agentId?: string; readonly includeEval?: boolean }
interface ToolCall { readonly row: EvidenceEvent; readonly meta: Record<string, unknown>; readonly failed: boolean; readonly denied: boolean; readonly inWindow: boolean }

const NOT_RECORDED = "not recorded";
const TOOL_AUDIT_TYPES = new Set(["TOOL_CALL_ALLOWED", "TOOL_CALL_DENIED", "TOOL_CALL_FAILED"]);
const metaOf = (row: EvidenceEvent): Record<string, unknown> => {
  try { const parsed: unknown = JSON.parse(row.meta_json); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; } catch { return {}; }
};
const text = (value: unknown): string | null => typeof value === "string" && value.length > 0 ? value : null;
const at = (...parts: readonly unknown[]): string => parts.map(String).join("\u0000");

/**
 * What every query reads: the settled tool calls of the agent's sessions (each marked in or out of the window, so a
 * repeat can see a failure from before the window), plus the joins they need.
 */
function collect(rows: readonly EvidenceEvent[], options: QueryOptions) {
  const owners = new Map<string, string>();
  for (const row of rows) if (row.event_type === "session/open") owners.set(row.session_id, budgetSessionAgent(rows, row.session_id));
  // A step's model is the one on the header a response answered (a retried request leaves an unanswered header first).
  const answered = new Set(rows.filter((row) => row.event_type === "request/response").map((row) => metaOf(row).headerEventId));
  const checkCalls = new Set<string>(), args = new Map<string, string>(), models = new Map<string, { model: string; answered: boolean }>();
  const all: ToolCall[] = [];
  let excluded = 0;
  for (const row of rows) {
    const meta = metaOf(row);
    if (row.event_type === "audit" && CHECK_KINDS.has(String(meta.kind)) && meta.phase === "check-start") checkCalls.add(at(row.session_id, meta.callId));
    if (row.event_type === "tool/call" && text(meta.argsSha256) !== null) args.set(at(row.session_id, meta.toolCallId), String(meta.argsSha256));
    if (row.event_type === "request/header") {
      const envelope = extractEnvelope(row.meta_json), header = parseRequestHeaderMeta(row.meta_json);
      const key = at(row.session_id, envelope?.turn, envelope?.step);
      const entry = { model: header ? `${header.providerId}/${header.model}` : "(invalid header)", answered: answered.has(row.id) };
      if (!models.has(key) || (entry.answered && !models.get(key)!.answered)) models.set(key, entry);
    }
    if (row.event_type !== "audit" || !TOOL_AUDIT_TYPES.has(String(meta.auditType))) continue;
    const agent = owners.get(row.session_id);
    if (agent === undefined || (options.agentId !== undefined && agent !== options.agentId)) continue;
    const inWindow = row.ts >= options.since && row.ts <= options.until;
    if (options.includeEval !== true && carriesCaseExecution(row)) { if (inWindow) excluded += 1; continue; }
    all.push({ row, meta, failed: meta.auditType === "TOOL_CALL_FAILED", denied: meta.auditType === "TOOL_CALL_DENIED", inWindow });
  }
  const allModelCalls = all.filter((call) => !checkCalls.has(at(call.row.session_id, call.meta.callId)));
  return { calls: all.filter((call) => call.inWindow), modelCalls: allModelCalls.filter((call) => call.inWindow), allModelCalls, args, models, excluded };
}

class Tally {
  private readonly buckets = new Map<string, { n: number; matched: number }>();
  add(key: string, matched: boolean): void {
    const bucket = this.buckets.get(key) ?? { n: 0, matched: 0 };
    this.buckets.set(key, { n: bucket.n + 1, matched: bucket.matched + (matched ? 1 : 0) });
  }
  read(withMatched: boolean): { buckets: QueryBucket[]; notRecorded: QueryBucket } {
    const as = (key: string, value = { n: 0, matched: 0 }): QueryBucket => ({ key, n: value.n, matched: withMatched ? value.matched : null });
    const named = [...this.buckets.entries()].filter(([key]) => key !== NOT_RECORDED).sort(([a], [b]) => a.localeCompare(b));
    return { buckets: named.map(([key, value]) => as(key, value)), notRecorded: as(NOT_RECORDED, this.buckets.get(NOT_RECORDED)) };
  }
}

/** Pure fold over already-verified rows; `runTraceQuery` reads and verifies them first. */
export function foldTraceQuery(name: TraceQueryName, rows: readonly EvidenceEvent[], options: QueryOptions, verification: UsageReport["verification"]): TraceQueryResult {
  const { calls, modelCalls, allModelCalls, args, models, excluded } = collect(rows, options);
  // Named buckets live in their own map key space; the not-recorded bucket uses a key no row value can reach.
  const tally = new Tally();
  // A named bucket's key holds its raw name parts; they are escaped only when the result is built.
  const named = (...parts: readonly string[]): string => `=${JSON.stringify(parts)}`;
  if (name === "tool-errors-by-model") {
    for (const call of modelCalls) {
      const step = call.meta.ownerStep as { turn?: unknown; step?: unknown } | undefined;
      const model = typeof step?.turn === "number" && typeof step.step === "number" ? models.get(at(call.row.session_id, step.turn, step.step))?.model : undefined;
      tally.add(model === undefined ? NOT_RECORDED : named(model), call.failed);
    }
  } else if (name === "denials-by-guard") {
    for (const call of calls.filter((entry) => entry.denied)) {
      const guard = text(call.meta.denialGuard);
      tally.add(guard === null ? NOT_RECORDED : named(guard, text(call.meta.denialStage) ?? NOT_RECORDED), false);
    }
  } else if (name === "repeat-calls-by-tool") {
    const failedBefore = new Set<string>();
    for (const call of allModelCalls) {
      const digest = args.get(at(call.row.session_id, call.meta.callId));
      const tool = String(call.meta.toolName);
      if (digest === undefined) { if (call.inWindow) tally.add(NOT_RECORDED, false); continue; }
      const key = at(call.row.session_id, tool, digest);
      if (call.inWindow) tally.add(named(tool), failedBefore.has(key));
      if (call.failed) failedBefore.add(key);
    }
  } else {
    for (const call of calls) {
      const kind = text(call.meta.editRefusal);
      if (kind !== null) tally.add(named(kind), false);
      else if (call.failed && call.meta.toolName === "fs.edit") tally.add(NOT_RECORDED, false);
    }
  }
  const { buckets, notRecorded } = tally.read(name === "tool-errors-by-model" || name === "repeat-calls-by-tool");
  return { schema: "amc.trace-query/v1", query: name, definition: DEFINITIONS[name], window: { since: options.since, until: options.until }, agentId: options.agentId ?? null,
    verification, buckets: buckets.map((bucket) => ({ ...bucket, ...displayKey(name, JSON.parse(bucket.key.slice(1)) as string[]) })),
    notRecorded: name === "repeat-calls-by-tool" ? { ...notRecorded, matched: null } : notRecorded, excluded: { calls: excluded, reason: "case-execution" } };
}

function displayKey(name: TraceQueryName, parts: readonly string[]): { key: string; truncated?: true } {
  const shown = parts.map(shownName);
  const key = name === "denials-by-guard" ? `${shown[0]!.text} (stage ${shown[1]!.text})` : shown[0]!.text;
  return shown.some((part) => part.truncated) ? { key, truncated: true } : { key };
}

/** Read every native row through the verified reader (fails closed with `BudgetEvidenceIntegrityError`), then fold. */
export function runTraceQuery(options: QueryOptions & { readonly workspace: string; readonly name: TraceQueryName; readonly expectedMonitorFingerprint?: string }): TraceQueryResult {
  const { rows, verification } = readVerifiedNativeRows(options.workspace, options.expectedMonitorFingerprint);
  return foldTraceQuery(options.name, rows, options, verification);
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const share = (bucket: QueryBucket): string => bucket.matched === null || bucket.n === 0 ? "" : ` (${(100 * bucket.matched / bucket.n).toFixed(1)}%)`;

function phrase(name: TraceQueryName, bucket: QueryBucket, notRecorded: boolean): string {
  if (name === "tool-errors-by-model") return `${bucket.matched ?? 0} failed of ${plural(bucket.n, "settled call")}${share(bucket)}`;
  if (name === "repeat-calls-by-tool") return notRecorded ? `${plural(bucket.n, "settled call")} with no arguments digest` : `${plural(bucket.matched ?? 0, "repeat")} of ${plural(bucket.n, "settled call")}${share(bucket)}`;
  if (name === "denials-by-guard") return plural(bucket.n, "denial");
  return notRecorded ? `${plural(bucket.n, "failed edit")} with no kind` : plural(bucket.n, "refusal");
}

export function renderTraceQuery(result: TraceQueryResult): string {
  const lines = [`Trace query ${result.query} from ${new Date(result.window.since).toISOString()} to ${new Date(result.window.until).toISOString()}`
    + `${result.agentId === null ? "" : ` for agent ${oneLineText(result.agentId)}`} (${result.verification})`, `  ${result.definition}`];
  if (result.buckets.length === 0) lines.push("  no named bucket in this window");
  for (const bucket of result.buckets) lines.push(`  ${bucket.key}${bucket.truncated ? " (name cut)" : ""}: ${phrase(result.query, bucket, false)}`);
  lines.push(`  ${NOT_RECORDED}: ${phrase(result.query, result.notRecorded, true)}`);
  const left = result.excluded.calls;
  if (left > 0) lines.push(`  Left out ${plural(left, "tool call")} from case-execution sessions (eval suite attempts, judge sessions, the evolve editor and experiment trials; their rows carry caseExecution); --include-eval counts ${left === 1 ? "it" : "them"}.`);
  return lines.join("\n");
}
