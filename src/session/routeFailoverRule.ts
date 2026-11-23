/**
 * HP-09: the replay rule for a session that moved to a fallback route, and the words that explain it.
 *
 * A session pins one model route. A signed preset may list fallback routes; the running loop then moves to the next one
 * ONLY when the route in use clearly did not take the request, judged over the whole step: no attempt of the step on
 * that route got an HTTP 2xx status line or produced any output (a block or reported usage), and the attempt the retry
 * policy gave up on either never opened a connection, or was answered 503 or 529 (unavailable, overloaded), or 429 as a
 * rate limit. Never 500, 502 or 504 (the provider or a gateway may have processed or billed the request, and a gateway
 * may map a refusal to 502), never a timeout after the request was sent, never a refusal of any kind.
 *
 * The move is STICKY for the session: every later request of the session, in this run or a resumed one, goes to the
 * route moved to. A person starts a new session to go back.
 *
 * The loop decides from the signed rows with {@link failoverClassOf} and {@link stepTookRequest}, and this verifier
 * decides from the same rows with the same functions, so a build that moved without a reason the rule allows is caught:
 * - a session whose requests went to more than one route declared a list (a signed `NATIVE_ROUTE_PLAN` row), every
 *   later list is the same list, and each run starts on the route in use;
 * - every request is on the route in use; it changes only through a `NATIVE_ROUTE_FAILOVER` switch row from the route
 *   in use, forward on the list, with a skip row for every route it jumps, citing the latest failure on the route it
 *   leaves (no request on that route since), of an allowed class, given up on by the retry policy, in a step that
 *   route did not take; or, for a route that never sent a request, the failure that led to it;
 *   (a failure can therefore lead to a second move only along such a chain: once a switch leaves its route, no later
 *   switch can start there);
 * - each skip row names a listed route and a closed reason and cites a failure this session recorded.
 */
import type { EvidenceEvent } from "../types.js";

export const ROUTE_PLAN_AUDIT = "NATIVE_ROUTE_PLAN";
export const ROUTE_FAILOVER_AUDIT = "NATIVE_ROUTE_FAILOVER";

/** The closed set of failures that allow a move to the next route. */
const FAILOVER_CLASSES = ["connect-failed", "unavailable", "rate-limited"] as const;
export type FailoverClass = (typeof FAILOVER_CLASSES)[number];

/** The closed set of reasons a fallback is passed over without being used. */
const FAILOVER_SKIP_REASONS = ["residency", "data-flow", "capability", "history-replay", "reasoning-in-history", "route-unavailable", "managed-floor"] as const;
export type FailoverSkipReason = (typeof FAILOVER_SKIP_REASONS)[number];

export interface RouteRef { readonly providerId: string; readonly model: string }

type Meta = Record<string, unknown>;

const CLASS_WORDS: Record<FailoverClass, string> = {
  "connect-failed": "the connection to it never opened",
  unavailable: "it answered that it is unavailable or overloaded (503 or 529)",
  "rate-limited": "it kept refusing for too many requests (429) after every allowed retry"
};
const SKIP_WORDS: Record<FailoverSkipReason, string> = {
  residency: "the residency check does not allow that destination",
  "data-flow": "the data-flow rules do not allow this request to go there",
  capability: "it cannot serve what this session needs",
  "history-replay": "it cannot faithfully carry this session's earlier messages and tool calls",
  "reasoning-in-history": "this session holds model reasoning that another provider must not receive",
  "route-unavailable": "it is not available in this run",
  "managed-floor": "your organisation's floor does not list that model or destination"
};

/**
 * The failover class of the recorded `request/failure` meta the retry policy gave up on, or null when it must not
 * move the session. Read with {@link stepTookRequest}: the class alone says nothing about the step's earlier attempts.
 */
