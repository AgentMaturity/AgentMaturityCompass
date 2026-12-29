import type { NativeExtensionHookEvent } from "../extensions/nativeExtensionHookSchema.js";
import { recordDeliveredContext } from "../prompt/context/nativeCompositionContext.js";
import { cancelCauseOf, contextNotification, fenceToolContext, observedToolSeam, originFor, triggerForNextTurn, withResolvers } from "./agentDriverSupport.js";
// Each turn and step closes in a finally block. The session spine signs every
// boundary and seal. An unwritable turn/end is terminal and left for recovery.
import type { SessionEventRef, SessionService } from "../session/sessionService.js";
import type { TokenUsage, TurnCancelCause } from "../session/sessionTypes.js";
import { isTurnCancelCause } from "../session/sessionTypes.js";
import { canonicalTurnCancelCause } from "../session/turnLifecycleMeta.js";
import { LoopInbox } from "./inbox.js";
import { TurnSteering, type SteeringOwner, type SteeringResult } from "./steering.js";
import type { NativeImageInput } from "../attachments/nativeImageInput.js";
import { makeRoomForPictures } from "./compaction/olderPictures.js";
import { recordNativeImageMessage } from "./nativeImageMessage.js";
import type { NativeInputPart } from "../attachments/nativeOrderedInput.js";
import { recordNativeOrderedMessage } from "./nativeOrderedMessage.js";
import type { NativeAudioPart } from "../attachments/nativeAudioInput.js";
import { recordNativeAudioMessage } from "./nativeAudioMessage.js";
import { claimAndDecide } from "./stepAdmission.js";
import { DEFAULT_RETRY_RUNTIME, noteOverflowOutage } from "./requestRetry.js";
import {
  DEFAULT_AGENT_LOOP_CONFIG,
  NO_HOOKS,
  isolatedNotify,
  toTurnEndParams,
  type AgentLoopConfig,
  type AgentStatus,
  type CancelOptions,
  type CompactionConfig,
  type InboxReceipt,
  type InboxTarget,
  type LoopHooks,
  type LoopNotification,
  type LoopRetryRuntime,
  type PreStepDecision,
  type TurnEnding
} from "./loopTypes.js";
import { runStep, type LoopLlm, type LoopRoute, type StepRunnerInit } from "./stepRunner.js";
import { EMPTY_TOOL_SEAM, type AgentToolSeam } from "./toolSeam.js";
import { ToolPictures } from "./toolPictures.js";
import { firstStop, sentByPerson, TurnGuards, turnPolicies, type TurnPolicy } from "./turnGuards.js";
import { aboutCost, lastStepTokens, requestsOf } from "../budgets/aboutUsage.js"; import { withSearches } from "../budgets/searchCost.js";
import { projectNativeCost, sentRequests } from "../budgets/nativeCostProjection.js";
import { freezeNativeValidationPlan, NativeValidationTurn, type NativeValidationPlan } from "./nativeValidation.js";
import { NativeValidationRepair, NativeValidationRepairStop } from "./nativeValidationRepair.js";
import { TurnChecks, type VerifyOnStopInit } from "./verifyOnStop.js";
import { AutoCompactor } from "./compaction/autoCompact.js";
import { SessionHookEvents } from "./commandHookEvents.js";
import { RunLimitTracker, type LimitFamily, type RunLimitBreach, type RunLimits } from "./runLimits.js";
import { resolveRouteCompaction, selectedSettings, type CompactionRule } from "./compaction/promptPressure.js";
import { shutdownResult, shutdownTimeoutMs, type AgentShutdownResult } from "./agentShutdown.js";
export type { AgentShutdownResult } from "./agentShutdown.js";

export interface AgentDriverInit {
  readonly steeringOwner?: SteeringOwner;
  readonly session: SessionService;
  readonly llm: LoopLlm;
  readonly route: LoopRoute;
  /** The `system/prompt` row this run cites. P3.3 replaces it with an assembly seam. */
  readonly systemPromptEventId: string;
  readonly tools?: AgentToolSeam;
  readonly validation?: NativeValidationPlan;
  /**
   * HP-04 checks after edits: absent reads the workspace's signed default; false is the operator's per-run off switch;
   * `{ parent }` marks a delegated child, which records its status and never runs checks itself.
   */
  readonly verifyOnStop?: VerifyOnStopInit;
  readonly hooks?: LoopHooks;
  readonly config?: Partial<AgentLoopConfig>;
  /** HL-18: set only by an eval trial with the `compaction-smaller-of` switch; not a preset or loop setting. */
  readonly compactionRule?: CompactionRule;
  /**
   * How a request-boundary retry waits and jitters.
   *
   * Injected rather than defaulted at the point of use, so a test can pin both
   * and assert the delay the signed `loop/retry` row records. Production leaves
   * it out and gets {@link DEFAULT_RETRY_RUNTIME}.
   */
  readonly retryRuntime?: LoopRetryRuntime;
  /**
   * Operator run limits (SH-LOOP-06). `priorTokens` seeds the token budget with what the
   * session's earlier steps reported; `priorUnmeasured` fails the budget closed when
   * some of them reported nothing. `family`: the count that a run shares with its children.
   */
  readonly runLimits?: { readonly limits: RunLimits; readonly priorTokens?: number; readonly priorUnmeasured?: boolean; readonly priorAbout?: true; readonly family?: LimitFamily };
}

