/**
 * HP-09: a session's signed fallback routes, and the one place the loop moves between them.
 *
 * The person declares the list in a signed preset (`fallbacks` in `.amc/agents.yaml`); the list is part of the
 * session's composition digest, so a resume runs under the same list or is refused. Nothing here chooses a model or a
 * provider: it walks that list forward, only when the route in use did not take a step's request (src/session/
 * routeFailoverRule.ts says exactly when), and never back. The move is sticky for the SESSION: every later request,
 * in this run or a resumed one, compaction summaries and validation repair included, goes to the route moved to, and
 * child sessions spawned later are given that route. A person starts a new session to go back.
 *
 * Every candidate passes the same admission a first request does, because it is reached through the same
 * `llm.prepare` and dispatch: data flow, capability and history replay at prepare (an encoder refuses another
 * provider's reasoning and any tool call id it cannot faithfully carry), budget and credential at dispatch. The
 * residency check of its destination is made before it is chosen, because it would otherwise come after its signed
 * header. A candidate refused before any header is passed over with a signed `skip` row; each move is a signed `switch`
 * row naming the route it leaves, the route it takes, the failure class and the failed request.
 *
 * WHAT A MOVE COSTS. The provider's prompt cache stays with the route the session left: the first request on the new
 * route pays for its whole prompt, and since there is no move back, the cached prefix on the first route is not used
 * again in this session. With the `normal` retry mode a step sends at most (1 + fallbacks) x (max retries + 1)
 * requests, and a session moves at most as many times as it has fallbacks (four).
 */
import { DataFlowRefused } from "../dataflow/purposePolicy.js";
import { LlmRouteError } from "../llm/adapter/adapterRegistry.js";
import type { SettledStream } from "../llm/adapter/streamRecorder.js";
import { LlmCapabilityError } from "../llm/adapter/providerCapabilities.js";
import { isLlmError } from "../llm/llmFailure.js";
import { RequestEncodingError } from "../llm/request/requestSpec.js";
import { checkEgress, EgressBlocked } from "../residency/checkEgress.js";
import { ManagedModelRefused, managedModelRefusal } from "../managed/managedFloor.js";
import { loadManagedState } from "../managed/managedPolicy.js";
import { ForeignReasoningRefused } from "../llm/request/prepareRequest.js";
import type { EvidenceEvent } from "../types.js";
import { readNativeSessionEvents } from "../session/readNativeSessionEvents.js";
import { currentRouteOf, failoverClassOf, ROUTE_FAILOVER_AUDIT, ROUTE_PLAN_AUDIT, stepTookRequest, switchWords, skipWords,
  type FailoverClass, type FailoverSkipReason, type RouteRef } from "../session/routeFailoverRule.js";
import type { SessionService } from "../session/sessionService.js";
import type { LoopNotification } from "./loopTypes.js";
import type { LoopLlm, LoopRoute } from "./stepRunner.js";

/** The last request the retry policy gave up on, as the dispatch reported it. */
export interface GiveUp { readonly outcomeEventId: string; readonly headerEventId: string }

/** One step's dispatch on one route; `handOver` says whether a give-up will be taken over by the next route. */
export type RouteAttempt = (route: LoopRoute, handOver: (giveUp: GiveUp) => boolean) => Promise<SettledStream>;

export interface FailoverContext {
  readonly session: SessionService;
  readonly llm: LoopLlm;
  readonly notify: (notification: LoopNotification) => void;
  readonly turn: number;
  readonly step: number;
  readonly signal: AbortSignal;
  /** Records the provider outage when the run cannot move on (requestRetry's P1-03 incident). */
  readonly noteFinalFailure: (outcomeEventId: string, reason: string) => void;
  /** The run's limits, checked before a move sends a new request; false stops the move (the driver records why). */
  readonly beforeMove?: () => boolean;
}

interface Trigger { readonly failureEventId: string; readonly headerEventId: string; readonly failureClass: FailoverClass; readonly error: unknown }

const ref = (route: LoopRoute): RouteRef => ({ providerId: route.providerId, model: route.model });

/** The reason a candidate's first prepare refused it before any header, or null when the throw must end the step. */
function preHeaderRefusal(error: unknown): FailoverSkipReason | null {
  if (error instanceof DataFlowRefused) return error.reason === "audit_failed" ? null : "data-flow";
  if (error instanceof LlmCapabilityError) return "capability";
  if (error instanceof ForeignReasoningRefused) return "reasoning-in-history";
  if (error instanceof RequestEncodingError) return "history-replay";
  if (error instanceof LlmRouteError) return "route-unavailable";
  if (error instanceof ManagedModelRefused) return "managed-floor";
  return null;
}

