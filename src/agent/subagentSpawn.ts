import { realpathSync } from "node:fs";
import { mintDelegationPacketAsync, UnsignablePacketError } from "../fleet/delegationPacket.js";
import { removeHandoffPacketIfCurrent, type HandoffPacket } from "../fleet/handoffPacket.js";
import { parseDelegationScope } from "./delegationScope.js";
import { parseSubagentStopConditions } from "./subagentStopConditions.js";
import { READ_ONLY_TOOLS } from "./turnVerification.js";
import { writeDelegationEvidence, mintNativeDelegationReceipt } from "./delegationEvidenceWriter.js";
import type { ActionClass } from "../types.js";
import {
  DEFAULT_MAX_DELEGATION_DEPTH,
  delegateTo,
  type DelegationIdentity
} from "./delegationIdentity.js";
import type { LoopEventRecord } from "../session/loopEventMeta.js";
import type { AgentDefinition, AgentDefinitionBinding } from "./agentDefinitions.js";

/**
 * Spawning one in-process child, with the governance that makes it safe (P6.1a).
 *
 * THE ONE RULE THIS MODULE EXISTS TO ENFORCE. A child's toolset is built with
 * `governedAs` — the ROOT's id — never with the child's own name. Both of AMC's
 * per-agent mechanisms key on that id and both were measured before this was
 * written:
 *
 *   `budgetForAgent` falls back to the `default` LIMITS for an unknown id while
 *   `budgetUsageSnapshot` counts USAGE filtered by `meta.agentId`, so a fresh
 *   name means full limits and zero spend.
 *
 *   `ToolRegistry` resolves guard scopes with `this.scopes.get(agentId)`, and
 *   scopes are where guards NARROW the global layer, so a fresh name sheds every
 *   restriction the parent had.
 *
 * Pass `runAs` to a toolset and "spawn a child" becomes how you reset a budget
 * and drop a restriction. `SubagentRunContext.toolsetAgentId` is the only id this
 * module hands out, and it is always `identity.governedAs`.
 *
 * WHY THE CHILD'S EXECUTOR IS INJECTED. Running a real child needs an LLM, a
 * route and a session. Injecting the runner keeps every governance property —
 * depth, signing, the toolset id, the evidence pair — testable without a model,
 * which is what makes them testable at all.
 *
 * ORDER IS THE SAFETY PROPERTY. Refuse, then authorise, then announce, then run.
 * A capacity refusal writes an admission audit, never a packet; an unsignable
 * packet leaves no file and no row; and
 * `delegation-completed` is only ever written for a child that was announced,
 * so a rolled-back spawn cannot emit a completion for a delegation nobody saw.
 */

/** What the runtime hands a child executor. */
export interface SubagentRunContext {
  /** Whether the runner should keep the child alive after its first turn. */
  readonly continuable: boolean;
  /**
   * The id the child's toolset, budgets and guard scopes must use.
   *
   * ALWAYS `identity.governedAs`. Never `identity.runAs`. See the module note.
   */
  readonly toolsetAgentId: string;
  readonly identity: DelegationIdentity;
  /** The child's own session. A child is never a second writer on the parent's. */
  readonly childSessionId: string;
  /** Current goal progress supplied by the owning schedule runner; never read from model arguments. */
  readonly getGoal?: () => unknown;
  readonly goal: string;
  /** The signed delegation packet that authorized this child; its authorization records name it as their parent. */
  readonly packetId?: string;
  /**
   * The lease of the run that spawned this child (P2-25), passed explicitly from the parent's composition, never looked
   * up by a name the model chose. Absent for a child of the root run, whose parent lease is the runner's own.
   */
  readonly parentLeaseToken?: string;
  /**
   * The action classes this child is authorised for, validated.
   *
   * Absent means unrestricted, which is deliberately distinct from an empty
   * list -- that is refused upstream, because an operator who writes a scope
   * naming nothing means the opposite of "no restriction". The runner is what
   * binds it; see ./delegationScope.ts for why the signed packet alone did not.
   */
  readonly delegationScope?: readonly ActionClass[];
  /** Validated frozen declarations, also available to descendant composition. */
  readonly stopConditions?: readonly string[];
  /** The definition this child was narrowed by (SH-ORCH-01); its packet constraints name the same digest. */
  readonly agentDefinition?: AgentDefinitionBinding;
  /** The operator's admitted definitions, handed on so a child can name a role for its own children. */
  readonly definitions?: ReadonlyMap<string, AgentDefinition>;
  /**
   * Aborted when the parent gives up, a lifetime timeout expires, or an active
   * child is released. The same signal covers all continued invocations.
   *
   * A runner that ignores it is not stopped by anything here — the signal is a
   * request, not a kill. What the spawn guarantees is the ACCOUNTING: the
   * delegation settles either way, and the reason says which happened.
   */
  readonly signal?: AbortSignal;
  /** The runner says when a person begins and ends to think about a question of this child. That time does not count for `timeout-ms`. */
  readonly personThinks?: (thinks: boolean) => void;
}

