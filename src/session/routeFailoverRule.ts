/**
 * HP-09: the replay rule for a run that moved to a fallback route, and the words that explain it.
 *
 * A run pins one model route. A signed preset may list fallback routes; the running loop then moves to the next one
 * ONLY when the route in use clearly did not take the request: the connection never opened, the provider answered
 * with a 5xx error, or it kept answering 429 after the retry policy gave up. Never on a refusal (credential, quota,
 * invalid request, context window, data flow, residency, budget, content), because moving to another provider to get
 * around a refusal is exactly what the governance exists to stop. A switch is forward only: no switch back.
 *
 * The loop decides from the signed `request/failure` row with {@link failoverClassOf}, and this verifier decides from
 * the same rows with the same function, so a build that switched without a reason the rule allows is caught here:
 * - a run that declared fallbacks (a signed `NATIVE_ROUTE_PLAN` row) sends every request on the route in use;
 * - the route in use changes only through a `NATIVE_ROUTE_FAILOVER` switch row whose `from` is the route in use, whose
 *   `to` comes later in the declared list, and which cites a failure of an allowed class on `from` that the retry
 *   policy gave up on (or, for a fallback that never sent a request, the failure that led to it);
 * - each failure is cited by one switch, except along such a chain.
 */
import type { EvidenceEvent } from "../types.js";

export const ROUTE_PLAN_AUDIT = "NATIVE_ROUTE_PLAN";
export const ROUTE_FAILOVER_AUDIT = "NATIVE_ROUTE_FAILOVER";

/** The closed set of failures that allow a move to the next route. */
export const FAILOVER_CLASSES = ["connect-failed", "server-error", "rate-limited"] as const;
export type FailoverClass = (typeof FAILOVER_CLASSES)[number];

/** The closed set of reasons a fallback is passed over without being used. */
export const FAILOVER_SKIP_REASONS = ["residency", "data-flow", "capability", "history-replay", "reasoning-in-history", "route-unavailable"] as const;
export type FailoverSkipReason = (typeof FAILOVER_SKIP_REASONS)[number];

export interface RouteRef { readonly providerId: string; readonly model: string }

type Meta = Record<string, unknown>;

const CLASS_WORDS: Record<FailoverClass, string> = {
  "connect-failed": "the connection to it never opened",
  "server-error": "it answered with a server error (5xx)",
  "rate-limited": "it kept refusing for too many requests (429) after every allowed retry"
};
const SKIP_WORDS: Record<FailoverSkipReason, string> = {
  residency: "the residency check does not allow that destination",
  "data-flow": "the data-flow rules do not allow this request to go there",
  capability: "it cannot serve what this run needs",
  "history-replay": "it cannot carry this session's earlier messages and tool calls",
  "reasoning-in-history": "this session holds model reasoning that another provider cannot replay",
  "route-unavailable": "it is not available in this run"
};

/**
 * The failover class of one recorded `request/failure` meta, or null when the failure must not move the run.
 * The route produced nothing (no block), and either never opened a connection, or answered with an HTTP 5xx or 429.
 */
export function failoverClassOf(meta: Meta): FailoverClass | null {
  if (meta.outcome !== "failed" || (Array.isArray(meta.blocks) && meta.blocks.length > 0)) return null;
  const code = (meta.failure as Meta | undefined)?.code, status = meta.httpStatus;
  if (code === "TRANSPORT" && status === null && typeof meta.connectFailed === "string") return "connect-failed";
  if (code === "SERVER" && typeof status === "number" && status >= 500 && status <= 599) return "server-error";
  if (code === "RATE_LIMIT" && status === 429) return "rate-limited";
  return null;
}

export const routeLabel = (route: RouteRef): string => `${route.providerId}/${route.model}`;
export const failoverClassWords = (value: FailoverClass): string => CLASS_WORDS[value];
export const skipReasonWords = (value: FailoverSkipReason): string => SKIP_WORDS[value];

/** The sentence a person reads for one switch, live and in `amc session show`. */
export function switchWords(from: RouteRef, to: RouteRef, failureClass: FailoverClass): string {
  return `The model route ${routeLabel(from)} did not take the request: ${CLASS_WORDS[failureClass]}. `
    + `AMC moved this run to the next signed fallback route, ${routeLabel(to)}, and stays there until the run ends.`;
}

/** The sentence for a fallback that was passed over. */
export function skipWords(route: RouteRef, reason: FailoverSkipReason): string {
  return `The fallback route ${routeLabel(route)} was not used: ${SKIP_WORDS[reason]}.`;
}

function metaOf(row: EvidenceEvent): Meta {
  try { return JSON.parse(row.meta_json) as Meta; } catch { return {}; }
}
function routeOf(value: unknown): RouteRef | null {
  const route = value as Meta | null | undefined;
  return route && typeof route.providerId === "string" && typeof route.model === "string" ? { providerId: route.providerId, model: route.model } : null;
}
const same = (a: RouteRef | null, b: RouteRef | null): boolean => a !== null && b !== null && a.providerId === b.providerId && a.model === b.model;