export class RouteFailover {
  private index: number;
  /** The switch row that made the route in use active; null on the first route. */
  private switchEventId: string | null;
  private readonly routes: readonly LoopRoute[];
  private readonly listeners: ((route: LoopRoute) => void)[] = [];

  /**
   * `rows`: the session's signed rows so far. The move is sticky for the session: a resumed run starts on the route
   * the session's last switch row moved it to. A route outside the list cannot be resumed (the digest refuses it first).
   */
  constructor(primary: LoopRoute, fallbacks: readonly LoopRoute[], rows: readonly EvidenceEvent[] = []) {
    this.routes = Object.freeze([primary, ...fallbacks]);
    const current = currentRouteOf(rows);
    this.index = current === null ? 0 : this.routes.findIndex(route => route.providerId === current.providerId && route.model === current.model);
    if (this.index < 0) throw new Error(`This session moved to the model route ${current!.providerId}/${current!.model}, which is not on this run's signed route list; no request was sent.`);
    this.switchEventId = null;
  }

  /** The signed declaration the verifier reads the list from, with the route this run starts on; before any request. */
  recordPlan(session: SessionService): void {
    session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: ROUTE_PLAN_AUDIT, version: 1,
      primary: ref(this.routes[0]!), fallbacks: this.routes.slice(1).map(ref), startsOn: ref(this.routes[this.index]!) } });
  }

  /**
   * The route in use, as a plain route with no list: what a request that must not move (validation repair) or a child
   * session (sub-agent, workflow or schedule child, given it as data when it is spawned) sends on. `primary` carries
   * the first route's pin; a fallback has none, and its child pins it afresh.
   */
  current(primary: LoopRoute): LoopRoute {
    const { failover: _list, ...route } = this.index === 0 ? primary : this.routes[this.index]!;
    return route;
  }

  /** A route whose fields read the route in use each time a child session is composed from it (sub-agents, workflows). */
  view(primary: LoopRoute): LoopRoute {
    const current = (): LoopRoute => this.current(primary);
    return { get providerId() { return current().providerId; }, get model() { return current().model; }, get params() { return current().params; } };
  }

  /** Called with the new route after every move (the driver re-reads its compaction window). */
  onMove(listener: (route: LoopRoute) => void): void { this.listeners.push(listener); }

  /** Dispatch one step's request on the route in use, moving forward on the list when the rule allows. */
  async dispatch(primary: LoopRoute, attempt: RouteAttempt, ctx: FailoverContext): Promise<SettledStream> {
    let trigger: Trigger | null = null;
    for (;;) {
      const route = this.current(primary);
      const seen: { giveUp: GiveUp | null } = { giveUp: null };
      try {
        return await attempt(route, (value) => {
          seen.giveUp = value;
          return this.index < this.routes.length - 1 && this.moveClass(ctx.session, value.outcomeEventId) !== null;
        });
      } catch (error: unknown) {
        if (ctx.signal.aborted) throw error;
        // A refusal before any header passes over a route the session has just moved to and that has sent nothing yet.
        const fresh = trigger !== null && !sentSince(ctx.session, this.switchEventId);
        const skipped = fresh ? preHeaderRefusal(error) : null;
        if (skipped !== null) this.recordSkip(ctx, route, skipped, trigger!);
        else if (fresh) {
          // Any other refusal on a route that sent nothing ends the step; the failure that led here is the final one.
          ctx.noteFinalFailure(trigger!.failureEventId, "the signed fallback route refused the request before sending it");
          throw error;
        } else {
          const failed = seen.giveUp;
          const cls = failed === null || !isLlmError(error) ? null : this.moveClass(ctx.session, failed.outcomeEventId);
          // On the last route the give-up was already the run's final failure (handOver said no).
          if (failed === null || cls === null || this.index === this.routes.length - 1) throw error;
          trigger = { failureEventId: failed.outcomeEventId, headerEventId: failed.headerEventId, failureClass: cls, error };
        }
        if (!this.advance(ctx, trigger!)) {
          ctx.noteFinalFailure(trigger!.failureEventId, "no signed fallback route could take the request");
          throw trigger!.error;
        }
      }
    }
  }

  /** The class of the given-up failure, or null when it, or any earlier attempt of the step on this route, shows the route took the request. */
  private moveClass(session: SessionService, outcomeEventId: string): FailoverClass | null {
    const rows = session.readEvents(), row = rows.find(event => event.id === outcomeEventId && event.event_type === "request/failure");
    if (row === undefined) return null;
    let cls: FailoverClass | null;
    try { cls = failoverClassOf(JSON.parse(row.meta_json) as Record<string, unknown>); } catch { return null; }
    return cls === null || stepTookRequest(rows, outcomeEventId, ref(this.routes[this.index]!)) ? null : cls;
  }

  /** Move to the first later route that passes the checks made before a header; false when none is left. */
  private advance(ctx: FailoverContext, trigger: Trigger): boolean {
    // A move is a new request: the run's limits are checked before it goes out (a cost or token limit already reached stops here).
    if (ctx.beforeMove?.() === false) return false;
    const from = this.routes[this.index]!;
    for (let next = this.index + 1; next < this.routes.length; next += 1) {
      const candidate = this.routes[next]!;
      const refusal = this.precheck(ctx, candidate);
      if (refusal !== null) { this.recordSkip(ctx, candidate, refusal, trigger); continue; }
      this.switchEventId = ctx.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: ROUTE_FAILOVER_AUDIT, version: 1,
        decision: "switch", turn: ctx.turn, step: ctx.step, from: ref(from), to: ref(candidate), failureClass: trigger.failureClass,
        failureEventId: trigger.failureEventId, headerEventId: trigger.headerEventId } }).eventId;
      this.index = next;
      ctx.notify({ kind: "route-failover", turn: ctx.turn, step: ctx.step, words: switchWords(ref(from), ref(candidate), trigger.failureClass) });
      for (const listener of this.listeners) listener(candidate);
      return true;
    }
    return false;
  }