/**
 * A child that is still alive and can take more work.
 *
 * Present only when the runner was asked to keep the child. Its existence is
 * what defers `delegation-completed`: a child that can still be asked something
 * has not finished, and writing its completion when its first turn went quiet
 * would close a delegation that is still open.
 */
export interface SubagentContinuation {
  /** Post more work into the child's inbox and run it to quiescence. */
  continue(text: string): Promise<SubagentRunResult>;
  /** Release the child. Called by the handle, which is idempotent. */
  close(): void | Promise<void>;
}

/** What the child executor reports back. `text` is the CHILD's own words. */
export interface SubagentRunResult {
  readonly ok: boolean;
  /** The child's output, folded from its own session. Never the runtime's summary. */
  readonly text: string;
  /** Only when `ok` is false. The runtime quotes this in its own account. */
  readonly reason?: string;
  /** Set when the child is continuable and still holding its session. */
  readonly continuation?: SubagentContinuation;
}

/**
 * Runs one child. A runner may DECLARE what hook control it installs on the
 * child (`createDriverRunner` does: "inherited" when built on the parent's
 * control, "none" otherwise). A runner that declares nothing — an injected or
 * foreign runner — is recorded as such in the PARENT's session by
 * `spawnSubagent`, so the absence of inherited control is never silent.
 */
export interface SubagentRunner {
  (ctx: SubagentRunContext): Promise<SubagentRunResult>;
  readonly hookControl?: "inherited" | "none";
}

export interface SubagentRequest {
  /** Names the child for evidence. Cannot affect what governs it. */
  readonly runAs: string;
  readonly goal: string;
  readonly delegationScope?: readonly string[];
  /** max-turns:N and/or timeout-ms:N; validated and enforced before dispatch. */
  readonly stopConditions?: readonly string[];
  /**
   * Keep the child alive after its first turn goes quiet.
   *
   * A continuable child holds its session open, so its `delegation-completed`
   * is deferred until the parent releases it. A parent that never does leaves an
   * unmatched `delegation-started`, which is the honest signature of a
   * delegation nobody closed — not something to paper over.
   */
  readonly continuable?: boolean;
  /** Set by `applyAgentDefinition`, never from model text: the request is already narrowed when this is present. */
  readonly agentDefinition?: AgentDefinitionBinding;
}

/**
 * A live child a parent can keep talking to.
 *
 * `close` is idempotent because the parent may release a child on a path that
 * also unwinds — a second completion row for one delegation would make the log
 * say it ended twice.
 */
export interface SubagentHandle {
  readonly identity: DelegationIdentity;
  readonly childSessionId: string;
  readonly packetId: string;
  /** More work, through the inbox and nowhere else. */
  continue(text: string): Promise<SubagentRunResult>;
  /** Account for the delegation and release the child. Safe to call twice. */
  close(settledAs: DelegationSettlement, reason: string): void | Promise<void>;
  /** True once the delegation stops taking work; close still waits for cleanup and lineage. */
  readonly settled?: boolean;
}