/** Plain-words lines for `amc session show`: the declared fallback list, every switch and every route passed over. */
export function describeRouteFailovers(events: readonly EvidenceEvent[]): string[] {
  const lines: string[] = [];
  for (const row of events) {
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.auditType === ROUTE_PLAN_AUDIT) {
      const fallbacks = Array.isArray(meta.fallbacks) ? meta.fallbacks.map(routeOf).filter((route): route is RouteRef => route !== null) : [];
      const primary = routeOf(meta.primary);
      if (primary !== null) lines.push(`Model route ${routeLabel(primary)}; signed fallback routes, in order: ${fallbacks.map(routeLabel).join(", ") || "none"}.`);
    } else if (meta.auditType === ROUTE_FAILOVER_AUDIT) {
      const from = routeOf(meta.from), to = routeOf(meta.to), route = routeOf(meta.route);
      if (meta.decision === "switch" && from !== null && to !== null && isClass(meta.failureClass)) lines.push(switchWords(from, to, meta.failureClass));
      else if (meta.decision === "skip" && route !== null && isSkip(meta.reason)) lines.push(skipWords(route, meta.reason));
    }
  }
  return lines;
}

const isClass = (value: unknown): value is FailoverClass => (FAILOVER_CLASSES as readonly unknown[]).includes(value);
const isSkip = (value: unknown): value is FailoverSkipReason => (FAILOVER_SKIP_REASONS as readonly unknown[]).includes(value);

/** Problems with route switches in every session of `events`, in plain words; empty when the rule holds. */
export function routeFailoverProblems(events: readonly EvidenceEvent[]): string[] {
  const sessions = new Map<string, EvidenceEvent[]>();
  for (const row of events) sessions.set(row.session_id, [...(sessions.get(row.session_id) ?? []), row]);
  return [...sessions.values()].flatMap(sessionProblems);
}

interface RunState {
  readonly plan: readonly RouteRef[];
  active: number;
  /** The failure that led to the route in use while that route has not sent a request yet. */
  chain: string | null;
}

function sessionProblems(rows: readonly EvidenceEvent[]): string[] {
  const problems: string[] = [];
  const headers = new Map<string, RouteRef>(), failures = new Map<string, { route: RouteRef | null; cls: FailoverClass | null }>();
  const gaveUp = new Set<string>(), cited = new Set<string>();
  let run: RunState | null = null;
  for (const row of rows) {
    const meta = metaOf(row);
    if (row.event_type === "session/open" || row.event_type === "session/resume") { run = null; continue; }
    if (row.event_type === "request/header") {
      const route = { providerId: String(meta.providerId), model: String(meta.model) };
      headers.set(row.id, route);
      if (run === null) continue;
      if (!run.plan.some(listed => same(listed, route))) problems.push(`request ${row.id} went to ${routeLabel(route)}, which is not on the run's signed route list`);
      else if (!same(run.plan[run.active]!, route)) problems.push(`request ${row.id} went to ${routeLabel(route)} while the route in use was ${routeLabel(run.plan[run.active]!)}, with no signed switch row`);
      run.chain = null;
    } else if (row.event_type === "request/failure") {
      failures.set(row.id, { route: headers.get(String(meta.headerEventId)) ?? null, cls: failoverClassOf(meta) });
    } else if (row.event_type === "loop/retry" && meta.decision === "give-up" && typeof meta.outcomeEventId === "string") {
      gaveUp.add(meta.outcomeEventId);
    } else if (row.event_type === "audit" && meta.auditType === ROUTE_PLAN_AUDIT) {
      const primary = routeOf(meta.primary), fallbacks = Array.isArray(meta.fallbacks) ? meta.fallbacks.map(routeOf) : [];
      if (primary === null || fallbacks.some(route => route === null)) { problems.push(`route list ${row.id} is malformed`); continue; }
      run = { plan: [primary, ...fallbacks as RouteRef[]], active: 0, chain: null };
    } else if (row.event_type === "audit" && meta.auditType === ROUTE_FAILOVER_AUDIT) {
      if (run === null) { problems.push(`route row ${row.id} appears in a run that declared no fallback routes`); continue; }
      if (meta.decision === "skip") {
        if (!run.plan.slice(1).some(route => same(route, routeOf(meta.route))) || !isSkip(meta.reason)) problems.push(`skip row ${row.id} names a route or reason outside the signed list`);
        continue;
      }
      const problem = switchProblem(run, meta, failures, gaveUp, cited);
      if (problem !== null) { problems.push(`switch row ${row.id} ${problem}`); continue; }
      const failure = String(meta.failureEventId);
      cited.add(failure);
      run.active = run.plan.findIndex(route => same(route, routeOf(meta.to)));
      run.chain = failure;
    }
  }
  return problems;
}

function switchProblem(run: RunState, meta: Meta, failures: ReadonlyMap<string, { route: RouteRef | null; cls: FailoverClass | null }>,
  gaveUp: ReadonlySet<string>, cited: ReadonlySet<string>): string | null {
  if (meta.decision !== "switch") return "has no known decision";
  const from = routeOf(meta.from), to = run.plan.findIndex(route => same(route, routeOf(meta.to)));
  if (!same(from, run.plan[run.active]!)) return "does not start from the route in use";
  if (to <= run.active) return "does not move forward on the signed route list";
  const id = String(meta.failureEventId);
  if (run.chain !== null && id === run.chain) return null;
  const failure = failures.get(id);
  if (failure === undefined || !same(failure.route, from)) return "does not cite an earlier failure on the route it leaves";
  if (failure.cls === null || failure.cls !== meta.failureClass) return "cites a failure that does not allow a switch";
  if (!gaveUp.has(id)) return "cites a failure the retry policy had not given up on";
  if (cited.has(id)) return "cites a failure a second time";
  return null;
}