export function failoverClassOf(meta: Meta): FailoverClass | null {
  if (meta.outcome !== "failed" || tookAnything(meta)) return null;
  const code = (meta.failure as Meta | undefined)?.code, status = meta.httpStatus;
  if (code === "TRANSPORT" && status === null && typeof meta.connectFailed === "string") return "connect-failed";
  if (code === "SERVER" && (status === 503 || status === 529)) return "unavailable";
  if (code === "RATE_LIMIT" && status === 429) return "rate-limited";
  return null;
}

/** An outcome that got a 2xx status line, or produced a block or reported usage: the provider took that request. */
function tookAnything(meta: Meta): boolean {
  const status = meta.httpStatus;
  return (typeof status === "number" && status >= 200 && status <= 299)
    || (Array.isArray(meta.blocks) && meta.blocks.length > 0) || (meta.usage as Meta | undefined)?.reported === true;
}

function metaOf(row: EvidenceEvent): Meta {
  try { return JSON.parse(row.meta_json) as Meta; } catch { return {}; }
}
function routeOf(value: unknown): RouteRef | null {
  const route = value as Meta | null | undefined;
  return route && typeof route.providerId === "string" && typeof route.model === "string" ? { providerId: route.providerId, model: route.model } : null;
}
const headerRoute = (meta: Meta): RouteRef => ({ providerId: String(meta.providerId), model: String(meta.model) });
const same = (a: RouteRef | null | undefined, b: RouteRef | null | undefined): boolean =>
  !!a && !!b && a.providerId === b.providerId && a.model === b.model;
const label = (route: RouteRef): string => `${route.providerId}/${route.model}`;

/**
 * Whether `route` took any request of the step that holds the failure row `failureEventId`: any outcome of that step
 * on that route with a 2xx status line, a block or reported usage. The step is every row since the last `step/start`.
 * True also when the failure row is not found (fail closed).
 */
export function stepTookRequest(rows: readonly EvidenceEvent[], failureEventId: string, route: RouteRef): boolean {
  const at = rows.findIndex(row => row.id === failureEventId);
  if (at < 0) return true;
  let start = at;
  while (start > 0 && rows[start]!.event_type !== "step/start") start -= 1;
  const headers = new Map<string, RouteRef>();
  for (const row of rows.slice(start, at + 1)) {
    const meta = metaOf(row);
    if (row.event_type === "request/header") headers.set(row.id, headerRoute(meta));
    else if ((row.event_type === "request/failure" || row.event_type === "request/response")
      && same(headers.get(String(meta.headerEventId)), route) && tookAnything(meta)) return true;
  }
  return false;
}

/** The sentence a person reads for one move, live and in `amc session show`. */
export function switchWords(from: RouteRef, to: RouteRef, failureClass: FailoverClass): string {
  return `The model route ${label(from)} did not take the request: ${CLASS_WORDS[failureClass]}. `
    + `AMC moved this session to the next signed fallback route, ${label(to)}, and every later request of the session goes there.`;
}

/** The sentence for a fallback that was passed over. */
export function skipWords(route: RouteRef, reason: FailoverSkipReason): string {
  return `The fallback route ${label(route)} was not used: ${SKIP_WORDS[reason]}.`;
}

/** The route a session's signed rows leave it on: the `to` of its last switch row, or null when it never moved. */
export function currentRouteOf(rows: readonly EvidenceEvent[]): RouteRef | null {
  let current: RouteRef | null = null;
  for (const row of rows) {
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.auditType === ROUTE_FAILOVER_AUDIT && meta.decision === "switch") current = routeOf(meta.to) ?? current;
  }
  return current;
}