/** How the runtime saw a delegation end. */
export type DelegationSettlement = "reported" | "refused" | "failed" | "cancelled";

/** The minimum this module needs of a session. */
export interface DelegationRecorder {
  /** Stable owning session identity; recorder identity isolates injected writers without one. */
  readonly sessionId?: string;
  recordLoopEvent(record: LoopEventRecord): unknown;
  /**
   * Where the settled delegation's scoreable projection is written.
   *
   * REQUIRED, not optional. Optional would mean a recorder without it silently
   * drops the projection, and a caller cannot tell the difference between
   * "there was nothing to record" and "the evidence went nowhere" -- the same
   * shape as the `toolset-<agentId>` default this codebase has just finished
   * deleting. Every production caller already holds a `SessionService`, which
   * has the method; the cost is confined to the fakes in tests, which is where
   * an unimplemented contract belongs if it is going to be unimplemented
   * anywhere.
   */
  recordProjectedEvidence(row: {
    readonly eventType: "audit" | "metric" | "stdout";
    readonly payload: string;
    readonly meta: Record<string, unknown>;
  }): unknown;
}

/** How a delegation ends that a person stopped by itself, while its parent went on. The parent AI reads these words too. */
export const STOPPED_BY_A_PERSON = "A person stopped this helper.";
/** How the reason begins when a helper was refused before it had a record of its own. */
export const NOT_STARTED = "The helper did not start: ";
/** The delegations that run now, each by the session of its child, with what stops it. Whoever composes the run keeps it. */
export type RunningDelegations = Map<string, () => void>;

export interface SpawnSubagentInit {
  readonly workspace: string;
  readonly parent: DelegationIdentity;
  readonly request: SubagentRequest;
  readonly session: DelegationRecorder;
  readonly runner: SubagentRunner;
  /** The call of the parent's AI that hands the task over, for the record of the start. */
  readonly byCall?: string;
  /** Mints the child's session id. Injected so a test can pin it. */
  readonly mintSessionId: () => string;
  readonly maxDepth?: number;
  /** Root-wide active or reserved children, including descendants; operator configuration only. */
  readonly maxActiveChildren?: number;
  /** Aborted when the parent gives up. See `SubagentRunContext.signal`. */
  readonly signal?: AbortSignal;
  /**
   * How long to wait for a cancelled child to return before settling anyway.
   *
   * Waiting forever would let a runner that ignores its signal hold the parent
   * open; settling immediately would make the log claim the child ended when it
   * may still be running. So: ask, wait a bounded time, and record which of the
   * two actually happened.
   */
  readonly cancelGraceMs?: number;
  /** The spawning run's own lease (P2-25); see `SubagentRunContext.parentLeaseToken`. Absent at the root. */
  readonly parentLeaseToken?: string;
  /** Operator-admitted agent definitions, passed to the child's context for its own delegations. */
  readonly definitions?: ReadonlyMap<string, AgentDefinition>;
  readonly running?: RunningDelegations;
}

export type SubagentOutcome =
  | {
      readonly ok: true;
      readonly identity: DelegationIdentity;
      readonly packetId: string;
      readonly childSessionId: string;
      /** The CHILD's words. Kept separate from `settledReason` on purpose. */
      readonly childText: string;
      /**
       * Present exactly when the child is still alive.
       *
       * While it exists the delegation has NOT been accounted for — closing the
       * handle is what writes `delegation-completed`.
       */
      readonly handle?: SubagentHandle;
    }
  | {
      readonly ok: false;
      /** The RUNTIME's account. Never presented as the child's words. */
      readonly reason: string;
      /** Actual child output, when available; never the runtime's stop reason. */
      readonly childText?: string;
      /** Null when the delegation was refused before it was ever announced. */
      readonly packetId: string | null;
      /**
       * The child ran, but its release or its accounting is unconfirmed (cleanup unknown, or the completion or lineage
       * record failed): it may have acted, so a caller must not treat this as a delegation that did nothing.
       */
      readonly unknown?: true;
    };

