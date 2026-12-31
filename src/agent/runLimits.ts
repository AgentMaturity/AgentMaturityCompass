/**
 * Root-run stop conditions (SH-LOOP-06): `--stop max-turns:N`, `--stop max-tokens:N`,
 * `--stop timeout-ms:N` on `amc agent-loop run`.
 *
 * WHAT A LIMIT IS. An operator bound on ONE invocation of the driver, enforced
 * by the driver itself and recorded when it fires as a `loop/cancel` row whose
 * cause is `{kind:"limit", condition, bound}` (and, when a turn was live, inside
 * the hashed `turn/end`). It is deliberately NOT part of `AgentLoopConfig`, so it
 * is not in the session's policy digest: a limit is a bound on a run, not a
 * property of the session, and resuming with a different `--stop` must not be a
 * CONFIGURATION_MISMATCH.
 *
 * UNITS, STATED. `max-turns:N` is a SESSION turn number: no turn numbered above
 * N opens, so a resumed session that already ran N turns refuses its next one.
 * `max-tokens:N` counts provider-reported input, output and cache tokens over the
 * steps THIS driver ran, plus the tokens a RESUMED session's earlier steps
 * reported (seeded by the caller from `sessionTokenCounts`; a fork starts at
 * zero, its parent's counts recorded beside it). `timeout-ms:N` is wall clock
 * from the driver's construction. In-process delegated children share one count of
 * tokens and dollars with their run ({@link LimitFamily}): what they use counts, and
 * a limit that one of them reaches ends them all. Turns and minutes of a child are
 * bounded by `--delegate-stop`.
 *
 * FAIL CLOSED ON UNMEASURED USAGE. Under `max-tokens`, a step whose provider
 * reported no usage is a step the bound cannot see. The run stops there with
 * condition `max-tokens` and `unmeasured: true`, rather than counting the step
 * as zero and letting an unmeasured route run past its budget. A person's own limit in a
 * chat comes with `uncounted:about` (src/studio/personMonth.ts): such a request then counts by
 * an estimate on the high side (src/budgets/aboutUsage.ts), and a stop on that sum says `about`.
 * Such a stop ends only
 * the run or the child whose request it was, so a child that a person or its clock
 * cuts off leaves the others at work, with at most that one request uncounted.
 *
 * Separate from `parseSubagentStopConditions` on purpose: that parser's output
 * is signed into delegation packets children enforce, and widening it would sign
 * a `max-tokens` claim no child enforces.
 */
import type { TokenUsage, TurnLimitCondition } from "../session/sessionTypes.js";
import { TURN_GUARD_DEFAULTS } from "./turnGuards.js";

export interface RunLimits {
  /** The highest session turn number that may open. */
  readonly maxTurns?: number;
  /** Provider-reported input + output + cache tokens, over the whole session. */
  readonly maxTotalTokens?: number;
  /** Wall-clock milliseconds from the driver's construction. */
  readonly deadlineMs?: number;
  /** US dollars of attributed (provider-reported or complete catalog-estimate) cost over the session; indicative. */
  readonly maxCostUsd?: number;
  /** Turn guards (src/agent/turnGuards.ts), only ever stricter than {@link TURN_GUARD_DEFAULTS}. */
  readonly repeatedCalls?: number;
  readonly malformedResponses?: number;
  readonly denials?: number;
  /** A request whose AI did not say what it used counts by an estimate (`uncounted:about`), and does not end the session. */
  readonly about?: true;
}

/** `--stop` names of the turn guards, the RunLimits key each sets, and the default each may only tighten. */
const GUARD_FORMS = { "repeated-calls": ["repeatedCalls", TURN_GUARD_DEFAULTS.repeatedCalls, 2],
  "malformed-responses": ["malformedResponses", TURN_GUARD_DEFAULTS.malformedResponses, 1],
  "denials": ["denials", TURN_GUARD_DEFAULTS.denials, 1] } as const;

/** The cause a limit records. `bound` is the operator's number; `unmeasured` marks a fail-closed stop. */
export interface RunLimitBreach {
  readonly kind: "limit";
  readonly condition: TurnLimitCondition;
  readonly bound: number;
  readonly unmeasured?: true;
  /** The sum holds an estimate for a request whose AI did not say what it used. */
  readonly about?: true;
  readonly tools?: readonly string[];
  /** With `unmeasured`: the request whose usage was unknown, when it was not a model step. */
  readonly unmeasuredBy?: "compaction-summary";
}