/** Plain-words lines for `amc session show`: the declared fallback list, every move, every route passed over, and a request the organisation floor refused. */
export function describeRouteFailovers(events: readonly EvidenceEvent[]): string[] {
  const lines: string[] = [];
  let declared: string | null = null;
  for (const row of events) {
    if (row.event_type !== "audit") continue;
    const meta = metaOf(row);
    if (meta.auditType === ROUTE_PLAN_AUDIT) {
      const fallbacks = Array.isArray(meta.fallbacks) ? meta.fallbacks.map(routeOf).filter((route): route is RouteRef => route !== null) : [];
      const primary = routeOf(meta.primary);
      const line = primary === null ? null : `Model route ${label(primary)}; signed fallback routes, in order: ${fallbacks.map(label).join(", ") || "none"}.`;
      if (line !== null && line !== declared) lines.push(declared = line);
    } else if (meta.auditType === ROUTE_FAILOVER_AUDIT) {
      const from = routeOf(meta.from), to = routeOf(meta.to), route = routeOf(meta.route);
      if (meta.decision === "switch" && from !== null && to !== null && isClass(meta.failureClass)) lines.push(switchWords(from, to, meta.failureClass));
      else if (meta.decision === "skip" && route !== null && isSkip(meta.reason)) lines.push(skipWords(route, meta.reason));
    } else if (meta.auditType === "MANAGED_MODEL_REFUSED" && typeof meta.reason === "string" && meta.reason.startsWith("managed-floor:")) {
      // HP-22: AMC's own refusal text, printable characters only.
      lines.push(`AMC sent no model request: ${meta.reason.replace(/[^\x20-\x7e]/g, " ").slice(0, 400)}`);
    }
  }
  return lines;
}

const isClass = (value: unknown): value is FailoverClass => (FAILOVER_CLASSES as readonly unknown[]).includes(value);
const isSkip = (value: unknown): value is FailoverSkipReason => (FAILOVER_SKIP_REASONS as readonly unknown[]).includes(value);

/** Problems with route moves in every session of `events`, in plain words; empty when the rule holds. */
export function routeFailoverProblems(events: readonly EvidenceEvent[]): string[] {
  const sessions = new Map<string, EvidenceEvent[]>();
  for (const row of events) sessions.set(row.session_id, [...(sessions.get(row.session_id) ?? []), row]);
  return [...sessions.values()].flatMap(rows => new SessionCheck(rows).problems());
}

interface Failure { readonly route: RouteRef | null; readonly cls: FailoverClass | null; readonly at: number }

/** One session's rows, in order. The route in use survives a resume: the move is sticky for the session. */
class SessionCheck {
  private readonly out: string[] = [];
  private plan: readonly RouteRef[] | null = null;
  private active = 0;
  private firstRoute: RouteRef | null = null;
  /** The failure that led to the route in use while that route has sent nothing; null otherwise. */
  private chain: string | null = null;
  /** The latest failure on the route in use with no request on it since. */
  private latestFailure: string | null = null;
  private readonly skipped = new Set<string>();
  private readonly headers = new Map<string, RouteRef>();
  private readonly failures = new Map<string, Failure>();
  private readonly gaveUp = new Set<string>();

  constructor(private readonly rows: readonly EvidenceEvent[]) {}

  problems(): string[] {
    this.rows.forEach((row, index) => this.visit(row, metaOf(row), index));
    return this.out;
  }

  private visit(row: EvidenceEvent, meta: Meta, index: number): void {
    if (row.event_type === "request/header") this.header(row, meta);
    else if (row.event_type === "request/failure") {
      const route = this.headers.get(String(meta.headerEventId)) ?? null;
      this.failures.set(row.id, { route, cls: failoverClassOf(meta), at: index });
      if (this.plan !== null && same(route, this.plan[this.active])) this.latestFailure = row.id;
    } else if (row.event_type === "loop/retry" && meta.decision === "give-up" && typeof meta.outcomeEventId === "string") this.gaveUp.add(meta.outcomeEventId);
    else if (row.event_type === "audit" && meta.auditType === ROUTE_PLAN_AUDIT) this.declare(row, meta);
    else if (row.event_type === "audit" && meta.auditType === ROUTE_FAILOVER_AUDIT) this.failover(row, meta);
  }