/**
 * Spawn one child, or refuse.
 *
 * Capacity refusals write an admission audit, without an authorisation packet
 * or a started/completed pair for work that was never admitted.
 */
/** How long a cancelled child gets to return before the delegation settles anyway. */
export const DEFAULT_CANCEL_GRACE_MS = 5_000;

/** A grace expiry is an accounting boundary, never proof that execution stopped. */
const ABANDONED = Symbol("abandoned");

/** Remove listeners/timers on both races, and dispose resources returned too late. */
function settleWithin(
  running: Promise<SubagentRunResult>,
  signal: AbortSignal,
  graceMs: number,
  onLate: (result: SubagentRunResult) => void
): Promise<SubagentRunResult | typeof ABANDONED> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: SubagentRunResult | typeof ABANDONED): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => {
      if (timer === undefined && !settled) timer = setTimeout(() => finish(ABANDONED), graceMs);
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    void running.then(
      value => { if (settled) onLate(value); else finish(value); },
      (error: unknown) => {
        const failure = { ok: false, text: "", reason: `child threw: ${String(error)}` };
        if (settled) onLate(failure); else finish(failure);
      }
    );
  });
}

/** Concurrent children per root session, shared across delegate and workflow calls. */
export const DEFAULT_MAX_ACTIVE_CHILDREN = 8;

interface ChildAdmissionPool {
  readonly workspaceKey: string;
  readonly root: string | DelegationRecorder;
  readonly rootSessionId: string | null;
  limit: number;
  active: number;
}
// ponytail: process-local admission; use shared leases if child execution crosses processes.
const activeChildRoots = new Map<string, Map<string | DelegationRecorder, ChildAdmissionPool>>();
// Enumerable symbols survive trusted identity snapshots in workflowRunner, but
// never enter JSON/model arguments or signed evidence as mutable configuration.
const ROOT_CHILD_ADMISSION = Symbol("root child admission");
type AdmissionIdentity = DelegationIdentity & { readonly [ROOT_CHILD_ADMISSION]?: ChildAdmissionPool };

function childAdmissionRefused(init: SpawnSubagentInit, reason: string, pool?: ChildAdmissionPool): SubagentOutcome {
  init.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
    kind: "delegation/admission-refused", version: 1, settledAs: "refused", reason,
    governedAs: init.parent.governedAs, parentRunAs: init.parent.runAs, childRunAs: init.request.runAs,
    rootSessionId: pool?.rootSessionId ?? null, packetId: null,
    maxActiveChildren: pool?.limit ?? null, reservedChildren: pool?.active ?? null
  } });
  return { ok: false, reason, packetId: null };
}

function reserveChildAdmission(init: SpawnSubagentInit):
  | { readonly ok: true; readonly pool: ChildAdmissionPool; readonly release: () => void }
  | { readonly ok: false; readonly outcome: SubagentOutcome } {
  const configured = init.maxActiveChildren;
  if (configured !== undefined && (!Number.isSafeInteger(configured) || configured < 0)) {
    return { ok: false, outcome: childAdmissionRefused(init, "maxActiveChildren must be a non-negative safe integer") };
  }
  const workspaceKey = JSON.stringify([realpathSync(init.workspace), init.parent.governedAs]);
  const inherited = (init.parent as AdmissionIdentity)[ROOT_CHILD_ADMISSION];
  const ancestor = inherited?.workspaceKey === workspaceKey ? inherited : undefined;
  const root = ancestor?.root ?? init.session.sessionId ?? init.session;
  const roots = activeChildRoots.get(workspaceKey) ?? new Map<string | DelegationRecorder, ChildAdmissionPool>();
  const pool = roots.get(root) ?? ancestor ?? { workspaceKey, root,
    rootSessionId: init.session.sessionId ?? null, limit: configured ?? DEFAULT_MAX_ACTIVE_CHILDREN, active: 0 };
  pool.limit = Math.min(pool.limit, ancestor?.limit ?? pool.limit, configured ?? pool.limit);
  if (pool.active >= pool.limit) {
    return { ok: false, outcome: childAdmissionRefused(init,
      `delegation refused: maxActiveChildren=${pool.limit} reached for this root session (${pool.active} children active or reserved)`, pool) };
  }
  // Synchronous reservation precedes signing, so parallel awaits cannot over-admit.
  pool.active++;
  roots.set(root, pool);
  activeChildRoots.set(workspaceKey, roots);
  let released = false;
  return { ok: true, pool, release: () => {
    if (released) return;
    released = true;
    pool.active--;
    const current = activeChildRoots.get(workspaceKey);
    if (pool.active === 0 && current?.get(root) === pool) {
      current.delete(root);
      if (current.size === 0) activeChildRoots.delete(workspaceKey);
    }
  } };
}