/** The condition that lets the other limits count by an estimate where an AI says nothing. */
export const ABOUT = "uncounted:about";

/** Node timers cannot represent a larger delay without overflowing to 1ms. */
const MAX_TIMER_MS = 2_147_483_647;

export type RunLimitsParse =
  | { readonly ok: true; readonly limits: RunLimits; readonly conditions: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** Parse the exact `--stop` strings. No prose, no defaults: an unknown form is refused, never ignored. */
export function parseRunLimits(conditions: readonly string[] | undefined): RunLimitsParse {
  const snapshot = [...(conditions ?? [])];
  const limits: { -readonly [K in keyof RunLimits]: RunLimits[K] } = {};
  for (const condition of snapshot) {
    const special = typeof condition === "string" ? parseSpecialLimit(condition, limits) : null;
    if (special === "ok") continue;
    if (special !== null) return { ok: false, reason: special };
    const match = typeof condition === "string" ? /^(max-turns|max-tokens|timeout-ms):([1-9][0-9]*)$/.exec(condition) : null;
    if (match === null || match[0] !== condition) {
      return { ok: false, reason: "invalid stop condition; expected max-turns:N, max-tokens:N, timeout-ms:N, max-cost-usd:D, repeated-calls:N, malformed-responses:N or denials:N with a positive canonical number, or uncounted:about" };
    }
    const value = Number(match[2]);
    if (!Number.isSafeInteger(value)) return { ok: false, reason: `invalid ${match[1]} stop condition: value must be a positive safe integer` };
    const key = match[1] === "max-turns" ? "maxTurns" : match[1] === "max-tokens" ? "maxTotalTokens" : "deadlineMs";
    if (limits[key] !== undefined) return { ok: false, reason: `duplicate ${match[1]} stop condition` };
    if (key === "deadlineMs" && value > MAX_TIMER_MS) return { ok: false, reason: `timeout-ms stop condition exceeds the ${MAX_TIMER_MS}ms timer limit` };
    limits[key] = value;
  }
  return { ok: true, limits: Object.freeze({ ...limits }), conditions: Object.freeze(snapshot) };
}

/** The `--stop` conditions that somebody typed, and those of `usual` that name something else: a limit in minutes takes no limit in dollars away. */
export function joinStops(typed: readonly string[] | undefined, usual: readonly string[] | undefined): readonly string[] | undefined {
  if (typed === undefined || usual === undefined) return typed ?? usual;
  const named = new Set(typed.map(one => one.split(":")[0]));
  return [...typed, ...usual.filter(one => !named.has(one.split(":")[0]))];
}

/** `max-cost-usd:D` and the stricter-only guard forms; null when `condition` is none of them. Mutates `limits` on "ok". */
function parseSpecialLimit(condition: string, limits: { -readonly [K in keyof RunLimits]: RunLimits[K] }): "ok" | string | null {
  if (condition === ABOUT) { limits.about = true; return "ok"; }
  const cost = /^max-cost-usd:((?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,6})?)$/.exec(condition);
  if (cost !== null) {
    const value = Number(cost[1]);
    if (!(value > 0)) return "invalid max-cost-usd stop condition: give a dollar amount above 0, such as max-cost-usd:0.50";
    if (limits.maxCostUsd !== undefined) return "duplicate max-cost-usd stop condition";
    limits.maxCostUsd = value;
    return "ok";
  }
  const guard = /^(repeated-calls|malformed-responses|denials):([1-9][0-9]*)$/.exec(condition);
  if (guard === null) return null;
  const [key, ceiling, floor] = GUARD_FORMS[guard[1] as keyof typeof GUARD_FORMS];
  const value = Number(guard[2]);
  if (value > ceiling || value < floor) return `${guard[1]} can only be made stricter than the default of ${ceiling}: give a number from ${floor} to ${ceiling}`;
  if (limits[key] !== undefined) return `duplicate ${guard[1]} stop condition`;
  limits[key] = value;
  return "ok";
}

/** A breach in the `--stop` syntax the operator gave it, for the run report. */
export function describeRunLimit(breach: RunLimitBreach): string {
  const condition = breach.condition === "deadline" ? "timeout-ms" : breach.condition;
  const unmeasured = breach.condition === "max-cost-usd" ? " (a model request has no known cost, so the cost limit could not see it)"
    : breach.unmeasuredBy === "compaction-summary" ? " (a compaction summary request's usage was unknown, so the token budget could not see it)"
    : " (a step reported no usage, so the token budget could not see it)";
  return `${condition}:${breach.bound}${breach.unmeasured === true ? unmeasured : breach.about === true ? " (about: a stopped or failed request counts by an estimate)" : ""}`;
}