/** Two live states plus one terminal one. */
type Phase =
  | { readonly kind: "idle"; readonly lastTurn: number }
  | { kind: "running"; abort: AbortController; turn: number; step: number; wakeRequested: boolean }
  | { readonly kind: "failed"; readonly cause: unknown; readonly turn: number };

export class AgentDriver {
  readonly inbox: LoopInbox;
  private readonly steering: TurnSteering;
  private readonly pictures: ToolPictures;

  private readonly session: SessionService;

  private readonly hooks: LoopHooks;

  private config: AgentLoopConfig;

  private readonly stepInit: StepRunnerInit;
  private readonly validation: NativeValidationPlan | undefined;
  /** HP-04: the turn/start marker, the verify-on-stop hook and each turn's check-status row. */
  private readonly turnChecks: TurnChecks;
  /** Local overflow recovery can run without a measured window. An explicit opt-out still wins. */
  private compactor: AutoCompactor | null;
  /** Null when the run carries no limit. */
  private readonly limits: RunLimitTracker | null;
  /** Per-turn guards (HP-01, HP-23) and the ordered checks run after each `step/end` (HP-03). */
  private readonly guards: TurnGuards;
  private readonly policies: readonly TurnPolicy[];
  private deadline: NodeJS.Timeout | null = null;
  /** The limit whose signed `loop/cancel` ended this run's work; once set, new work is refused at admission. */
  private limitEnding: RunLimitBreach | null = null;

  private phase: Phase = { kind: "idle", lastTurn: 0 };

  private activityDone: Promise<void> = Promise.resolve();
  private admissionClosed = false;
  private disposal: Promise<boolean> | null = null;

  private shutdownPromise: Promise<AgentShutdownResult> | undefined;
  private shutdownErrors: string[] | undefined;

  /** The last row this driver committed. Named by a `loop/cancel` as its observed head. */
  private head: SessionEventRef | null = null;
  private readonly sessionHooks: SessionHookEvents; // HP-28 SessionStart / SessionEnd

  constructor(init: AgentDriverInit) {
    this.session = init.session;
    this.validation = init.validation === undefined ? undefined : freezeNativeValidationPlan(init.validation);
    const hooks = init.hooks ?? NO_HOOKS;
    // Wrapped once, here: every notify site below is an observer that cannot affect the evidence (DXA-16).
    this.hooks = { preStep: (input, next) => hooks.preStep(input, next), turnStopping: (input) => hooks.turnStopping(input),
      notify: isolatedNotify((notification) => hooks.notify(notification)) };
    const selected = init.route.pinned ?? init.llm.pin?.(init.route);
    // HP-09: compaction follows the route in use (a resumed session that moved starts on its fallback; a move re-reads it).
    const routeCompaction = (route: LoopRoute): CompactionConfig => resolveRouteCompaction(init.config?.compaction, route,
      (route === init.route ? selected : route.pinned ?? init.llm.pin?.(route))?.modelMetadata, init.compactionRule);
    const active = init.route.failover?.current(init.route) ?? init.route, compaction = routeCompaction(active);
    this.config = { ...DEFAULT_AGENT_LOOP_CONFIG, ...init.config, compaction };
    this.turnChecks = new TurnChecks(init.session, init.validation !== undefined, init.verifyOnStop, this.config.toolAbandonGraceMs);
    this.inbox = new LoopInbox(init.session, (notification) => {
      this.hooks.notify(notification);
    });
    this.steering = new TurnSteering(init.session, this.inbox, init.steeringOwner);
    const tools = init.tools ?? EMPTY_TOOL_SEAM;
    this.sessionHooks = new SessionHookEvents(tools.extensionHooks);
    this.stepInit = {
      session: init.session,
      llm: init.llm,
      tools: tools.extensionHooks ? observedToolSeam(tools, (event, signal) => this.observeExtensions(event, signal)) : tools,
      route: selected === undefined ? init.route : { ...init.route, pinned: selected },
      systemPromptEventId: init.systemPromptEventId,
      config: this.config,
      retryRuntime: init.retryRuntime ?? DEFAULT_RETRY_RUNTIME,
      // Tool-produced context enters the SAME durable inbox a human steer does,
      // so there is one path and one audit story for anything that speaks to the
      // model between steps.
      acceptContext: (text: string) => {
        this.inbox.insert("next-step", text, "tool", { wake: false, demotedFrom: null });
      },
      acceptPicture: (picture) => this.pictures.accept(picture),
      notify: (notification: LoopNotification) => {
        this.hooks.notify(notification);
      },
      guards: this.guards = new TurnGuards(init.runLimits?.limits),
      beforeMove: () => { const breach = this.limits?.recordCost() ?? null; if (breach !== null) this.limitReached(breach); return breach === null; },
      beforeChanges: (turn, step, signal) => this.turnChecks.beforeChanges(turn, step, this.stepInit.tools, signal) // HL-08 baseline
    };
    const disabled = selectedSettings(init.config?.compaction ?? {}, active).contextWindowTokens === null;
    const onSummaryUsage = (usage: TokenUsage | null): void => {
      // A summary request's usage counts against the token limit; unknown usage stops the run before any further request.
      const breach = this.limits?.recordUsage(usage, "compaction-summary");
      if (breach) this.limitReached(breach);
    };
    this.pictures = new ToolPictures(init.session, this.inbox, this.stepInit.route);
    this.compactor = compaction.contextWindowTokens === null && (disabled || active.providerId !== "ollama") ? null : new AutoCompactor(compaction, this.stepInit, onSummaryUsage);
    init.route.failover?.onMove(route => {
      const next = routeCompaction(route);
      if (next.contextWindowTokens === null) return; // a route with no known window keeps the window in use
      this.config = { ...this.config, compaction: next };
      if (this.compactor === null) this.compactor = new AutoCompactor({ ...next, contextWindowTokens: next.contextWindowTokens }, this.stepInit, onSummaryUsage);
      else this.compactor.retarget(next.contextWindowTokens);
    });
    this.limits = init.runLimits === undefined ? null
      // ponytail: the cost limit re-reads the session at each step and turn, only while one is set.
      : new RunLimitTracker(init.runLimits.limits, init.runLimits.priorTokens ?? 0, init.runLimits.priorUnmeasured === true,
        () => {
          const { workspace, sessionId } = this.session, rows = sentRequests(this.session.readEvents()), cost = projectNativeCost(rows, sessionId);
          return withSearches(rows, sessionId, init.runLimits?.limits.about ? aboutCost(workspace, requestsOf(rows), cost) : cost);
        }, init.runLimits.family, () => lastStepTokens(this.session.workspace, this.session.readEvents(), init.runLimits?.limits.about === true), init.runLimits.priorAbout);
    this.policies = turnPolicies(this.limits, this.guards);
    if (this.limits?.deadlineMs !== undefined) {
      // Armed from construction: the deadline bounds the whole run, idle time included, like a child's timeout-ms.
      this.deadline = setTimeout(() => this.limitReached(this.limits!.deadlineReached()), this.limits.deadlineMs);
      this.deadline.unref();
    }
  }

