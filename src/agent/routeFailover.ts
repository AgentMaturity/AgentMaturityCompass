/**
 * HP-09: a run's signed fallback routes, and the one place the loop moves between them.
 *
 * The person declares the list in a signed preset (`fallbacks` in `.amc/agents.yaml`); the list is part of the
 * session's composition digest, so a resume runs under the same list or is refused. Nothing here chooses a model or a
 * provider: it walks that list forward, once per failure the rule allows ({@link failoverClassOf}), and never back.
 *
 * Every candidate passes the same admission a first request does, because it is reached through the same
 * `llm.prepare` and dispatch: data flow and capability at prepare, budget and credential at dispatch. Two checks are
 * made before a candidate is chosen, because they would otherwise come after its signed header: the residency check
 * of its destination, and whether the session's history holds model reasoning (thinking blocks are provider-specific
 * and the other encoders either refuse or omit them). A candidate refused at prepare (data flow, capability, an
 * encoder that cannot replay the history) is passed over the same way. Each pass-over is a signed `skip` row and each
 * move a signed `switch` row naming the route it leaves, the route it takes, the failure class and the failed request.
 *
 * WHAT A SWITCH COSTS. The provider's prompt cache stays with the route the run left: the first request on the new
 * route pays for its whole prompt, and since there is no switch back, the cached prefix on the first route is not used
 * again in this run. A resumed session starts on its first route again.
 */
import { DataFlowRefused } from "../dataflow/purposePolicy.js";
import { LlmRouteError } from "../llm/adapter/adapterRegistry.js";
import type { SettledStream } from "../llm/adapter/streamRecorder.js";
import { LlmCapabilityError } from "../llm/adapter/providerCapabilities.js";
import { isLlmError } from "../llm/llmFailure.js";
import { RequestEncodingError } from "../llm/request/requestSpec.js";
import { checkEgress, EgressBlocked } from "../residency/checkEgress.js";
import { failoverClassOf, ROUTE_FAILOVER_AUDIT, ROUTE_PLAN_AUDIT, switchWords, skipWords,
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
}

interface Trigger { readonly failureEventId: string; readonly headerEventId: string; readonly failureClass: FailoverClass; readonly error: unknown }

const ref = (route: LoopRoute): RouteRef => ({ providerId: route.providerId, model: route.model });

/** The reason a candidate's first prepare refused it before any header, or null when the throw must end the step. */
function preHeaderRefusal(error: unknown): FailoverSkipReason | null {
  if (error instanceof DataFlowRefused) return error.reason === "audit_failed" ? null : "data-flow";
  if (error instanceof LlmCapabilityError) return "capability";
  if (error instanceof RequestEncodingError) return "history-replay";
  if (error instanceof LlmRouteError) return "route-unavailable";
  return null;
}

export class RouteFailover {
  private index = 0;
  /** The switch row that made the route in use active; null on the first route. */
  private switchEventId: string | null = null;
  private readonly routes: readonly LoopRoute[];

  constructor(primary: LoopRoute, fallbacks: readonly LoopRoute[]) {
    this.routes = Object.freeze([primary, ...fallbacks]);
  }

  /** The signed declaration the verifier reads the list from; written once per run, before any request. */
  recordPlan(session: SessionService): void {
    session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: ROUTE_PLAN_AUDIT, version: 1,
      primary: ref(this.routes[0]!), fallbacks: this.routes.slice(1).map(ref) } });
  }

  /** Dispatch one step's request on the route in use, moving forward on the list when the rule allows. */
  async dispatch(primary: LoopRoute, attempt: RouteAttempt, ctx: FailoverContext): Promise<SettledStream> {
    let trigger: Trigger | null = null;
    for (;;) {
      const route = this.index === 0 ? primary : this.routes[this.index]!;
      const seen: { giveUp: GiveUp | null } = { giveUp: null };
      try {
        return await attempt(route, (value) => {
          seen.giveUp = value;
          return this.index < this.routes.length - 1 && this.classOf(ctx.session, value.outcomeEventId) !== null;
        });
      } catch (error: unknown) {
        if (ctx.signal.aborted) throw error;
        // A refusal before any header passes over a route the run has just moved to and that has sent nothing yet.
        const skipped = trigger === null || sentSince(ctx.session, this.switchEventId) ? null : preHeaderRefusal(error);
        if (skipped !== null) this.recordSkip(ctx, route, skipped, trigger!);
        else {
          const failed = seen.giveUp;
          const cls = failed === null || !isLlmError(error) ? null : this.classOf(ctx.session, failed.outcomeEventId);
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

  private classOf(session: SessionService, outcomeEventId: string): FailoverClass | null {
    const row = session.readEvents().find(event => event.id === outcomeEventId && event.event_type === "request/failure");
    if (row === undefined) return null;
    try { return failoverClassOf(JSON.parse(row.meta_json) as Record<string, unknown>); } catch { return null; }
  }

  /** Move to the first later route that passes the checks made before a header; false when none is left. */
  private advance(ctx: FailoverContext, trigger: Trigger): boolean {
    const from = this.routes[this.index]!;
    const reasoning = historyHoldsReasoning(ctx.session);
    for (let next = this.index + 1; next < this.routes.length; next += 1) {
      const candidate = this.routes[next]!;
      const refusal = reasoning ? "reasoning-in-history" : this.precheck(ctx, candidate);
      if (refusal !== null) { this.recordSkip(ctx, candidate, refusal, trigger); continue; }
      this.switchEventId = ctx.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: { auditType: ROUTE_FAILOVER_AUDIT, version: 1,
        decision: "switch", turn: ctx.turn, step: ctx.step, from: ref(from), to: ref(candidate), failureClass: trigger.failureClass,
        failureEventId: trigger.failureEventId, headerEventId: trigger.headerEventId } }).eventId;
      this.index = next;
      ctx.notify({ kind: "route-failover", turn: ctx.turn, step: ctx.step, words: switchWords(ref(from), ref(candidate), trigger.failureClass) });
      return true;
    }
    return false;
  }

  /** Residency of the candidate's destination, checked as dispatch would check it; a kill switch ends the step. */
  private precheck(ctx: FailoverContext, candidate: LoopRoute): FailoverSkipReason | null {
    let url: string;
    try {
      const pinned = ctx.llm.pin?.(ref(candidate));
      if (pinned === undefined) return "route-unavailable";
      url = pinned.adapter.envelope({ baseUrl: pinned.baseUrl, model: pinned.model, body: Buffer.alloc(0), credential: null, extraHeaders: {} }).url;
    } catch { return "route-unavailable"; }
    try { checkEgress({ workspace: ctx.session.workspace, channel: "provider", url, providerId: candidate.providerId }); }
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

/** Whether any settled request in the session produced a thinking block that was kept. */
function historyHoldsReasoning(session: SessionService): boolean {
  return session.readEvents().some(row => {
    if (row.event_type !== "request/response" && row.event_type !== "request/failure") return false;
    try {
      const blocks = (JSON.parse(row.meta_json) as { blocks?: { kind?: unknown; status?: unknown }[] }).blocks;
      return Array.isArray(blocks) && blocks.some(block => block.kind === "thinking" && block.status !== "dropped");
    } catch { return false; }
  });
}