export async function spawnSubagent(init: SpawnSubagentInit): Promise<SubagentOutcome> {
  // The signed packet and all later admissions use this snapshot, not mutable
  // caller arrays/configuration inspected again after an async runner returns.
  const { workspace, session, runner, mintSessionId, signal: parentSignal } = init;
  const parent = Object.freeze({ ...init.parent });
  const request = { ...init.request,
    ...(init.request.delegationScope === undefined ? {} : { delegationScope: Object.freeze([...init.request.delegationScope]) }) };
  const stops = parseSubagentStopConditions(request.stopConditions);
  if (!stops.ok) return { ok: false, reason: stops.reason, packetId: null };
  const maxDepth = init.maxDepth ?? DEFAULT_MAX_DELEGATION_DEPTH;
  const graceMs = init.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
  if (!Number.isSafeInteger(graceMs) || graceMs < 0 || graceMs > 2_147_483_647) {
    return { ok: false, reason: "cancelGraceMs must be an integer between 0 and 2147483647", packetId: null };
  }
  const derived = delegateTo(parent, request.runAs, maxDepth);
  if (!derived.ok) return { ok: false, reason: derived.reason, packetId: null };
  if (parentSignal?.aborted === true) {
    return { ok: false, reason: "parent gave up before the delegation was authorised", packetId: null };
  }
  let scopeClasses: readonly ActionClass[] | undefined;
  if (request.delegationScope !== undefined) {
    const parsed = parseDelegationScope(request.delegationScope);
    if (!parsed.ok) return { ok: false, reason: parsed.reason, packetId: null };
    scopeClasses = parsed.classes;
  }

  const admission = reserveChildAdmission({ ...init, workspace, parent, request, session });
  if (!admission.ok) return admission.outcome;
  const identity = Object.freeze({ ...derived.identity, [ROOT_CHILD_ADMISSION]: admission.pool });

  let packet: HandoffPacket;
  try {
    packet = await mintDelegationPacketAsync(workspace, { parent, child: identity, goal: request.goal,
      delegationScope: request.delegationScope, stopConditions: stops.conditions,
      ...(request.agentDefinition === undefined ? {} : { agentDefinition: request.agentDefinition }) }, { signal: parentSignal });
    if (parentSignal?.aborted) {
      removeHandoffPacketIfCurrent(workspace, packet);
      admission.release();
      return { ok: false, reason: "parent gave up before the delegation was authorised", packetId: null };
    }
  } catch (error) {
    admission.release();
    return { ok: false, reason: error instanceof UnsignablePacketError ? error.message : String(error), packetId: null };
  }
  const packetId = packet.packetId;
  let childSessionId: string;
  let startedRef: unknown;
  try {
    childSessionId = mintSessionId();
    // The runner of AMC takes away the tools outside the scope, and outside the list of the kind of helper. Another program keeps its own tools, so it never counts as one that only reads.
    const readsOnly = runner.hookControl !== undefined && (scopeClasses?.every(one => one === "READ_ONLY") === true
      || request.agentDefinition?.tools?.every(tool => READ_ONLY_TOOLS.has(tool)) === true);
    startedRef = session.recordLoopEvent({ kind: "delegation-started", childRunAs: identity.runAs, childSessionId,
      governedAs: identity.governedAs, depth: identity.depth, packetId, ...(readsOnly ? { readsOnly } : {}), ...(init.byCall === undefined ? {} : { byCall: init.byCall }) });
    if (runner.hookControl === undefined) {
      // The child's own session records the control it runs under only when the
      // runner is a driver runner (./subagentRunner.ts). A runner that declares
      // nothing gives the child no inherited control and writes no such row, so
      // the parent records the absence here, before the runner is called.
      session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
        kind: "delegation/hook-control", version: 1, source: "undeclared-runner", inherited: [],
        childRunAs: identity.runAs, childSessionId, governedAs: identity.governedAs, depth: identity.depth, packetId,
        reason: "the injected runner declares no hook control; the parent's pre-step and turn-stopping hooks do not govern this child"
      } });
    }
  } catch (error) {
    admission.release();
    removeHandoffPacketIfCurrent(workspace, packet);
    throw error;
  }

  try {
    await mintNativeDelegationReceipt(workspace, startedRef);
  } catch (error) {
    const reason = `delegation lineage signing refused; child was not run: ${String(error)}`;
    try { session.recordLoopEvent({ kind: "delegation-completed", childRunAs: identity.runAs,
      childSessionId, packetId, settledAs: "failed", reason }); }
    finally { admission.release(); }
    return { ok: false, reason, packetId };
  }

  const controller = new AbortController();
  // A monotonic deadline also refuses late admission when the event loop has
  // not yet delivered the timer callback. Continuations never reset it.
  let deadline = stops.timeoutMs === undefined ? undefined : performance.now() + stops.timeoutMs;
  let thinkingSince: number | undefined; // since when a person thinks about a question of the child
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
  let active = false;
  let closed = false;
  let stopReason: string | undefined;
  let closeReason = "child has been released";
  let accountingError: unknown;
  let lineagePending = Promise.resolve();
  let activeSettled = Promise.resolve();
  let turns = 0;
  let latestText = "";
  let continuation: SubagentContinuation | undefined;
  const retained = new Set<SubagentContinuation>();
  const released = new Set<SubagentContinuation>();
  const releasing = new Set<Promise<void>>();
  let releaseFailure: string | undefined;
  let cleanupUnknown = false;
  let accounting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;

  const releaseResources = (late?: SubagentRunResult): string | undefined | Promise<string | undefined> => {
    if (late?.continuation !== undefined) retained.add(late.continuation);
    const failed = (error: unknown): void => {
      cleanupUnknown = true;
      releaseFailure ??= `child resource release failed: TOOL_OUTCOME_UNKNOWN: ${String(error)}`;
    };
    for (const resource of retained) {
      if (released.has(resource)) continue;
      released.add(resource);
      try {
        const close = resource.close();
        if (close && typeof close.then === "function") {
          const pending = Promise.resolve(close).then(() => undefined, failed);
          releasing.add(pending);
          void pending.then(() => releasing.delete(pending));
        }
      } catch (error) { failed(error); }
    }
    if (releasing.size === 0) return releaseFailure;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        failed(`cleanup did not acknowledge release within ${graceMs} ms`);
        resolve(releaseFailure);
      }, graceMs);
      void Promise.all([...releasing]).then(() => { clearTimeout(timer); resolve(releaseFailure); });
    });
  };
  const account = (settledAs: DelegationSettlement, reason: string, release = true): void | Promise<void> => {
    if (closed) return accounting;
    closed = true;
    init.running?.delete(childSessionId);
    if (lifetimeTimer !== undefined) clearTimeout(lifetimeTimer);
    parentSignal?.removeEventListener("abort", onParentAbort);
    const record = (failure: string | undefined): void => {
      // The root admission slot is held until the child's cleanup is observed or bounded unknown.
      if (release) admission.release();
      closeReason = `${reason}${failure === undefined ? "" : `; ${failure}`}`;
      if (failure !== undefined && settledAs === "reported") settledAs = "failed";
      // Mark terminal before calling external writers or release hooks. An idle
      // timeout can run after the parent writer was closed; retain that error for
      // the handle without throwing from an asynchronous timer or inventing a row.
      // Completion waits for observed async cleanup or bounded unknown.
      try {
        const completedRef = session.recordLoopEvent({ kind: "delegation-completed", childRunAs: identity.runAs,
          childSessionId, packetId, settledAs, reason: closeReason });
        // Timers and synchronous callers may ignore this promise; retain the failure
        // immediately, while awaited outcomes/close still observe publication refusal.
        lineagePending = mintNativeDelegationReceipt(workspace, completedRef).catch(error => {
          accountingError = error;
          closeReason += `; delegation lineage signing failed: ${String(error)}`;
        });
        writeDelegationEvidence(session, { settledAs, depth: identity.depth, packetId,
          childRunAs: identity.runAs, childSessionId, governedAs: identity.governedAs,
          ...(scopeClasses === undefined ? {} : { scopeDeclared: scopeClasses }), childText: latestText });
      } catch (error) {
        accountingError = error;
        closeReason += `; delegation completion could not be recorded: ${String(error)}`;
      }
    };
    const cleanup = release ? releaseResources() : undefined;
    if (cleanup instanceof Promise) { accounting = cleanup.then(record); return accounting; }
    record(cleanup);
  };
  const assertReleased = (): void => {
    if (accountingError !== undefined) throw accountingError;
    if (cleanupUnknown) throw new Error(releaseFailure ?? "TOOL_OUTCOME_UNKNOWN: child execution stop remains unconfirmed");
  };
  const awaitLineage = (after = Promise.resolve()): Promise<void> => {
    const published = after.then(() => lineagePending).then(assertReleased);
    void published.catch(() => {}); // Ignored legacy close calls must not create an unhandled rejection.
    return published;
  };
  const requestStop = (reason: string): void => {
    if (closed || stopReason !== undefined) return;
    stopReason = reason;
    controller.abort(reason);
    if (!active) account("cancelled", `${reason}; child was idle and was released`);
  };
  const onParentAbort = (): void => requestStop("parent cancelled the delegation");
  init.running?.set(childSessionId, () => requestStop(STOPPED_BY_A_PERSON));
  const checkDeadline = (): void => {
    if (deadline !== undefined && thinkingSince === undefined && performance.now() >= deadline) requestStop(`timeout-ms:${stops.timeoutMs} lifetime expired`);
  };
  const limitReached = (): boolean => stops.maxTurns !== undefined && turns >= stops.maxTurns;
  const publicResult = (result: SubagentRunResult): SubagentRunResult => ({ ok: result.ok, text: result.text,
    ...(result.reason === undefined ? {} : { reason: result.reason }) });

  // One admission lock protects every runner, including injected/foreign ones.
  // Only accepted invocations consume max-turns. The initial invocation is #1.
  const execute = async (dispatch: () => Promise<SubagentRunResult>): Promise<SubagentRunResult> => {
    checkDeadline();
    if (closed || stopReason !== undefined) {
      await lineagePending;
      return { ok: false, text: "", reason: closed ? `child has been released: ${closeReason}` : stopReason };
    }
    if (active) return { ok: false, text: "", reason: "child already has an active turn" };
    active = true;
    let settled!: () => void;
    activeSettled = new Promise<void>(resolve => { settled = resolve; });
    try {
      lifetimeTimer?.ref?.();
      turns += 1;
      let running: Promise<SubagentRunResult>;
      try { running = Promise.resolve(dispatch()); }
      catch (error) { running = Promise.reject(error); }
      const result = await settleWithin(running, controller.signal, graceMs, late => {
        // After abandonment the executor may still own an active DB. Release it
        // only after it returns, including an initial late continuation handle.
        // The original unconfirmed settlement is never rewritten or duplicated.
        releaseResources(late);
        admission.release();
      });
      checkDeadline();
      active = false;
      lifetimeTimer?.unref?.();
      if (result === ABANDONED) {
        cleanupUnknown = true;
        await account("cancelled", `${stopReason ?? "delegation cancelled"}; child did not stop within the grace window and was abandoned; execution stop unconfirmed`, false);
        await lineagePending;
        return { ok: false, text: "", reason: closeReason };
      }
      if (result.continuation !== undefined) {
        retained.add(result.continuation);
        continuation = result.continuation;
      }
      latestText = result.text;
      if (stopReason !== undefined) {
        await account("cancelled", stopReason === STOPPED_BY_A_PERSON ? stopReason : `${stopReason}; runner returned${result.reason === undefined ? "" : `: ${result.reason}`}`);
        await lineagePending;
        return { ok: false, text: result.text, reason: closeReason };
      }
      if (!result.ok || result.text.trim().length === 0) {
        await account("failed", result.reason ?? (result.ok ? "child produced no output" : "child did not report a reason"));
        await lineagePending;
        return { ok: false, text: result.text, reason: closeReason };
      }
      if (limitReached() || continuation === undefined || request.continuable !== true) {
        await account("reported", limitReached() ? `max-turns:${stops.maxTurns} ceiling reached; child reported and was released` : "child reported");
        await lineagePending;
        if (accountingError !== undefined || closeReason.includes("child resource release failed:")) {
          return { ok: false, text: result.text, reason: closeReason };
        }
      }
      return publicResult(result);
    } finally { settled(); }
  };

  parentSignal?.addEventListener("abort", onParentAbort, { once: true });
  if (parentSignal?.aborted) onParentAbort();
  const armLifetime = (left: number): void => {
    lifetimeTimer = setTimeout(() => requestStop(`timeout-ms:${stops.timeoutMs} lifetime expired`), Math.max(0, left));
  };
  const personThinks = (thinks: boolean): void => {
    if (closed || deadline === undefined || thinks === (thinkingSince !== undefined)) return;
    if (thinks) { thinkingSince = performance.now(); clearTimeout(lifetimeTimer); return; }
    deadline += performance.now() - thinkingSince!;
    thinkingSince = undefined;
    armLifetime(deadline - performance.now());
  };
  if (!closed && stops.timeoutMs !== undefined) {
    armLifetime(stops.timeoutMs);
    // Referenced during active work, unreferenced only while a retained child
    // is idle. Even an executor waiting on a handle-free promise gets a timeout.
  }
  const first = await execute(() => runner({ continuable: request.continuable === true,
    toolsetAgentId: identity.governedAs, identity, childSessionId, goal: request.goal, packetId,
    ...(init.parentLeaseToken === undefined ? {} : { parentLeaseToken: init.parentLeaseToken }),
    ...(scopeClasses === undefined ? {} : { delegationScope: scopeClasses }),
    ...(request.agentDefinition === undefined ? {} : { agentDefinition: request.agentDefinition }),
    ...(init.definitions === undefined ? {} : { definitions: init.definitions }),
    ...(request.stopConditions === undefined ? {} : { stopConditions: stops.conditions }), signal: controller.signal, personThinks }));
  if (!first.ok) return { ok: false, reason: first.reason ?? closeReason, packetId,
    ...(first.text.length === 0 ? {} : { childText: first.text }),
    ...(cleanupUnknown || accountingError !== undefined ? { unknown: true as const } : {}) };
  if (closed) return { ok: true, identity, packetId, childSessionId, childText: first.text };
  const handle: SubagentHandle = {
    identity, childSessionId, packetId,
    get settled() { return closed; },
    continue: text => execute(() => continuation!.continue(text)),
    close: (settledAs, reason) => {
      if (closing) return closing;
      checkDeadline();
      if (closed) return awaitLineage(accounting);
      if (active) {
        requestStop(`child release requested during an active turn: ${reason}`);
        closing = awaitLineage(activeSettled);
        return closing;
      }
      const done = account(settledAs, reason);
      if (done) { closing = awaitLineage(done); return closing; }
      assertReleased();
      return awaitLineage();
    }
  };
  return { ok: true, identity, packetId, childSessionId, childText: first.text, handle };
}
