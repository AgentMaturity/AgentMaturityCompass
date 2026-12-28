import { SessionService } from "../session/sessionService.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import { readEventPayload } from "../session/eventPayload.js";
import { deniedToolNamesForScope, intersectDelegationScopes, parseDelegationScope } from "./delegationScope.js";
import { parseSubagentStopConditions } from "./subagentStopConditions.js";
import { ApprovalSeam, type ApprovalSeamInit } from "../approvals/seam/approvalSeam.js";
import { gateToolCallsOnApproval, type ToolApprovalGateOptions, type ToolApprovalSeam } from "./approvalGate.js";
import type { ApprovalMode } from "../approvals/approvalModes.js";
import { DEFAULT_AGENT_LOOP_CONFIG, NO_HOOKS, type AgentLoopConfig, type LoopHookControl, type LoopHooks } from "./loopTypes.js";
import type { ActionClass } from "../types.js";
import { agentToolset, type AgentToolsetOptions } from "./agentToolset.js";
import type { CommandLimits } from "./commandLimits.js";
import type { NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import type { AgentDriver, AgentDriverInit } from "./agentDriver.js";
import { composeNativeAgent } from "./nativeAgentComposition.js";
import type { VerifyOnStopSetting } from "./turnVerification.js";
import { readAgentRunSummary } from "./runReport.js";
import { compactionSummaryRows } from "./compaction/summaryPrompt.js";
import type { LoopLlm, LoopRoute } from "./stepRunner.js";
import { NOT_STARTED, type SubagentRunContext, type SubagentRunResult, type SubagentRunner } from "./subagentSpawn.js";
import { nativeLeaseFields } from "../leases/nativeRunIdentity.js";
import { issueChildLease } from "../leases/delegatedLease.js";
import type { AgentDefinition } from "./agentDefinitions.js";
import { childDefinitionLimits } from "./subagentDefinitionLimits.js";
import type { HelpersThatAsk } from "./helperQuestions.js";
import { cleanLabel } from "../utils/untrustedFence.js";
import { admitNativeUpdate } from "../lifecycle/admitNativeUpdate.js";
import type { AgentVersionManifest } from "../lifecycle/versionManifest.js";

/**
 * The runner that actually executes a child (P6.1a).
 *
 * `spawnSubagent` owns the governance — depth, the signed packet, the evidence
 * pair, and the rule that a child is toolset-scoped as its root. This owns the
 * one remaining question: what it means to run.
 *
 * WHY THE CHILD GETS ITS OWN LLM, BUILT THE PARENT'S WAY. An earlier version of
 * this module took the parent's `LoopLlm` directly and said so in this comment.
 * That was wrong, and writing the end-to-end test is what found it: `LlmRuntime`
 * captures a session at construction and calls `prepareRequest(this.init.session,
 * …)`, so a child sharing the parent's runtime would write its `request/header`
 * and `request/response` rows into the PARENT's session — two runs interleaved in
 * one hash chain, and a child's provider traffic attributed to its parent.
 *
 * So the parent supplies `makeLlm(session)` instead: it has already composed a
 * registry, credentials and transport, and this binds them to the child's own
 * session. The child still cannot pick its own provider or route — those come
 * from the parent — but its evidence lands where it belongs.
 *
 * The route, by contrast, IS a plain value and is passed straight through. It is
 * a pinned choice, not a session-bound object.
 *
 * Either way this module never learns Cordis exists, which is what keeps it
 * outside `src/kernel/**` and legal under the architecture boundary.
 *
 * THE THREE THINGS THAT MAKE THE CHILD GOVERNED.
 *
 * 1. Its session is opened with `agentId: ctx.toolsetAgentId` — the ROOT's id.
 *    This is the one that actually closes the budget escape, because
 *    `budgetUsageSnapshot` counts spend by filtering `meta.agentId`, so every row
 *    the child writes is metered against the root rather than against a name
 *    nothing has spent under.
 * 2. Its toolset is built with the same id, so guard scopes resolve to the
 *    parent's narrowing rather than to an empty layer.
 * 3. Its session id is the one the parent already ANNOUNCED, supplied rather
 *    than generated, so `agent_delegation_started` names the session the child
 *    really wrote and the two join.
 *
 * THE GOAL ENTERS THROUGH THE INBOX AND NOWHERE ELSE. `followup()` is the only
 * call this module makes to hand the child its work, which is what "the inbox is
 * the only mailbox" has to mean in practice — not a claim in a comment but the
 * absence of any other path.
 */

export interface DriverRunnerInit {
  readonly workspace: string;
  /**
   * Builds an LLM runtime bound to the CHILD's session.
   *
   * A factory rather than a value because `LlmRuntime` captures its session at
   * construction. The parent supplies the registry, credentials and transport it
   * already composed; the child gets its own runtime over them.
   */
  readonly makeLlm: (session: SessionService) => LoopLlm;
  /** Pinned by the parent. A child does not pick its own route. */
  readonly route: LoopRoute;
  /** Recorded into the CHILD's own session before its first turn. */
  readonly systemPrompt: string;
  readonly harnessVersion: string;
  readonly compositionDigest: string;
  readonly policyDigest: string;
  /** The root version governs every delegated descendant. */
  readonly parentUpdate?: { readonly sessionId: string; readonly manifest: () => AgentVersionManifest };
  /** The same signed tool-policy pin the parent's seam enforces. */
  readonly expectedToolsDigest?: string;
  /** The fixed tool list of the parent's chat, under that same pin: a child has no tool that its chat lacks. */
  readonly toolNames?: readonly string[];
  /** Same per-turn ceilings as the parent; no independent child defaults. */
  readonly config?: Partial<AgentLoopConfig>;
  /** Existing policy and answerers, rebound to each actual child session. */
  readonly approvalGate?: ToolApprovalGateOptions & Pick<ApprovalSeamInit, "answerers" | "onRaised" | "initiator">;
  /** Only in a chat with a person: who hears the questions of the children, and which one may change files. */
  readonly asks?: HelpersThatAsk;
  /** The limits of the run (childRunLimits): every child counts into them. */
  readonly runLimits?: AgentDriverInit["runLimits"];
  /** The parent's approval mode (SH-SANDBOX-04): every child toolset is composed under it, so `plan` runs nothing in a child either. */
  readonly approvalMode?: ApprovalMode;
  /**
   * The parent loop's hook CONTROL, inherited by every child this runner builds
   * (IMPL-3).
   *
   * Before this field existed no spawn path installed hooks on a child: the
   * root loop ran under the composed `LoopHooks` and every child ran under
   * `NO_HOOKS`, so a pre-step veto or a turn-stopping guard registered on the
   * parent simply did not apply to work the parent delegated. The child driver
   * is now built on exactly this control, and the child's own signed session
   * carries a `delegation/hook-control` audit row naming what governed it —
   * including, when this is absent, the fact that nothing did.
   *
   * Only the control half is inherited. `notify` carries no session identity,
   * so a parent's live observer would see a child's steps as its own.
   */
  readonly hookControl?: LoopHookControl;
  /** HP-04: the root run's check setting; children record it and never run checks themselves. */
  readonly parentChecks?: VerifyOnStopSetting;
  /** The parent's resolved shell decision; children inherit it and never widen it. Absent, a child inherits no opt-in. */
  readonly parentShell?: NativeShellReadiness;
  /** The numbers of the chat for commands; they count for a helper too. */
  readonly commandLimits?: CommandLimits | undefined;
  /** Who searches for the chat. A helper searches the same way, and each of its searches asks, counts and is recorded as one of its own steps. */
  readonly webSearchProvider?: AgentToolsetOptions["webSearchProvider"];
  /**
   * The parent run's lease (P1-79), which every child and grandchild composes its toolset with. Its agent is the root's
   * (`toolsetAgentId`), so each call binds the parent's principal, under the narrower of the child's scope and the lease's
   * classes, until the parent's lease expires or is revoked. Absent, children carry none. Never in a digest.
   */
  readonly leaseToken?: string;
  /**
   * Lets a child delegate further.
   *
   * Absent means children are leaves. When present, each child's toolset carries
   * that child's own identity, which is what makes depth accumulate and
   * `maxDepth` bite on a grandchild rather than only on the first generation.
   */
  readonly grantDelegation?: {
    readonly runner: SubagentRunner;
    /** Optional additional narrowing; always intersected with the child's scope. */
    readonly delegationScope?: readonly ActionClass[];
    /** Each descendant inherits the narrower declared per-delegation limits. */
    readonly stopConditions?: readonly string[];
    readonly maxDepth?: number;
    readonly maxActiveChildren?: number;
    readonly mintSessionId?: () => string;
    /** Operator-admitted agent definitions (SH-ORCH-01), offered to each child's own `delegate`/`workflow`. */
    readonly definitions?: ReadonlyMap<string, AgentDefinition>;
  };
}

function descendantStopConditions(
  inherited: readonly string[] | undefined,
  configured: readonly string[] | undefined
): readonly string[] | undefined {
  if (inherited === undefined && configured === undefined) return undefined;
  const parent = parseSubagentStopConditions(inherited);
  const grant = parseSubagentStopConditions(configured);
  if (!parent.ok) throw new Error(parent.reason);
  if (!grant.ok) throw new Error(grant.reason);
  const narrower = (a: number | undefined, b: number | undefined): number | undefined =>
    a === undefined ? b : b === undefined ? a : Math.min(a, b);
  const turns = narrower(parent.maxTurns, grant.maxTurns);
  const timeout = narrower(parent.timeoutMs, grant.timeoutMs);
  return Object.freeze([
    ...(turns === undefined ? [] : [`max-turns:${turns}`]),
    ...(timeout === undefined ? [] : [`timeout-ms:${timeout}`])
  ]);
}

/**
 * The hooks a child driver runs under, and the names an auditor will read.
 *
 * ONE SOURCE FOR BOTH. The driver's hooks and the recorded `inherited` list are
 * derived from the same snapshot, so the row cannot name a control the driver
 * was not built on, and a driver cannot be built on a control the row omits.
 * Without a parent control the child runs under `NO_HOOKS` exactly as before,
 * and the row says so (`source: "none"`, `inherited: []`) rather than being
 * skipped — an absent row would be indistinguishable from a runner that
 * predates this field.
 */
function childHooks(control: LoopHookControl | undefined): { readonly hooks: LoopHooks; readonly inherited: readonly string[] } {
  if (control === undefined) return { hooks: NO_HOOKS, inherited: Object.freeze([]) };
  const preStep = control.preStep;
  const turnStopping = control.turnStopping;
  const hooks: LoopHooks = {
    preStep: (input, next) => preStep(input, next),
    turnStopping: (input) => turnStopping(input),
    notify: NO_HOOKS.notify
  };
  return { hooks: Object.freeze(hooks), inherited: Object.freeze(["preStep", "turnStopping"]) };
}

interface HookControlRecordInput {
  readonly session: SessionService;
  readonly ctx: SubagentRunContext;
  readonly inherited: readonly string[];
  readonly gate: (ToolApprovalGateOptions & Pick<ApprovalSeamInit, "answerers" | "onRaised" | "initiator">) | undefined;
  readonly scope: readonly ActionClass[] | undefined;
  readonly descendantScope: readonly ActionClass[] | undefined;
  readonly descendantStops: readonly string[] | undefined;
  /** The model-step ceiling this child's driver runs under (the driver default when nothing set one). */
  readonly stepCeiling: number;
  readonly approvalMode: ApprovalMode | undefined;
}

/**
 * Write the controls that govern this child into the CHILD's own signed session,
 * before its first turn.
 *
 * An `audit` projection row, because that is the one sanctioned way evidence
 * about a run enters the spine without widening `SessionService`. It names the
 * inherited hook control, the approval gate the child's tools are wrapped in,
 * the signed stop conditions and scope this child was declared under, and the
 * narrower descendant limits it will pass on — so an auditor reading the child
 * alone can see which controls applied, and which were absent.
 */
function recordHookControl(input: HookControlRecordInput): void {
  const { ctx, gate } = input;
  input.session.recordProjectedEvidence({ eventType: "audit", payload: "", meta: {
    kind: "delegation/hook-control", version: 1,
    source: input.inherited.length === 0 ? "none" : "parent-loop",
    inherited: [...input.inherited],
    approvalGate: gate === undefined ? null
      : { actionClass: gate.actionClass, riskTier: gate.riskTier, toolNames: gate.toolNames === undefined ? null : [...gate.toolNames],
        gatesClasses: gate.gatesClasses === undefined ? null : [...gate.gatesClasses].sort(), exemptToolNames: gate.exemptToolNames === undefined ? null : [...gate.exemptToolNames].sort(),
        ...(gate.refuses ? { refuses: true } : {}) },
    // SH-SANDBOX-04: `plan` composes no gate, so the mode itself is what tells this child's row from an ungated child's.
    approvalMode: input.approvalMode ?? null,
    stopConditions: ctx.stopConditions === undefined ? null : [...ctx.stopConditions],
    descendantStopConditions: input.descendantStops === undefined ? null : [...input.descendantStops],
    delegationScope: input.scope === undefined ? null : [...input.scope],
    descendantDelegationScope: input.descendantScope === undefined ? null : [...input.descendantScope],
    // The definition that narrowed this child, as the packet constraints name it; its tool allowlist is what
    // `registry.restrict({ allow })` applied, so a reader sees the bound and the enforcement from one source.
    agentDefinition: ctx.agentDefinition === undefined ? null : { name: ctx.agentDefinition.name, sha256: ctx.agentDefinition.sha256,
      tools: ctx.agentDefinition.tools === undefined ? null : [...ctx.agentDefinition.tools],
      maxSteps: ctx.agentDefinition.maxSteps ?? null, ...hp25Record(ctx.agentDefinition) },
    // The ceiling actually composed, so a reader can check that a definition only ever lowered it.
    stepCeiling: input.stepCeiling,
    governedAs: ctx.toolsetAgentId, runAs: ctx.identity.runAs, depth: ctx.identity.depth
  } });
}

/** HP-25 fields in the child's hook-control row: the scope always, the rest only when the definition set them. */
function hp25Record(binding: NonNullable<SubagentRunContext["agentDefinition"]>): Record<string, unknown> {
  return { ...(binding.origin === undefined ? {} : { origin: binding.origin }), ...(binding.model === undefined ? {} : { model: binding.model }),
    ...(binding.permissionMode === undefined ? {} : { permissionMode: binding.permissionMode }),
    ...(binding.skills === undefined ? {} : { skills: [...binding.skills] }), ...(binding.shadows === undefined ? {} : { shadows: { ...binding.shadows } }) };
}

/**
 * Build the runner `spawnSubagent` calls.
 *
 * Returned as a closure rather than exported as a free function because the
 * parent's llm and route are captured once, at the point the parent knows them —
 * the same shape `agentToolset` already uses for its registry and ledger.
 */
export function createDriverRunner(init: DriverRunnerInit): SubagentRunner {
  // Snapshot operator choices once; no child or subsequent caller mutation may
  // widen an already composed run's gate, limits or descendant scope.
  const config = init.config === undefined ? undefined : { ...init.config };
  const expectedToolsDigest = init.expectedToolsDigest;
  const toolNames = init.toolNames === undefined ? undefined : [...init.toolNames];
  const gate = init.approvalGate === undefined ? undefined : { ...init.approvalGate,
    ...(init.approvalGate.toolNames === undefined ? {} : { toolNames: [...init.approvalGate.toolNames] }),
    ...(init.approvalGate.answerers === undefined ? {} : { answerers: [...init.approvalGate.answerers] }) };
  const grant = init.grantDelegation === undefined ? undefined : { ...init.grantDelegation,
    ...(init.grantDelegation.delegationScope === undefined ? {} : { delegationScope: [...init.grantDelegation.delegationScope] }),
    ...(init.grantDelegation.stopConditions === undefined ? {} : { stopConditions: Object.freeze([...init.grantDelegation.stopConditions]) }) };
  // The parent's control, captured once. A caller that later swaps its hooks
  // does not change what an already composed run's children run under.
  const control = init.hookControl === undefined ? undefined
    : Object.freeze({ preStep: init.hookControl.preStep, turnStopping: init.hookControl.turnStopping });

  const runChild = async function runChild(ctx: SubagentRunContext): Promise<SubagentRunResult> {
    if (ctx.signal?.aborted) return { ok: false, text: "", reason: "parent cancelled before child execution" };
    const scope = ctx.delegationScope === undefined ? undefined : [...ctx.delegationScope];
    if (scope !== undefined) {
      const parsed = parseDelegationScope(scope);
      if (!parsed.ok) return { ok: false, text: "", reason: parsed.reason };
    }
    const descendantScope = intersectDelegationScopes(scope, grant?.delegationScope);
    // A definition's step ceiling only lowers the parent's; a child never gets more steps than the run it belongs to.
    // A parent without an explicit ceiling runs under the driver default, so that is the bound here too (never the definition's own).
    const steps = ctx.agentDefinition?.maxSteps;
    const childConfig = steps === undefined ? config
      : { ...config, maxStepsPerTurn: Math.min(steps, config?.maxStepsPerTurn ?? DEFAULT_AGENT_LOOP_CONFIG.maxStepsPerTurn) };
    let descendantStops: readonly string[] | undefined;
    try { descendantStops = descendantStopConditions(ctx.stopConditions, grant?.stopConditions); }
    catch (error) { return { ok: false, text: "", reason: `child stop conditions: ${error instanceof Error ? error.message : String(error)}` }; }
    // HP-25: a definition's model must be the parent's, and its permission mode equal or stricter, composed on the parent's gate.
    const limits = childDefinitionLimits(ctx.agentDefinition, { model: init.route.model, approvalMode: init.approvalMode, gate });
    if (!limits.ok) return { ok: false, text: "", reason: `${NOT_STARTED}${limits.reason}` };
    const childGate = limits.gate, childMode = limits.approvalMode;
    const session = redactingSessionFor(new SessionService(init.workspace)); // P2-02: opt-in redaction before commit
    let toolset: ReturnType<typeof agentToolset> | undefined;
    let driver: AgentDriver | undefined;
    let composed: ReturnType<typeof composeNativeAgent> | undefined;
    let finalization: Promise<void> | undefined;
    let releasing: Promise<void> | undefined;
    let activeDone: Promise<void> = Promise.resolve();
    let endActive: () => void = () => undefined;
    let abandonDrain!: (error: unknown) => void;
    const shutdownFailure = new Promise<never>((_resolve, reject) => { abandonDrain = reject; });
    void shutdownFailure.catch(() => undefined);
    let opened = false;
    let sessionSettled = false;
    let active = false;
    let keepAlive = false;
    let releaseRequested = false;
    let resourcesClosed = false;
    let parentCancelled = false;
    let releaseError: unknown;

    const finalize = (): void | Promise<void> => {
      if (resourcesClosed || active) return finalization;
      const pending = (toolset?.hasOwnedWork() ?? false) || driver?.status === "running";
      resourcesClosed = true;
      ctx.signal?.removeEventListener("abort", onParentAbort);
      const seal = (confirmed: boolean, driverConfirmed = true): void => {
        if (!confirmed) releaseError ??= new Error("TOOL_OUTCOME_UNKNOWN: delegated resource cleanup is unconfirmed.");
        try {
          if (sessionSettled) { /* settled by the failed composition */ }
          else if (!driverConfirmed || driver?.status === "failed") session.disposeWithoutClosing();
          else if (opened) session.close({ reason: confirmed ? "completed" : "resource_outcome_unknown" });
          else session.disposeWithoutClosing();
        } catch (error) {
          releaseError ??= error;
          try { session.disposeWithoutClosing(); } catch { /* preserve original close failure */ }
        }
        composed?.dispose();
      };
      const idle = driver?.dispose() ?? Promise.resolve(true);
      const shutdown = composed?.shutdown() ?? toolset?.shutdown() ?? Promise.resolve(true);
      if (pending) {
        finalization = Promise.all([idle, shutdown]).then(async ([driverConfirmed, confirmed]) => {
          try { await toolset?.close(); } catch (error) { releaseError ??= error; confirmed = false; }
          seal(confirmed && driverConfirmed, driverConfirmed);
        }, error => { releaseError ??= error; seal(false, false); });
        return finalization;
      }
      void shutdown.catch(error => { releaseError ??= error; });
      try { void toolset?.close(); } catch (error) { releaseError ??= error; }
      seal(true);
    };
    const release = (): void | Promise<void> => {
      releaseRequested = true;
      ctx.signal?.removeEventListener("abort", onParentAbort);
      if (active) {
        if (releasing) return releasing;
        let resolve!: () => void, reject!: (error: unknown) => void;
        releasing = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
        // Legacy hosts may ignore close's return; a caller that awaits it still sees the rejection.
        void releasing.catch(() => undefined);
        try { driver?.cancel({ kind: "disposed" }, { by: "delegation-handle-close" }); }
        catch (error) { releaseError ??= error; }
        const stop = composed?.shutdown() ?? driver?.dispose() ?? Promise.resolve(true);
        void stop.then(async confirmed => {
          if (!confirmed) {
            releaseError ??= new Error("TOOL_OUTCOME_UNKNOWN: delegated driver or resource cleanup is unconfirmed.");
            abandonDrain(releaseError);
          }
          await activeDone;
          if (releaseError !== undefined) reject(releaseError); else resolve();
        }, error => { releaseError ??= error; abandonDrain(error); void activeDone.then(() => reject(error)); });
        return releasing;
      }
      const done = finalize();
      if (done) return done.then(() => { if (releaseError !== undefined) throw releaseError; });
      if (releaseError !== undefined) throw releaseError;
    };
    const onParentAbort = (): void => {
      if (parentCancelled || resourcesClosed) return;
      parentCancelled = true;
      try { driver?.cancel({ kind: "parent" }, { by: "parent-delegation" }); }
      catch (error) { releaseError ??= error; }
      try { const closed = release(); if (closed) void closed.catch(error => { releaseError ??= error; }); }
      catch (error) { releaseError ??= error; }
    };

    // P2-25: the parent's own lease is extended to this child (narrowing only, depth cap 3) before its session opens; a
    // refusal fails the spawn. A v1 lease is inherited unchanged. The parent lease arrives explicitly in the context from
    // the parent's composition; only a child of the root run uses the runner's own lease. A deeper child whose parent
    // lease is missing is refused: falling back to the root's lease would hand it the root's broader grant.
    let childLease: string | undefined;
    try {
      if (init.leaseToken !== undefined && ctx.identity.depth > 1 && ctx.parentLeaseToken === undefined) {
        throw new Error("delegation refused: this child's parent lease was not handed to it; no lease was minted");
      }
      const parentLease = ctx.parentLeaseToken ?? (ctx.identity.depth === 1 ? init.leaseToken : undefined);
      childLease = parentLease === undefined ? undefined
        : issueChildLease(init.workspace, parentLease, { runAs: ctx.identity.runAs, ...(scope === undefined ? {} : { allowedActionClasses: scope }) });
    } catch (error) {
      session.disposeWithoutClosing();
      return { ok: false, text: "", reason: error instanceof Error ? error.message : String(error) };
    }
    try {
      // Inherited control, recorded before the driver exists so no turn can
      // precede the row that says what governed it. See `childHooks`.
      const { hooks, inherited } = childHooks(control);
      try {
        composed = composeNativeAgent({
          session,
          open: { sessionId: ctx.childSessionId, agentId: ctx.toolsetAgentId,
            ...nativeLeaseFields(init.workspace, ctx.toolsetAgentId, childLease),
            harnessVersion: init.harnessVersion, compositionDigest: init.compositionDigest, policyDigest: init.policyDigest },
          // The parent's rendered prompt and its control: a child is not a second root with its own context plugins.
          prompt: { text: init.systemPrompt, hooks },
          // HP-35 review M4: the child's harness record names the definition that shaped it (its skills come from its toolset).
          ...(ctx.agentDefinition === undefined ? {} : { harness: { extras: { subagent: { name: ctx.agentDefinition.name,
            scope: ctx.agentDefinition.origin ?? "project", sha256: ctx.agentDefinition.sha256 } } } }),
          makeLlm: init.makeLlm,
          route: init.route,
          tools: () => {
            const childTools = agentToolset({ workspace: init.workspace, sessionId: ctx.childSessionId,
              recorder: session, agentId: ctx.toolsetAgentId,
              ...(ctx.getGoal === undefined ? {} : { getGoal: ctx.getGoal }),
              parentShell: init.parentShell ?? null, commandLimits: init.commandLimits,
              ...(init.webSearchProvider === undefined ? {} : { webSearchProvider: init.webSearchProvider }),
              ...(expectedToolsDigest === undefined ? {} : { expectedToolsDigest }),
              ...(toolNames === undefined ? {} : { toolNames }),
              ...(childMode === undefined ? {} : { approvalMode: childMode }),
              ...(ctx.agentDefinition?.skills === undefined ? {} : { skillAllow: ctx.agentDefinition.skills }),
              ...(childLease === undefined ? {} : { leaseToken: childLease }),
              delegation: { runAs: ctx.identity.runAs, depth: ctx.identity.depth, parentExecutionId: ctx.packetId ?? null,
                ...(scope === undefined ? {} : { allowedActionClasses: scope }) },
              // A defined role is a leaf: composed without the delegation capability, so neither `delegate` nor `workflow`
              // exists in its registry whatever its `tools` list says, and its step ceiling and binding bound every step it runs.
              ...(grant === undefined || ctx.agentDefinition !== undefined ? {} : { subagents: {
                // In-process, so a kept-open grandchild can be continued; this child's shutdown releases it first.
                identity: ctx.identity, runner: grant.runner, session, continuable: true,
                ...(childLease === undefined ? {} : { parentLeaseToken: childLease }),
                ...(grant.maxDepth === undefined ? {} : { maxDepth: grant.maxDepth }),
                ...(grant.maxActiveChildren === undefined ? {} : { maxActiveChildren: grant.maxActiveChildren }),
                ...(grant.mintSessionId === undefined ? {} : { mintSessionId: grant.mintSessionId }),
                ...((ctx.definitions ?? grant.definitions) === undefined ? {} : { definitions: ctx.definitions ?? grant.definitions }),
                ...(descendantScope === undefined ? {} : { delegationScope: descendantScope }),
                ...(descendantStops === undefined ? {} : { stopConditions: descendantStops })
              } }) });
            toolset = childTools;
            if (scope !== undefined) childTools.registry.restrict({ deny: new Set(deniedToolNamesForScope(childTools.registry, scope)) });
            // Allow intersects and fails closed: a tool mounted later is hidden too unless the definition names it.
            if (ctx.agentDefinition?.tools !== undefined) childTools.registry.restrict({ allow: new Set(ctx.agentDefinition.tools) });
            const helper = cleanLabel(ctx.identity.runAs).slice(0, 80);
            const seam = childGate === undefined ? undefined : new ApprovalSeam({ session, workspace: init.workspace,
              agentId: ctx.toolsetAgentId,
              ...(childGate.answerers === undefined ? {} : { answerers: childGate.answerers }),
              onRaised: event => { init.asks?.asked(ctx, event); childGate.onRaised?.({ ...event, helper }); },
              ...(childGate.initiator === undefined ? {} : { initiator: childGate.initiator }),
              ...(childGate.refuses === undefined ? {} : { refuses: childGate.refuses }) });
            // The question names who asks. The name comes from an AI, so it stands there as a label. A yes for the whole chat is for the chat's own
            // steps: a helper asks each time.
            const approval: ToolApprovalSeam | undefined = seam && { request: async ({ mayStand: _chatOnly, ...ask }) => {
              try { return await seam.request({ ...ask, question: `Asked by the helper "${helper}". ${ask.question}` }); }
              finally { init.asks?.answered(ctx, ask.toolCallId); }
            } };
            const gated = approval === undefined || childGate === undefined ? childTools.seam : gateToolCallsOnApproval(childTools.seam, approval, childGate);
            return init.asks?.tools(ctx, childTools.seam, gated) ?? gated;
          },
          cleanup: () => toolset?.shutdown() ?? Promise.resolve(true),
          hasOwnedWork: () => toolset?.hasOwnedWork() ?? false,
          admit: ({ harnessDigest }) => {
            admitNativeUpdate({ workspace: init.workspace, agentId: ctx.toolsetAgentId, nowTs: Date.now(),
              manifest: () => {
                if (!init.parentUpdate) throw new Error("The parent version is unavailable");
                return init.parentUpdate.manifest();
              },
              harnessDigest, record: row => session.recordProjectedEvidence(row),
              ...(init.parentUpdate === undefined ? {} : { inheritedFromSessionId: init.parentUpdate.sessionId }) });
            recordHookControl({ session, ctx, inherited, gate: childGate, scope, descendantScope, descendantStops, approvalMode: childMode,
              stepCeiling: childConfig?.maxStepsPerTurn ?? DEFAULT_AGENT_LOOP_CONFIG.maxStepsPerTurn });
          },
          // HP-04: a child never runs the workspace checks; its parent's turn does (data passed down, never re-read).
          driver: { verifyOnStop: { parent: init.parentChecks ?? "no-checks" }, ...(childConfig === undefined ? {} : { config: childConfig }),
            ...(init.runLimits === undefined ? {} : { runLimits: init.runLimits }) }
        });
      } catch (error) {
        sessionSettled = true; // composeNativeAgent closed it as a failed composition, never `completed`
        throw error;
      }
      opened = true;
      driver = composed.driver;
      // Keep this subscription for the entire continuation lifetime, not just
      // the first turn. A parent's abort permanently prevents further followups.
      ctx.signal?.addEventListener("abort", onParentAbort, { once: true });
      if (ctx.signal?.aborted) onParentAbort();
      let reported = 0;
      let completedTurns = 0;
      const drain = async (text: string): Promise<SubagentRunResult> => {
        if (releaseRequested || resourcesClosed || parentCancelled || ctx.signal?.aborted) {
          return { ok: false, text: "", reason: parentCancelled || ctx.signal?.aborted ? "parent cancelled the child" : "child has been released" };
        }
        if (active) return { ok: false, text: "", reason: "child already has an active turn" };
        active = true;
        activeDone = new Promise<void>(resolve => { endActive = resolve; });
        try {
          driver!.followup(text);
          await Promise.race([driver!.whenIdle(), shutdownFailure]);
          const summary = readAgentRunSummary(init.workspace, ctx.childSessionId, driver!.status);
          const ending = summary.endings.at(-1);
          const stopped = parentCancelled || ctx.signal?.aborted
            ? "parent cancelled the child"
            : releaseRequested || driver!.status === "failed" || summary.endings.length <= completedTurns || ending?.reason !== "complete"
              ? `child turn did not complete (${ending?.reason ?? driver!.status})` : undefined;
          if (summary.unsignedRows > 0) {
            releaseRequested = true;
            return { ok: false, text: "", reason: [stopped,
              `child wrote ${summary.unsignedRows} unsigned row(s); its output has no provenance`].filter(Boolean).join("; ") };
          }
          // A stop changes settlement, not what the child already recorded.
          // Read only fresh text payloads: the terminal summary substitutes
          // missing/pruned-payload diagnostics, which are not the child's words.
          // This read-back retains the existing unsigned refusal; it is not an
          // independent signature/chain verification or a successful-task claim.
          const rows = session.readEvents(), inSummaryStep = compactionSummaryRows(rows);
          const textBlocks = rows.filter(event => event.event_type === "assistant/block" && !inSummaryStep(event)
            && (JSON.parse(event.meta_json) as { blockKind?: unknown }).blockKind === "text");
          const fresh: string[] = [];
          const unavailable = new Set<string>();
          for (const event of textBlocks.slice(reported)) {
            const payload = readEventPayload(init.workspace, event);
            if (payload.status === "ok") fresh.push(payload.bytes.toString("utf8"));
            else unavailable.add(payload.status);
          }
          reported = textBlocks.length;
          completedTurns = summary.endings.length;
          if (stopped !== undefined || unavailable.size > 0) {
            releaseRequested = true;
            const incomplete = unavailable.size === 0 ? undefined
              : `child text payload unavailable (${[...unavailable].join(", ")}); output is incomplete`;
            return { ok: false, text: fresh.join("\n"), reason: [stopped, incomplete].filter(Boolean).join("; ") };
          }
          return { ok: true, text: fresh.join("\n") };
        } catch (error) {
          releaseRequested = true;
          throw error;
        } finally {
          active = false;
          try {
            if (releaseRequested) await finalize();
            // oxlint-disable-next-line no-unsafe-finally -- A child cannot report success after its writer release failed.
            if (releaseError !== undefined) throw releaseError;
          } finally { endActive(); }
        }
      };
      const first = await drain(ctx.goal);
      if (!ctx.continuable || !first.ok || releaseRequested) return first;
      keepAlive = true;
      return { ...first, continuation: { continue: drain, close: release } };
    } finally {
      if (!keepAlive) await release();
      // oxlint-disable-next-line no-unsafe-finally -- A successful turn is not successful owned-resource cleanup.
      if (!keepAlive && releaseError !== undefined) throw releaseError;
    }
  };
  // Declared, so `spawnSubagent` can tell a driver runner from one that says nothing about control.
  return Object.assign(runChild, { hookControl: (control === undefined ? "none" : "inherited") as "none" | "inherited" });
}