  /**
   * A limit fired outside a step boundary (the deadline). A live turn is cancelled with the
   * limit as its signed cause; an idle driver with queued work has that work dropped by the
   * same recorded cancel, so nothing it was promised runs past the bound.
   */
  private limitReached(breach: RunLimitBreach): void {
    if (this.admissionClosed || this.shutdownPromise || this.phase.kind === "failed") return;
    if (this.phase.kind === "running" ? this.phase.abort.signal.aborted : !this.inbox.hasPending) return;
    try { this.limitCancel(breach); }
    catch (error) { this.notifyError(error); }
  }

  /** Every limit ending goes through here: the signed cancel, and admission closed to new work with the reason. */
  private limitCancel(breach: RunLimitBreach): void {
    this.limitEnding ??= breach;
    this.cancel(breach, { by: "run-limit" });
  }

  /** The limit that ended this run's work, or null: what a host reports instead of a silent stop. */
  get runLimitEnding(): RunLimitBreach | null { return this.limitEnding; }
  /** HP-28: SessionEnd for a host that closes without `shutdown()`; true when it must be awaited before sealing. */
  get sessionEndPending(): boolean { return this.sessionHooks.endPending; }
  endSession(reason: string): Promise<void> { return this.sessionHooks.end(reason); }
  /** The last turn-guard stop (repeated call, malformed responses, denials); it ended a turn, not the run. */
  get turnGuardEnding(): RunLimitBreach | null { return this.guards.trip; }

  private async observeExtensions(event: NativeExtensionHookEvent, signal?: AbortSignal): Promise<void> {
    // Observer failures, including reporting failures, cannot veto the signed turn or its seal.
    try {
      for (const report of await this.stepInit.tools.extensionHooks?.observe(event, signal) ?? []) {
        if (this.phase.kind !== "running" || this.phase.turn !== event.turn || (event.step !== undefined && this.phase.step !== event.step)) continue;
        try { this.head = this.session.recordProjectedEvidence({ eventType: "metric", payload: JSON.stringify(report), meta: { nativeExtensionHook: report } }); }
        catch { /* The bounded manager report remains available; observation never owns turn closure. */ }
      }
    } catch { /* Isolate the observer adapter as well as each confined handler. */ }
  }

  get status(): AgentStatus {
    return this.phase.kind;
  }

  /** Disposal closes admission before any asynchronous cleanup starts. */
  get disposed(): boolean { return this.admissionClosed; }

  get sessionId(): string {
    return this.session.sessionId;
  }

  /**
   * Route input to an inbox lane and optionally wake the driver.
   *
   * Waking input cannot join an activity that is already aborting — it would be
   * claimed by a turn on its way out — so it starts the next turn instead. The
   * classification is captured BEFORE the insertion so that a cancel triggered
   * re-entrantly by an observer of the insertion cannot reclassify it.
   */
  send(text: string, target: InboxTarget, wakeup: boolean, images?: readonly NativeImageInput[], clientRequestId?: string): InboxReceipt {
    return this.enqueue(text, target, wakeup, images, undefined, undefined, clientRequestId);
  }

  /** Preserve the same lane, wake, abort-demotion and durable admission machinery. */
  sendParts(parts: readonly NativeInputPart[], target: InboxTarget, wakeup: boolean, clientRequestId?: string): InboxReceipt {
    return this.enqueue("", target, wakeup, undefined, parts, undefined, clientRequestId);
  }