/** Residency and the organisation floor for the candidate's destination, as dispatch would check them; a kill switch ends the step. */
  private precheck(ctx: FailoverContext, candidate: LoopRoute): FailoverSkipReason | null {
    let url: string;
    try {
      const pinned = ctx.llm.pin?.(ref(candidate));
      if (pinned === undefined) return "route-unavailable";
      url = pinned.adapter.envelope({ baseUrl: pinned.baseUrl, model: pinned.model, body: Buffer.alloc(0), credential: null, extraHeaders: {} }).url;
    } catch { return "route-unavailable"; }
    // HP-22: a candidate the organisation floor does not list is passed over for the next one.
    if (managedModelRefusal(loadManagedState(), candidate.providerId, candidate.model, url) !== null) return "managed-floor";
    try { checkEgress({ workspace: ctx.session.workspace, channel: "provider", url, providerId: candidate.providerId, ...ctx.session.agentForEgress }); }
    catch (error: unknown) {
      if (error instanceof EgressBlocked) return "residency";
      throw error;
    }
    return null;
  }

  private recordSkip(ctx: FailoverContext, route: LoopRoute, reason: FailoverSkipReason, trigger: Trigger): void {
    ctx.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: ROUTE_FAILOVER_AUDIT, version: 1,
      decision: "skip", turn: ctx.turn, step: ctx.step, route: ref(route), reason, failureEventId: trigger.failureEventId } });
    ctx.notify({ kind: "route-failover", turn: ctx.turn, step: ctx.step, words: skipWords(ref(route), reason) });
  }
}

/** Whether a model request was prepared after `eventId` (always true on the first route, which has no switch row). */
function sentSince(session: SessionService, eventId: string | null): boolean {
  if (eventId === null) return true;
  const rows = session.readEvents(), at = rows.findIndex(row => row.id === eventId);
  return at < 0 || rows.slice(at + 1).some(row => row.event_type === "request/header");
}

/**
 * A fork starts a new session from another one's history. A parent that moved to a fallback route holds history from
 * two providers, and the fork's first route would have to replay it: refused before any row, so a person forks a
 * session that did not move, or continues the moved one.
 */
export function refuseForkOfMovedSession(workspace: string, parentSessionId: string): void {
  const moved = currentRouteOf(readNativeSessionEvents(workspace, parentSessionId));
  if (moved !== null) {
    throw new Error(`FORK_REFUSED: session ${parentSessionId} moved to the fallback route ${moved.providerId}/${moved.model}, so its history `
      + "cannot be forked onto its first route. Continue that session instead; no session was opened.");
  }
}