  private header(row: EvidenceEvent, meta: Meta): void {
    const route = headerRoute(meta);
    this.headers.set(row.id, route);
    if (this.plan === null) {
      this.firstRoute ??= route;
      if (!same(this.firstRoute, route)) this.out.push(`request ${row.id} went to ${label(route)} although the session used ${label(this.firstRoute)} and declared no signed fallback list`);
      return;
    }
    if (!this.plan.some(listed => same(listed, route))) this.out.push(`request ${row.id} went to ${label(route)}, which is not on the session's signed route list`);
    else if (!same(this.plan[this.active], route)) this.out.push(`request ${row.id} went to ${label(route)} while the route in use was ${label(this.plan[this.active]!)}, with no signed switch row`);
    this.chain = null;
    this.latestFailure = null;
  }

  private declare(row: EvidenceEvent, meta: Meta): void {
    const primary = routeOf(meta.primary), fallbacks = Array.isArray(meta.fallbacks) ? meta.fallbacks.map(routeOf) : [];
    if (primary === null || fallbacks.length === 0 || fallbacks.some(route => route === null)) { this.out.push(`route list ${row.id} is malformed`); return; }
    const plan = [primary, ...fallbacks as RouteRef[]];
    if (this.plan === null) {
      if (this.firstRoute !== null && !same(this.firstRoute, primary)) this.out.push(`route list ${row.id} names a first route other than the one the session used`);
      this.plan = plan;
    } else if (plan.length !== this.plan.length || plan.some((route, index) => !same(route, this.plan![index]))) {
      this.out.push(`route list ${row.id} differs from the list this session declared first`);
    }
    const startsOn = routeOf(meta.startsOn) ?? primary;
    if (!same(startsOn, this.plan[this.active])) this.out.push(`route list ${row.id} starts the run on ${label(startsOn)}, not on the route the session is on`);
  }

  private failover(row: EvidenceEvent, meta: Meta): void {
    if (this.plan === null) { this.out.push(`route row ${row.id} appears in a session that declared no fallback routes`); return; }
    if (meta.decision === "skip") {
      const route = routeOf(meta.route), id = String(meta.failureEventId);
      if (!this.plan.slice(1).some(listed => same(listed, route)) || !isSkip(meta.reason)) this.out.push(`skip row ${row.id} names a route or reason outside the signed list`);
      else if (!this.failures.has(id)) this.out.push(`skip row ${row.id} cites a failure this session did not record`);
      else this.skipped.add(label(route!));
      return;
    }
    const problem = this.switchProblem(meta);
    if (problem !== null) { this.out.push(`switch row ${row.id} ${problem}`); return; }
    const failure = String(meta.failureEventId);
    this.active = this.plan.findIndex(route => same(route, routeOf(meta.to)));
    this.chain = failure;
    this.latestFailure = null;
    this.skipped.clear();
  }

  private switchProblem(meta: Meta): string | null {
    const plan = this.plan!;
    if (meta.decision !== "switch") return "has no known decision";
    const from = routeOf(meta.from), to = plan.findIndex(route => same(route, routeOf(meta.to)));
    if (!same(from, plan[this.active])) return "does not start from the route in use";
    if (to <= this.active) return "does not move forward on the signed route list";
    const jumped = plan.slice(this.active + 1, to).find(route => !this.skipped.has(label(route)));
    if (jumped !== undefined) return `jumps ${label(jumped)} with no skip row for it`;
    const id = String(meta.failureEventId);
    if (this.chain !== null && id === this.chain) return null;
    const failure = this.failures.get(id);
    if (failure === undefined || !same(failure.route, from)) return "does not cite an earlier failure on the route it leaves";
    if (id !== this.latestFailure) return "cites a failure that is not the latest on the route it leaves";
    if (failure.cls === null || failure.cls !== meta.failureClass) return "cites a failure that does not allow a move";
    if (!this.gaveUp.has(id)) return "cites a failure the retry policy had not given up on";
    if (stepTookRequest(this.rows, id, from!)) return "leaves a route that took a request of that step (a 2xx answer or output)";
    return null;
  }
}