  sendAudioParts(parts: readonly NativeAudioPart[], target: InboxTarget, wakeup: boolean, clientRequestId?: string): InboxReceipt {
    return this.enqueue("", target, wakeup, undefined, undefined, parts, clientRequestId);
  }

  private enqueue(text: string, target: InboxTarget, wakeup: boolean, images?: readonly NativeImageInput[], parts?: readonly NativeInputPart[], audioParts?: readonly NativeAudioPart[], clientRequestId?: string): InboxReceipt {
    this.assertUsable();
    const wakingAfterAbort =
      wakeup && this.phase.kind === "running" && this.phase.abort.signal.aborted;
    const resolved: InboxTarget = wakingAfterAbort && target === "next-step" ? "next-turn" : target;
    const receipt = this.inbox.insert(resolved, text, originFor(target, wakeup), {
      wake: wakeup,
      demotedFrom: wakingAfterAbort ? target : null,
      ...(target === "next-step" && wakeup && images === undefined && parts === undefined && audioParts === undefined ? { steering: this.steering.legacy(this.phase.kind === "running" ? this.phase.turn || null : null) } : {}),
      ...(images === undefined ? {} : { images }),
      ...(parts === undefined ? {} : { parts }),
      ...(audioParts === undefined ? {} : { audioParts }),
      ...(clientRequestId === undefined ? {} : { clientRequestId })
    });
    // A retry may wake its still-pending original admission, never an already consumed effect.
    if (wakeup && (clientRequestId === undefined || [...this.inbox.nextTurn, ...this.inbox.nextStep].some(message => message.messageId === receipt.messageId))) this.wakeDriver(wakingAfterAbort);
    return receipt;
  }

  /** Queue a prompt that gets its own turn, and wake the driver. */
  followup(text: string, images?: readonly NativeImageInput[], clientRequestId?: string): InboxReceipt {
    return this.send(text, "next-turn", true, images, clientRequestId);
  }

  followupParts(parts: readonly NativeInputPart[], clientRequestId?: string): InboxReceipt {
    return this.sendParts(parts, "next-turn", true, clientRequestId);
  }

  followupAudioParts(parts: readonly NativeAudioPart[], clientRequestId?: string): InboxReceipt {
    return this.sendAudioParts(parts, "next-turn", true, clientRequestId);
  }

  /** Remove one pending submission without cancelling the active turn or sibling inputs. */
  withdraw(messageId: string): boolean {
    this.assertUsable();
    return this.inbox.withdraw(messageId);
  }

  /** Steer the nearest step boundary. An idle driver starts a turn for it. */
  steer(text: string): InboxReceipt {
    return this.send(text, "next-step", true);
  }

  bindSteeringOwner(owner: SteeringOwner): void { this.steering.bindOwner(owner); }

  /** Host surfaces hold the active writer and can address only its current turn. */
  async steerOwned(text: string, owner: SteeringOwner, revalidate?: () => boolean): Promise<SteeringResult> {
    this.assertUsable();
    return this.steering.admit(text, owner, revalidate);
  }

  /** Queue model-facing context for the nearest step boundary WITHOUT waking. */
  inject(text: string): InboxReceipt {
    return this.send(text, "next-step", false);
  }

  /**
   * Stop the active turn, and — unless `keepInbox` — drop pending work.
   *
   * The REQUEST is recorded before anything unwinds. If the process dies during
   * the unwind, this row is the only thing that will ever say who stopped the
   * agent: the `turn/end` would then be written by crash repair, which knows
   * nothing about the request and honestly reports `interrupted`.
   *
   * A failure to record the request never blocks the abort. Safety does not
   * depend on the row; only ATTRIBUTION does, and an agent that could not be
   * stopped because its log was unwritable would be a worse outcome than a stop
   * whose requester is unnamed.
   */
  cancel(cause: TurnCancelCause, options: CancelOptions = {}): void {
    if (!isTurnCancelCause(cause)) {
      throw new Error("AgentDriver.cancel: a cancellation must name its cause");
    }
    const boundedCause = canonicalTurnCancelCause(cause);
    const keepInbox = options.keepInbox === true;
    try {
      this.head = this.session.recordLoopEvent({
        kind: "cancel",
        cause: boundedCause,
        keepInbox,
        requestedBy: options.by ?? "local",
        observedHeadEventId: this.head?.eventId ?? null,
        phase: this.phase.kind
      });
    } catch (error: unknown) {
      this.shutdownErrors?.push(error instanceof Error ? error.message : String(error));
      this.notifyError(error);
    }
    try {
      if (!keepInbox) this.inbox.clear();
    } finally {
      // A failed queue splice must never prevent the active work from seeing its stop signal.
      if (this.phase.kind === "running") {
        if (!keepInbox) this.phase.wakeRequested = false;
        // The bounded cause IS the abort reason, so the turn's catch reads back exactly what was recorded.
        this.phase.abort.abort(boundedCause);
      }
    }
  }

  /**
   * Settle when no driver activity remains.
   *
   * Re-reads the activity promise after each await because a latched wake can
   * replace the driver this caller was following; without the loop, `whenIdle`
   * would return while the replacement was still running.
   */
  async whenIdle(): Promise<void> {
    let activity: Promise<void>;
    do {
      activity = this.activityDone;
      await activity;
    } while (activity !== this.activityDone);
  }