export const NO_LARGER_LIMIT: string = "You reached the largest limit AMC accepts. Start a new session.";

/** How a session that reached a limit goes on. A larger number does not help where nobody could count. */
export function wayOnFrom({ condition, bound, unmeasured }: RunLimitBreach, sessionId: string): string {
  if (unmeasured) return condition === "max-cost-usd" ? "A larger number does not help. Start a new session, with a limit in tokens if the price of the AI is not known."
    : `A larger number does not help. Use the session again with --session ${sessionId} and add --stop ${ABOUT}, which counts such a request by an estimate.`;
  const ceiling = condition === "deadline" ? MAX_TIMER_MS : condition === "max-cost-usd" ? 999_999.999999 : Number.MAX_SAFE_INTEGER;
  if (bound >= ceiling) return NO_LARGER_LIMIT;
  const larger = Math.min(bound * 2, ceiling);
  return `Replace the limit you reached. Keep the other limits. Use the session again with a larger limit: --session ${sessionId} --stop ${condition === "deadline" ? "timeout-ms" : condition}:${larger}`;
}

/** The result of a goal, with the limit that ended it in the place of what the last round said. */
export const limitNamed = <T extends { readonly stoppedBy: string; readonly reason: string }>({ breached }: LimitFamily, result: T): T =>
  breached === null || result.stoppedBy !== "failed" ? result : { ...result, reason: `the limit ${describeRunLimit(breached)} was reached` };

/** The part of a native cost projection (src/budgets/nativeCostProjection.ts) the cost limit reads. */
export interface RunCostView {
  readonly status: "complete" | "partial" | "unavailable" | "invalid";
  readonly attributedSubtotalUsd: number | null;
  readonly partialRequests: number;
  readonly unknownRequests: number;
  /** How many requests are in the subtotal by an estimate (src/budgets/aboutUsage.ts). */
  readonly estimatedRequests?: number;
}

/** What a session's earlier steps reported, for seeding a resumed run's token budget. */
export function priorTokensOf(counts: { readonly turns: readonly { readonly steps: number; readonly measuredSteps: number;
  readonly tokens: Record<"inputTokens" | "outputTokens" | "cacheRead" | "cacheWrite", number | null> }[] }): { readonly priorTokens: number; readonly priorUnmeasured: boolean } {
  let priorTokens = 0, priorUnmeasured = false;
  for (const turn of counts.turns) {
    if (turn.measuredSteps < turn.steps) priorUnmeasured = true;
    for (const value of Object.values(turn.tokens)) priorTokens += value ?? 0;
  }
  return { priorTokens, priorUnmeasured };
}

/** All tokens a step reported, or null when it reported none. */
function totalTokensOf(usage: TokenUsage | null): number | null {
  if (usage === null) return null;
  const total = usage.inputTokens + usage.outputTokens + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}

const NO_COST: RunCostView = Object.freeze({ status: "unavailable", attributedSubtotalUsd: null, partialRequests: 0, unknownRequests: 0 });

/** One count for a run and for the children that it sends out in this process: what they used, and the first limit that they reached together. `usd`: what children cost before this program began. */
export interface LimitFamily { tokens: number; usd: number; /** One of the numbers holds an estimate. */ about?: true; breached: RunLimitBreach | null; readonly costs: Map<RunLimitTracker, RunCostView> }
export const limitFamily = (): LimitFamily => ({ tokens: 0, usd: 0, breached: null, costs: new Map() });

/** What a child gets of the limits of its run. The turns and the clock of the run are not the child's own. */
export const childRunLimits = ({ maxTurns: _turns, deadlineMs: _clock, ...limits }: RunLimits, family: LimitFamily): { readonly limits: RunLimits; readonly family: LimitFamily } => ({ limits, family });