  /** Stop admission, cancel owned work and return an immutable, bounded local outcome snapshot. */
  shutdown(options: { readonly timeoutMs?: number } = {}): Promise<AgentShutdownResult> {
    if (this.shutdownPromise) return this.shutdownPromise;
    const timeoutMs = shutdownTimeoutMs(options.timeoutMs);
    // Publish before cancellation observers can call shutdown or enqueue re-entrantly.
    let resolve!: (result: AgentShutdownResult) => void;
    this.shutdownPromise = new Promise(settle => { resolve = settle; });
    const turn = this.phase.kind === "idle" ? null : this.phase.turn || null;
    const queued = [...this.inbox.nextStep, ...this.inbox.nextTurn].map(message => message.messageId);
    const errors: string[] = [];
    this.shutdownErrors = errors;
    if (this.phase.kind === "failed") errors.push(String(this.phase.cause instanceof Error ? this.phase.cause.message : this.phase.cause));
    if (this.phase.kind !== "failed" && (this.phase.kind === "running" || this.inbox.hasPending)) {
      try { this.cancel({ kind: "disposed" }, { by: "native-shutdown" }); }
      catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    }
    void this.finishShutdown(turn, queued, errors, timeoutMs).then(resolve);
    return this.shutdownPromise;
  }