/** The driver's bookkeeping for one run. Pure except for the clock it is told. */
export class RunLimitTracker {
  /** A request of this one that nobody could count. */
  private own: RunLimitBreach | null = null;
  /** `cost` reads the session's cost projection; it is called only while a cost limit is set. */
  constructor(private readonly limits: RunLimits, priorTokens = 0, priorUnmeasured = false, private readonly cost: () => RunCostView = () => NO_COST,
    private readonly family: LimitFamily = limitFamily(), private readonly lastStep: () => { readonly tokens: number; readonly about?: true } | null = () => null, priorAbout?: true) {
    this.tokens += priorTokens;
    if (priorAbout) family.about = true;
    // A history with steps that reported no usage is one the token bound cannot see: fail closed.
    if (priorUnmeasured && limits.maxTotalTokens !== undefined) {
      this.breached = { kind: "limit", condition: "max-tokens", bound: limits.maxTotalTokens, unmeasured: true };
    }
  }

  private get tokens(): number { return this.family.tokens; }
  private set tokens(tokens: number) { this.family.tokens = tokens; }
  private get breached(): RunLimitBreach | null { return this.own ?? this.family.breached; }
  private past(condition: "max-tokens" | "max-cost-usd", bound: number, about: boolean): RunLimitBreach { return { kind: "limit", condition, bound, ...(about ? { about: true } : {}) }; }
  private set breached(breach: RunLimitBreach | null) { if (breach?.unmeasured) this.own = breach; else this.family.breached = breach; }

  /** The first breach recorded, if any: once breached, no further turn opens. */
  get breach(): RunLimitBreach | null { return this.breached; }

  get deadlineMs(): number | undefined { return this.limits.deadlineMs; }

  /**
   * Account the session's cost, after each step and before each turn opens. Fails closed: any request without an attributed
   * cost (no price, no reported usage, a stub route, a failed attempt) is a cost the bound cannot see, so the run stops as
   * unmeasured.
   */
  recordCost(): RunLimitBreach | null {
    if (this.breached !== null || this.limits.maxCostUsd === undefined) return this.breached;
    // Each driver looks at its own session after each of its steps, so the last view of the others is their newest.
    const bound = this.limits.maxCostUsd, view = this.cost();
    this.family.costs.set(this, view);
    const seen = view.status === "complete" || (view.status === "unavailable" && view.partialRequests + view.unknownRequests === 0);
    if (!seen) this.breached = { kind: "limit", condition: "max-cost-usd", bound, unmeasured: true };
    else if ([...this.family.costs.values()].reduce((sum, one) => sum + (one.attributedSubtotalUsd ?? 0), this.family.usd) > bound)
      this.breached = this.past("max-cost-usd", bound, this.family.about === true || [...this.family.costs.values()].some(one => (one.estimatedRequests ?? 0) > 0));
    return this.breached;
  }

  /** Whether session turn `turn` may open. A session already past its token or cost limit (or with a request of unknown cost) opens none. */
  turnAllowed(turn: number): RunLimitBreach | null {
    if (this.recordCost() !== null) return this.breached;
    if (this.limits.maxTotalTokens !== undefined && this.tokens > this.limits.maxTotalTokens) {
      this.breached = this.past("max-tokens", this.limits.maxTotalTokens, this.family.about === true);
    }
    else if (this.limits.maxTurns !== undefined && turn > this.limits.maxTurns) {
      this.breached = { kind: "limit", condition: "max-turns", bound: this.limits.maxTurns };
    }
    return this.breached;
  }

  /** Account one step's usage; a breach is returned once and remembered. */
  /** `by`: the request was not a model step but a compaction summary (named in the stop when its usage is unknown). */
  recordUsage(usage: TokenUsage | null, by?: "compaction-summary"): RunLimitBreach | null {
    if (this.breached !== null) return this.breached;
    if (this.limits.maxTotalTokens === undefined) return null;
    const last = usage === null ? this.lastStep() : null, total = last?.tokens ?? totalTokensOf(usage);
    if (last?.about) this.family.about = true;
    if (total === null) {
      this.breached = { kind: "limit", condition: "max-tokens", bound: this.limits.maxTotalTokens, unmeasured: true, ...(by === undefined ? {} : { unmeasuredBy: by }) };
      return this.breached;
    }
    this.tokens += total;
    if (this.tokens > this.limits.maxTotalTokens) {
      this.breached = this.past("max-tokens", this.limits.maxTotalTokens, this.family.about === true);
    }
    return this.breached;
  }

  /** The deadline breach, remembered so later turns stay refused. */
  deadlineReached(): RunLimitBreach {
    this.breached ??= { kind: "limit", condition: "deadline", bound: this.limits.deadlineMs ?? 0 };
    return this.breached;
  }
}