  private async finishShutdown(turn: number | null, queued: readonly string[], errors: string[], timeoutMs: number): Promise<AgentShutdownResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      timedOut = await Promise.race([this.whenIdle().then(() => false), new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(true), timeoutMs);
      })]);
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
    finally { clearTimeout(timer); this.shutdownErrors = undefined; }
    if (timedOut) errors.push("Native shutdown timed out; owned work may still be running.");
    else await this.sessionHooks.end("shutdown"); // before the host seals the session; observe-only, never throws
    if (this.phase.kind === "failed" && errors.length === 0) errors.push("Native shutdown left an incomplete turn; recovery is required.");
    const pending = [...this.inbox.nextStep, ...this.inbox.nextTurn].map(message => message.messageId);
    return shutdownResult({ sessionId: this.sessionId, readEvents: () => this.session.readEvents(), driverStatus: this.status,
      idle: this.phase.kind === "idle", turn, timedOut, queued, pending, errors });
  }


  /**
   * Close admission, request cancellation, and wait a bounded time for logical
   * work to settle. False is unconfirmed cleanup; the host must not seal it as
   * clean or reuse this driver. Producer cleanup belongs to its resource owner.
   */
  dispose(graceMs = Math.min(30_000, Math.max(1_000, this.config.toolAbandonGraceMs + 1_000))): Promise<boolean> {
    if (this.disposal) return this.disposal;
    if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > 30_000) throw new RangeError("Driver disposal grace must be between 0 and 30000 ms.");
    this.admissionClosed = true;
    if (this.deadline !== null) clearTimeout(this.deadline);
    let settle!: (confirmed: boolean) => void;
    // Reserve before cancellation emits any row or observer notification.
    this.disposal = new Promise<boolean>(resolve => { settle = resolve; });
    const timer = setTimeout(() => settle(false), graceMs);
    if (this.phase.kind !== "failed" && (this.phase.kind === "running" || this.inbox.hasPending)) {
      try { this.cancel({ kind: "disposed" }, { by: "host:dispose" }); }
      catch { if (this.phase.kind === "running") this.phase.abort.abort({ kind: "disposed" }); }
    }
    void this.whenIdle().then(() => { clearTimeout(timer); settle(true); }, () => { clearTimeout(timer); settle(false); });
    return this.disposal;
  }

  private assertUsable(): void {
    if (this.admissionClosed) throw new Error("AgentDriver is disposed: new work is refused");
    if (this.shutdownPromise) throw new Error("AgentDriver is shut down; admission is stopped.");
    if (this.limitEnding !== null) throw new Error(`AgentDriver run limit reached (${this.limitEnding.condition}:${this.limitEnding.bound}); new work is refused.`);
    if (this.phase.kind === "failed") {
      throw new Error(
        "AgentDriver is in a terminal failed state: session evidence or pending context requires operator recovery"
      );
    }
  }

  private setPhase(next: Phase): void {
    const before = this.status;
    this.phase = next;
    if (this.status !== before) this.hooks.notify({ kind: "status", status: this.status });
  }

  private requireRunning(): Extract<Phase, { kind: "running" }> {
    if (this.phase.kind !== "running") {
      throw new Error(`AgentDriver: expected a running driver, found "${this.phase.kind}"`);
    }
    return this.phase;
  }

  private notifyError(error: unknown): void {
    const turn = this.phase.kind === "running" ? this.phase.turn : 0;
    const step = this.phase.kind === "running" ? this.phase.step : 0;
    this.hooks.notify({ kind: "error", turn, step, error });
  }

  /**
   * Start a driver, or latch the wake behind one that is already aborting.
   *
   * A wake that arrives while idle always opens its turn boundary, even if its
   * message is cleared before the claim: the boundary is what the sender was
   * promised. A wake that arrives against an aborting driver is latched and
   * replayed at convergence — unless the cancel cause is `disposed`, because
   * teardown must never wait on a model turn.
   */
  private wakeDriver(wakeAfterAbort = false): void {
    if (this.admissionClosed || this.shutdownPromise || this.phase.kind === "failed") return;
    if (this.phase.kind === "running") {
      const reason: unknown = this.phase.abort.signal.reason;
      const disposed = isTurnCancelCause(reason) && reason.kind === "disposed";
      if (!disposed && wakeAfterAbort) this.phase.wakeRequested = true;
      return;
    }
    const driver = withResolvers();
    this.activityDone = driver.promise;
    this.setPhase({
      kind: "running",
      abort: new AbortController(),
      turn: this.phase.lastTurn,
      step: 0,
      wakeRequested: false
    });
    this.kick().then(driver.resolve, driver.resolve);
  }

  /** The driver boundary: turns run until none is left, and nothing escapes. */
  private async kick(): Promise<void> {
    try {
      while (await this.runTurn()) {
        // Each iteration is one turn; runTurn says whether another is owed.
      }
    } catch {
      // Reported failures and cancellations are contained here. They were already
      // recorded as signed rows and surfaced through `notify`; rethrowing would
      // only reject a promise nobody is holding.
    } finally {
      if (this.phase.kind === "running") {
        const { turn, wakeRequested } = this.phase;
        this.setPhase({ kind: "idle", lastTurn: turn });
        if (wakeRequested && this.inbox.hasPending) this.wakeDriver();
      }
    }
  }

  /**
   * One turn. Returns whether another is owed.
   *
   * The structure — and in particular which statements sit inside which `try` —
   * is dsh's, kept deliberately: the two finallys are what make a cancelled turn
   * balanced, and moving either one changes what a cancelled log looks like.
   */
  private async runTurn(): Promise<boolean> {
    const phase = this.requireRunning();
    const { signal } = phase.abort;
    signal.throwIfAborted();
    // Before the turn opens: a turn beyond the bound is never started, and the refusal is the
    // same signed `loop/cancel` a live breach writes, with the queued work it dropped.
    const refused = this.limits?.turnAllowed(this.session.turnsStarted + 1) ?? null;
    if (refused !== null) {
      this.limitCancel(refused);
      return false;
    }

    const turnRef = this.session.startTurn({ trigger: triggerForNextTurn(this.inbox, phase.turn), ...this.turnChecks.marker });
    this.head = turnRef;
    phase.turn = turnRef.turn;
    this.steering.open(turnRef.turn, signal);
    this.guards.reset();
    let ending: TurnEnding | null = null;
    let target: InboxTarget = "next-turn";
    let validation: NativeValidationTurn | undefined;
    let repair: NativeValidationRepair | undefined;
    const repairContextIds = new Set<string>();
    const acceptRepairContext = (text: string): void => {
      repair?.assertReady();
      repairContextIds.add(this.inbox.insert("next-step", text, "tool", { wake: false, demotedFrom: null }).messageId);
    };
    try {
      this.turnChecks.begin(turnRef.turn);
      if (this.validation?.repair && this.validation.repair.maxRounds > 0)
        repair = new NativeValidationRepair(this.session, this.validation, this.validation.repair, signal, turnRef.turn);
      if (this.validation) validation = new NativeValidationTurn({ session: this.session, tools: this.stepInit.tools,
        plan: this.validation, turn: turnRef.turn, ...(repair === undefined ? {} : { round: 0 }), signal, abandonGraceMs: this.config.toolAbandonGraceMs });
      // Inside the try, NOT between startTurn and it. The turn/start row is
      // already durable at this point, so an observer that throws here would
      // otherwise leave a turn/start with no turn/end — the truncated turn this
      // whole finally exists to make impossible. A hook is untrusted code; it
      // must not be able to strand a turn just by failing.
      await this.sessionHooks.start(turnRef.turn, signal);
      this.hooks.notify({ kind: "turn-start", turn: turnRef.turn });
      await this.observeExtensions({ kind: "turn-start", turn: turnRef.turn }, signal);

      while (true) {
        signal.throwIfAborted();
        const step = phase.step + 1;
        if (step > this.config.maxStepsPerTurn) {
          ending = { reason: "max_steps" };
          break;
        }

        const prepare = () => this.preStep(target, turnRef.turn, step, repair?.active ? repair.signal : signal);
        const decision = await (repair?.active ? repair.waitForHook(prepare) : prepare());
        if (decision.kind === "reject") {
          ending = { reason: "blocked" };
          return false;
        }
        // A turn that has already decided how it ends, and claimed nothing new,
        // is finished.
        if (ending !== null && decision.messages.length === 0) break;
        // A waking message that was cleared before the claim still owns the turn
        // boundary it was promised — but it spends no model call.
        if (phase.step === 0 && decision.messages.length === 0) {
          ending = { reason: "complete" };
          return false;
        }

        // A person's message reaching the turn is a reason to repeat a call: the repeat counts start again.
        if (decision.messages.some(message => sentByPerson(message) && !this.inbox.steeringOf(message.messageId))) this.guards.clearRepeats();
        signal.throwIfAborted();
        const left = makeRoomForPictures(this.stepInit, decision.messages, turnRef.turn);
        if (left > 0) this.hooks.notify({ kind: "compaction", turn: turnRef.turn, step, eventIds: [], message: `${left} older picture(s) left the memory of the AI, so that the new ones fit into one request` });
        this.head = this.session.startStep();
        phase.step = step;
        this.hooks.notify({ kind: "step-start", turn: turnRef.turn, step });
        await this.observeExtensions({ kind: "step-start", turn: turnRef.turn, step }, signal);

        let stopReason: string | null = null;
        let usage: TokenUsage | null = null;
        let noPicture = false, overflow: unknown = null; // HP-05: a context-window refusal this turn may compact for once
        try {
          for (const message of decision.messages) {
            if (message.audioParts !== undefined) {
              this.head = recordNativeAudioMessage(this.session, message);
              continue;
            }
            if (message.parts !== undefined) {
              this.head = recordNativeOrderedMessage(this.session, message);
              continue;
            }
            // The signed inbox already records an image-only input's empty text.
            // Do not manufacture an empty provider text block beside its image;
            // historical rows/encoders and ordinary text-only behavior stay intact.
            if (message.text.length > 0 || !message.images?.length) {
              // Context a tool supplied reaches the model as the tool's data, never with the user's authority.
              const ownedSteer = this.inbox.steeringOf(message.messageId)?.projection === "identified";
              this.head = this.session.recordUserMessage(message.origin === "tool" ? fenceToolContext(message.text) : message.text,
                undefined, ownedSteer ? message.messageId : undefined);
              this.steering.projectedUser(message.messageId, this.head.eventId);
              if (message.contextSnapshot === true) recordDeliveredContext(this.session, this.head, { turn: turnRef.turn, step });
            }
            this.head = recordNativeImageMessage(this.session, message) ?? this.head;
          }
          const init = repair?.active ? { ...repair.stepInit(this.stepInit), acceptContext: acceptRepairContext, acceptPicture: undefined } : this.stepInit;
          const outcome = await runStep(this.steering.bindRequest(init, () => this.guards.clearRepeats()),
            turnRef.turn, step, repair?.active ? repair.signal : signal);
          stopReason = outcome.stopReason;
          usage = outcome.usage;
          // `max_tokens` is sticky: once any step hit the ceiling, a later step
          // that completes normally must not downgrade the turn's outcome.
          if (ending === null || ending.reason !== "max_tokens") ending = outcome.ending;
        } catch (error: unknown) {
          stopReason = signal.aborted ? "cancelled" : "error";
          noPicture = !signal.aborted && !repair?.active && this.pictures.refused(error, decision.messages);
          if (!noPicture && (signal.aborted || repair?.active || this.compactor?.canRecover(error, turnRef.turn) !== true)) throw error;
          overflow = error;
        } finally {
          // ALWAYS. This is what keeps a cancelled turn balanced at step
          // granularity, and it is the shape crash repair also produces.
          this.head = this.session.endStep({ stopReason, usage });
          // Accounted in the finally, so a failed step's missing usage is remembered (fail closed) even as it throws.
          this.limits?.recordUsage(usage);
          this.hooks.notify({ kind: "step-end", turn: turnRef.turn, step });
          this.hooks.notify(contextNotification(turnRef.turn, step, usage, this.config.compaction?.contextWindowTokens ?? null));
          await this.observeExtensions({ kind: "step-end", turn: turnRef.turn, step }, signal);
        }

        // The ordered turn policies read what `step/end` just committed: a run limit cancels the turn and closes
        // admission; a guard ends only this turn, keeping queued work. Both before any further request.
        const stop = signal.aborted ? null : firstStop(this.policies);
        if (overflow !== null && stop !== null) throw overflow; // a limit leaves the overflow terminal, as before
        if (stop?.scope === "run") this.limitCancel(stop.cause);
        else if (stop?.scope === "turn") this.cancel(stop.cause, { by: "turn-guard", keepInbox: true });
        signal.throwIfAborted();
        if (noPicture) { this.pictures.takeBack(decision.messages); target = "next-step"; continue; }
        if (overflow !== null) {
          await this.compactor!.recoverOverflow(turnRef.turn, step, overflow, signal, () => firstStop(this.policies) === null && step < this.config.maxStepsPerTurn);
          target = "next-step";
          continue;
        }
        // Between steps only, after `step/end` committed the usage it measures. A
        // summary step it runs takes the next step number, so keep ours in line.
        if (!repair?.active && this.compactor !== null && this.head !== null) {
          phase.step += await this.compactor.afterStep(turnRef.turn, step, this.head.eventId, usage, signal, ending === null);
        }
        // A listener that objects to the turn stopping says so by steering; the
        // inbox is re-read after it runs, so listener ORDER cannot change the
        // outcome.
        if (ending !== null && !this.inbox.hasContinuingInput) {
          const stopping = () => this.hooks.turnStopping({ turn: turnRef.turn, signal: repair?.active ? repair.signal : signal });
          await (repair?.active ? repair.waitForHook(stopping) : stopping());
          signal.throwIfAborted();
        }
        if (repair?.active) repair.assertReady();
        if (ending !== null && !this.inbox.hasContinuingInput) {
          if (ending.reason === "complete" && this.validation) {
            validation ??= new NativeValidationTurn({ session: this.session,
              tools: repair?.active ? repair.validationTools(this.stepInit.tools) : this.stepInit.tools, plan: this.validation,
              turn: turnRef.turn, signal: repair?.active ? repair.signal : signal, abandonGraceMs: this.config.toolAbandonGraceMs,
              ...(repair === undefined ? {} : { round: repair.round }) });
            await validation.run(phase.step);
            const feedback = repair?.next(validation.results, this.stepInit.tools, this.config.maxStepsPerTurn - phase.step);
            if (feedback) {
              acceptRepairContext(feedback);
              validation = undefined;
              ending = null;
              target = "next-step";
              continue;
            }
          } else if (ending.reason === "complete") {
            const feedback = await this.turnChecks.atStop(turnRef.turn, phase.step, this.stepInit.tools, signal);
            if (feedback !== null) {
              acceptRepairContext(feedback);
              ending = null;
              target = "next-step";
              continue;
            }
          }
          break;
        }
        target = "next-step";
      }
    } catch (error: unknown) {
      if (signal.aborted) {
        ending = { reason: "cancelled", cause: cancelCauseOf(signal) };
        throw error;
      }
      if (error instanceof NativeValidationRepairStop || repair?.signal.aborted) ending = { reason: "complete" };
      else {
        ending = { reason: "error", error };
        noteOverflowOutage(this.session, error); // a final overflow only: a recovered one is not a provider outage
        this.notifyError(error);
        throw error;
      }
    } finally {
      let cleanupFailure: { error: unknown } | undefined;
      try { for (const id of repairContextIds) this.inbox.cancelNextStep(id); }
      catch (error) { cleanupFailure = { error }; ending = { reason: "error", error }; this.notifyError(error); }
      let finishErrored = false;
      try { repair?.finish(ending?.reason ?? "incomplete"); validation?.finish(signal.aborted ? "cancelled" : `turn-${ending?.reason ?? "incomplete"}`); }
      catch (error) { finishErrored = true; ending = { reason: "error", error }; this.notifyError(error); }
      try { await this.stepInit.tools.recheckShellCleanup?.(turnRef.turn); }
      catch (error) { cleanupFailure = { error }; ending = { reason: "error", error }; this.notifyError(error); }
      try { await this.steering.close(ending?.reason ?? "incomplete"); }
      catch (error) { cleanupFailure = { error }; ending = { reason: "error", error }; this.notifyError(error); }
      // HP-04: always the last row before turn/end, so the turn's seal covers it; a failed finish above reads check-errored.
      try { this.turnChecks.record(turnRef.turn, this.stepInit.tools, finishErrored); }
      catch (error) { ending = { reason: "error", error }; this.notifyError(error); }
      await this.closeTurn(turnRef.turn, ending, signal);
      // Stopped at a request that passed a limit: the record says so now, and not only when the next question comes.
      const over = signal.aborted && this.limitEnding === null && this.phase.kind === "running" ? this.limits?.recordCost() ?? null : null;
      if (over !== null && over.unmeasured !== true) this.limitCancel(over);
      if (cleanupFailure !== undefined) {
        this.setPhase({ kind: "failed", cause: cleanupFailure.error, turn: turnRef.turn });
      }
    }

    if (this.status === "failed" || !this.inbox.hasPending) return false;
    // A fresh controller makes any latch on the old one stale: the live driver
    // claims the queue itself rather than replaying a wake for work it can see.
    phase.abort = new AbortController();
    phase.wakeRequested = false;
    phase.step = 0;
    return true;
  }

  /**
   * Close the turn, then seal it.
   *
   * Two calls, because `endTurn` records how the turn finished and `sealTurn`
   * commits the Merkle window over everything in it — and only the seal releases
   * the spine's turn slot. If the closer cannot be written the driver stops for
   * good and does NOT seal: see this module's header for why an unsealed open
   * turn is the honest outcome there.
   */
  private async closeTurn(turn: number, ending: TurnEnding | null, signal: AbortSignal): Promise<void> {
    // Unreachable: every exit above assigns an ending. Kept, and labelled, so
    // that a future edit which introduces an unassigned path produces a signed
    // `error` turn a reader can find rather than a crash inside a finally.
    const resolved: TurnEnding = ending ?? {
      reason: "error",
      error: new Error("agent loop: turn ended with no ending assigned")
    };
    try {
      this.head = this.session.endTurn(toTurnEndParams(resolved));
    } catch (error: unknown) {
      this.setPhase({ kind: "failed", cause: error, turn });
      this.notifyError(error);
      return;
    }
    this.hooks.notify({ kind: "turn-end", turn, ending: resolved });
    await this.observeExtensions({ kind: "turn-end", turn }, signal);
    try {
      this.head = this.session.sealTurn();
    } catch (error: unknown) {
      this.setPhase({ kind: "failed", cause: error, turn });
      this.notifyError(error);
    }
  }

  /** Claim a batch, then let listeners decide whether the step is entered (claimAndDecide says why in this order). */
  private async preStep(target: InboxTarget, turn: number, step: number, signal: AbortSignal): Promise<PreStepDecision> {
    const { decision, vetoRow } = await claimAndDecide({ inbox: this.inbox, hooks: this.hooks, session: this.session }, target, turn, step, signal);
    if (vetoRow !== null) this.head = vetoRow;
    return decision;
  }
}
