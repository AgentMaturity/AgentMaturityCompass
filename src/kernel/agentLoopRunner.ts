import type { SteeringOwner, SteeringResult } from "../agent/steering.js";
/**
 * One agent turn, run through the COMPOSED tree (plan P3.2, extended by P3.3).
 *
 * WHY THIS MODULE EXISTS. `amc agent-loop run` has to reach `ctx.amcAgentLoop`,
 * and a CLI module may not import the vendored Cordis packages — the
 * architecture gate forbids it, because those packages are not in the published
 * npm tarball and a CLI that imported one would throw `ERR_MODULE_NOT_FOUND` on
 * a normal install. So the composition lives here, under `src/kernel/`, and the
 * CLI reaches it by a RELATIVE dynamic import it is allowed to make and is
 * prepared to find missing.
 *
 * It also settles a question stage 4 would otherwise have dodged: if the CLI
 * built an `AgentDriver` directly, the Cordis services would have no caller but
 * their own tests — the exact shape P2.4 shipped and this phase was told not to
 * repeat. There is therefore ONE path from an operator to a turn, and it runs
 * through every seam: `amcCredentials` → `amcLlm` → `amcPrompt` →
 * (`amcApproval`) → `amcAgentLoop`.
 *
 * WHAT P3.3 ADDED, AND WHERE IT SITS IN THAT ORDER. `amcPrompt` is composed
 * before the loop because the loop needs the `system/prompt` row's id at
 * construction, and because rendering the prompt EARLY is what makes an
 * unresolvable `{{variable}}` cost nothing: it throws with no turn started and
 * no request sent. `amcApproval` is composed only when the caller asked for a
 * gate, and its presence is what permits the system prompt to tell the model
 * that approval exists — see {@link promptProfileFor} for why that is derived
 * rather than configured.
 *
 * THE COMPOSITION IS SEQUENTIAL ON PURPOSE. Each fiber is awaited before the
 * next is registered, so a service that failed to boot fails here, named, rather
 * than leaving its consumer PENDING and the run silently doing nothing. The
 * fibers are disposed in reverse, and the agent-loop fiber's disposer is what
 * cancels any still-running turn as `{kind:"disposed"}` and waits for its
 * `turn/end` — see agentLoopServices.ts for why the wait is not optional.
 *
 * THE SESSION IS OPENED AND CLOSED HERE, and closing happens in a `finally`. An
 * unsealed session with no close is reported by the verifier as INTERRUPTED,
 * which is the right verdict for a process that died and the wrong one for a
 * command that finished.
 */
import type { CallerHarnessInputs } from "../harness/harnessEvidence.js";
import { Context } from "./amcRuntime.js";
import { randomUUID } from "node:crypto";
import { gateToolCallsOnApproval, type ToolApprovalGateOptions } from "../agent/approvalGate.js";
import { bindMcpSampling, type ComposedMcpSampling } from "./nativeMcpSamplingBinding.js";
import type { ApprovalMode } from "../approvals/approvalModes.js";
import type { AgentLoopConfig, AgentStatus, CancelOptions, InboxReceipt, LoopHooks, LoopNotification } from "../agent/loopTypes.js";
import type { LoopRoute } from "../agent/stepRunner.js";
import { RouteFailover, refuseForkOfMovedSession } from "../agent/routeFailover.js";
import { resolveVerifyOnStop } from "../agent/verifyOnStop.js";
import { EMPTY_TOOL_SEAM, keepToolsClosed, type AgentToolSeam } from "../agent/toolSeam.js";
import type { CommandLimits } from "../agent/commandLimits.js";
import type { NativeShellReadiness } from "../sandbox/nativeShellGate.js";
import type { NativeValidationPlan, NativeValidationResult } from "../agent/nativeValidation.js";
import { projectNativeValidation } from "../agent/nativeValidationProjection.js";
import type { ApprovalAnswerer } from "../approvals/seam/approvalSeamTypes.js";
import type { ApprovalSeamInit } from "../approvals/seam/approvalSeam.js";
import { cliInitiator } from "../approvals/approvalEngine.js";
import type { LlmRouteConfig } from "../llm/adapter/adapterRegistry.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import type { RequestEncoderRegistry } from "../llm/request/requestEncoder.js";
import type { LiveTextPreviewEvent } from "../llm/adapter/liveTextPreview.js";
import type { AgentPromptProfileOptions } from "../prompt/agentPromptProfile.js";
import type { ForkWords } from "../session/forkWords.js";
import type { SessionService } from "../session/sessionService.js";
import { nativeStartNotice, startNativeSessionService } from "../session/nativeSessionService.js";
import { materializeNativeImages, snapshotNativeImages, type NativeImageInput } from "../attachments/nativeImageInput.js";
import { materializeNativeAudioParts, snapshotNativeAudioParts, type NativeAudioPart } from "../attachments/nativeAudioInput.js";
import { forkSession, resumeSession, type ResumeReport } from "../session/sessionResume.js";
import { reconcileInterruptedCalls } from "../session/resumeRules.js";
import { defaultResumeAdapters } from "../lighthouse/finance/financeResumeAdapter.js";
import type { ReconcileAdapter } from "../actions/reconcile.js";
import type { RecoveryClaimant } from "../session/sessionRecovery.js";
import type { SessionLineage } from "../session/sessionApiTypes.js";
import { rootIdentity } from "../agent/delegationIdentity.js";
import type { SubagentRunContext, SubagentRunner } from "../agent/subagentSpawn.js";
import { parseSubagentStopConditions } from "../agent/subagentStopConditions.js";
import type { ActionClass, EvidenceEvent } from "../types.js";
import { createDriverRunner, type DriverRunnerInit } from "../agent/subagentRunner.js";
import { sealComposedSession } from "./composedSessionSeal.js"; import { CleanupUnconfirmed } from "../agent/cleanupUnconfirmed.js";
import { LeasePrincipalRefused } from "../leases/leasePrincipal.js";
import { nativeLeaseFields } from "../leases/nativeRunIdentity.js";
import { planRequiresAgentLease, planRequiresPrincipal } from "../tools/guards/compiledPolicyGuard.js";
import { loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { refuseRetired } from "../lifecycle/reassessment.js";
import { admitNativeSessionAtOpen, type ShadowAdmission } from "../lifecycle/admitNativeUpdate.js";
import { nativeSessionManifest } from "../lifecycle/versionManifest.js";
import { runDueSchedules, type ScheduleRunResult } from "../autonomy/scheduleRunner.js";
import { runGoalRounds, type GoalRoundsResult } from "../autonomy/goalRounds.js";
import { goalRoundChecks } from "../autonomy/goalChecks.js";
import { assertNonModelPassAdmission, leavesResumeAsFound, runWorkflowPass, type WorkflowPassOptions } from "../workflow/workflowPass.js";
import type { WorkflowRunResult } from "../workflow/workflowRunner.js";
import { assertNativeScheduleAdmission } from "../autonomy/scheduleService.js";
import type { SubagentCapability } from "../agent/delegateTool.js";
import type { TurnCancelCause } from "../session/sessionTypes.js";
import { amcVersion } from "../version.js";
import { compositionDigestOf, policyDigestOf, promptProfileFor } from "./composedTurnIdentity.js";
import { serviceOn } from "./approvalSeamRunner.js";
import { planModePreStep } from "../agent/planMode.js";
import { childRunLimits, limitFamily, limitNamed, type RunLimitBreach, type RunLimits } from "../agent/runLimits.js";
import { priorUse } from "../budgets/aboutUsage.js";
import { credentialsServices, CREDENTIALS_SEAM } from "./services/credentialsServices.js";
import { projectEnvAdmitted } from "../security/workspaceTrust.js";
import type { CredentialsSeamService, CredentialsServiceConfig } from "./services/credentialsServices.js";
import { llmServices, LLM_SEAM } from "./services/llmServices.js";
import type { LlmSeamService } from "./services/llmServices.js";
import { promptServices, PROMPT_SEAM } from "./services/promptServices.js";
import type { PromptSeamService } from "./services/promptServices.js";
import { approvalServices, APPROVAL_SEAM } from "./services/approvalServices.js";
import type { ApprovalSeamService } from "./services/approvalServices.js";
import { agentLoopServices, AGENT_LOOP_SEAM } from "./services/agentLoopServices.js";
import type { AgentLoopSeamService } from "./services/agentLoopServices.js";
import { assertSecondSessionWriter } from "../persistence/openSessionEventStore.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import { prepareCompositionEvidence, recordNativeComposition } from "../prompt/context/nativeCompositionContext.js";
import type { NativeResourceStatus } from "../prompt/context/nativeResourceStatus.js";
import type { CompositionSource } from "../prompt/context/compositionProvenance.js";
import { renderPrompt } from "../prompt/assembly/interpolate.js";
import { storageAdmissionRefusal } from "../residency/admissionWords.js";
/** The section name a pinned system prompt is registered under. */
export const PINNED_PROMPT_SECTION = "host:pinned-prompt";

/**
 * Order of the pinned section.
 *
 * It is a `complete` section, so it replaces the section LIST rather than
 * joining it and the order never decides anything — but a registered section
 * still needs one, and a value below the harness identity says plainly that this
 * is the whole prompt and not an addition to the front of it.
 */
export const PINNED_PROMPT_ORDER = -1000;

/** Deployment-level prompt choices. The workspace, agent and guardrails are derived. */
export type ComposedPromptOptions = Omit<
  AgentPromptProfileOptions,
  "workspace" | "agentId" | "approvalGated"
>;

/** How this run gates tool calls on a human. */
export interface ComposedApprovalGate extends ToolApprovalGateOptions {
  /**
   * Answerers consulted AHEAD of the approvals engine, in order.
   *
   * The ADR-5 dev-profile exception is composed here and nowhere else — see
   * src/approvals/seam/devProfileException.ts. It is a parameter rather than a
   * flag because an exception has to be constructed, and constructing one
   * requires stating a tracked id, a person and an expiry.
   */
  readonly answerers?: readonly ApprovalAnswerer[];
  /** Reports the engine request id the moment it exists, so a UI can render the prompt. */
  readonly onRaised?: ApprovalSeamInit["onRaised"];
}

/** What a caller may do to a turn while it runs. */
export interface ComposedTurnHandle {
  readonly sessionId: string;
  resourceStatus(): NativeResourceStatus;
  /** Stop the turn. The cause rides inside the signed `turn/end`. */
  cancel(cause: TurnCancelCause, options?: CancelOptions): void;
  /** Permanently close admission and bound the active driver drain. */
  shutdown(): Promise<boolean>;
  /** Steer the nearest step boundary through the durable inbox (SH-LOOP-02). The receipt is the signed `loop/inbox` row. */
  steer(text: string, clientRequestId?: string): InboxReceipt;
  steerChat?(text: string): Promise<SteeringResult>;
  /** Queue a follow-up that gets its own turn. */
  queue(text: string, clientRequestId?: string): InboxReceipt;
  /** Remove one pending submission; false when it was already claimed or unknown. */
  withdraw(messageId: string): boolean;
  /** The session's committed rows so far, for a live consumer that authenticates them itself (SH-UI-01). */
  readEvents(): readonly EvidenceEvent[];
}

/** Narrow evidence capability for tools, bound to the actual selected session. */
export interface ComposedToolSession {
  readonly sessionId: string;
  readonly recordProjectedEvidence: SessionService["recordProjectedEvidence"];
  readonly assertWritable: SessionService["assertWritable"];
  readonly retainFileCheckpoint: SessionService["retainFileCheckpoint"]; readonly retainOversizeInput: SessionService["retainOversizeInput"]; // HL-20
  readonly readEvents: SessionService["readEvents"];
}

export interface ComposedTurnOptions {
  readonly workspace: string;
  readonly agentId: string;
  readonly resourceStatus?: () => NativeResourceStatus;
  readonly compositionSources?: readonly CompositionSource[];
  /** Explicit owner-driven due pass, not a model turn, timer or resumable task. */
  readonly schedulePass?: {
    readonly now: number;
    readonly expectedSchedulesDigest: string;
    readonly expectedToolsDigest: string;
    readonly signal?: AbortSignal;
  };
  /**
   * The session id to open, minted when absent.
   *
   * Supplied by a caller that must know it BEFORE the turn starts -- notably one
   * building an `agentToolset`, whose tool evidence has to name the session its
   * calls ran in. Without this the toolset was constructed before the session
   * existed and had nothing truthful to name.
   */
  readonly sessionId?: string;
  /**
   * Continue an EXISTING, unsealed session as its next writer (AMC-1511).
   * Requires `sessionId`. Verification, liveness and crash recovery happen in
   * sessionResume.ts before anything is dispatched; a refusal throws
   * SessionResumeRefused and this turn never starts.
   */
  readonly resume?: {
    readonly claimant: RecoveryClaimant;
    readonly staleAfterMs?: number;
    /** Claim a remote or unresponsive writer whose lease lapsed one lease ago; the reason is recorded (P2-12). */
    readonly takeover?: { readonly reason: string };
    /** Override the workspace's opt-in read-only resume adapters (P1-04). */
    readonly reconcileAdapters?: ReadonlyMap<string, ReconcileAdapter>;
  };
  /** Open a NEW session whose open row names this parent's verified final row. */
  readonly forkFrom?: { readonly parentSessionId: string; readonly claimant: RecoveryClaimant; readonly inheritConversation?: false; readonly handoffNote?: string; readonly words?: ForkWords; readonly forkTurn?: "finished" };
  /**
   * Leave the session unsealed at exit so another process can resume it. The
   * turn is still sealed; only the session-level seal is deferred. Default
   * false: a run seals its session, as it always has.
   */
  readonly keepOpen?: boolean;
  /**
   * Pins the exact `system/prompt` text, bypassing assembly.
   *
   * Registered as a `complete` section, so it REPLACES the assembled sections
   * rather than joining them. Omitted — the ordinary case — the prompt is
   * assembled from the profile, which is what gives a run its identity.
   */
  readonly systemPrompt?: string;
  /**
   * Deployment prompt choices: persona, identity override, instruction budgets.
   *
   * Omitted alongside a pinned `systemPrompt`, the run carries NO runtime
   * context: pinning the prompt is a statement about exactly what the model
   * sees, and quietly appending a snapshot to it would falsify that statement.
   * Omitted on its own, the default native-agent profile applies.
   */
  readonly promptProfile?: ComposedPromptOptions;
  /**
   * Compose the approval seam and put it in front of every tool call.
   *
   * Its presence is also what lets the system prompt tell the model that
   * approval exists — see {@link promptProfileFor}. A composition that claimed
   * the guardrail without installing it would be lying to the model in a signed
   * row, so the claim is derived from the gate rather than configured beside it.
   */
  readonly approvalGate?: ComposedApprovalGate;
  /** The operator's approval mode (SH-SANDBOX-04), inherited by every delegated child this turn composes. */
  readonly approvalMode?: ApprovalMode;
  /** The prompt that opens the turn. Enters the durable inbox like any other message. */
  readonly prompt: string;
  /** CLI-only preparation and screening of the opening message, bound to the session writer. */
  readonly prepareMcpPrompt?: (session: ComposedToolSession) => Promise<string>;
  /** Original image bytes, captured before asynchronous composition and queued durably. */
  readonly images?: readonly NativeImageInput[];
  readonly audioParts?: readonly NativeAudioPart[];
  readonly route: LoopRoute;
  /** HP-09: signed fallback routes, in order, each registered in `routes`; the root loop alone moves to them. */
  readonly fallbackRoutes?: readonly LoopRoute[];
  /** Routes registered on the composed `amcLlm`. Must include `route.providerId`. */
  readonly routes: readonly LlmRouteConfig[];
  /** Replaces the platform `fetch` — the stub provider answers in-process. */
  readonly transport?: HttpTransport;
  /** Encoders beyond the built-ins, for a route whose encoder is loaded at selection (P1-38 pi-ai). */
  readonly encoders?: RequestEncoderRegistry;
  readonly tools?: AgentToolSeam;
  readonly validation?: NativeValidationPlan;
  /** HP-04: false turns the workspace's checks after edits off for this run (recorded on each turn). */
  readonly verifyOnStop?: false;
  /** Binds prebuilt tools after new/resume/fork selects the writer, before dispatch. */
  readonly bindToolSession?: (session: ComposedToolSession) => void;
  readonly mcpSampling?: ComposedMcpSampling;
  readonly config?: Partial<AgentLoopConfig>;
  readonly credentials?: CredentialsServiceConfig;
  /** Live-only mirror. Never load-bearing: the log is the record. */
  readonly notify?: (notification: LoopNotification) => void;
  readonly onLiveText?: (event: LiveTextPreviewEvent) => void;
  /** Called once the driver exists and before the prompt is sent. */
  readonly onReady?: (handle: ComposedTurnHandle) => void;
  /** The parent's resolved shell decision, which in-process children inherit and never widen (P0-06). */
  readonly parentShell?: NativeShellReadiness; readonly commandLimits?: CommandLimits | undefined; readonly webSearchProvider?: DriverRunnerInit["webSearchProvider"];
  /**
   * The run's lease (P1-79, runLease), which in-process children inherit: delegated ones and a schedule pass's. Under a
   * plan that requires a principal, a run that may spawn them without one is refused before its session opens. Never in
   * a digest.
   */
  readonly leaseToken?: string;
  /**
   * Let this run delegate to in-process children (P6.1a).
   *
   * INVERTED ON PURPOSE. The capability needs three things only this function
   * has once composition is done — the parent's `SessionService`, so the
   * delegation rows land in the parent's own log; a way to build an `LlmRuntime`
   * bound to a CHILD's session, since `LlmRuntime` captures its session at
   * construction; and the rendered system prompt. None of them exist when a
   * caller builds its toolset, so the caller cannot construct the capability and
   * this function cannot know what to do with it. So the kernel builds it and
   * hands it over; the caller decides where it goes — in practice
   * `toolset.grantSubagents(capability)` (the delegation tools), which works after
   * construction because `seam.schemas()` re-reads the registry each step.
   */
  readonly delegation?: {
    /**
     * The action classes a delegate may invoke, declared by the OPERATOR.
     *
     * Threaded because the kernel's grant is the only call site in the codebase:
     * without it `delegationScope` is honoured by `spawnSubagent`, enforced by
     * `createDriverRunner` and projected as evidence, while nothing can ever set
     * it — three layers gated on a field no caller could populate.
     */
    readonly scope?: readonly ActionClass[];
    /** Operator-selected lifetime limits, enforced before each child dispatch. */
    readonly stopConditions?: readonly string[];
    /**
     * Execute children with this instead of the in-process driver.
     *
     * The kernel builds `createDriverRunner` because only it can: that runner
     * needs the parent's session and a factory for a CHILD-session-bound
     * `LlmRuntime`. A foreign runner needs neither — it spawns a separate
     * process — so a caller holding a self-contained executor supplies it here
     * rather than the kernel growing a provider registry it has no business
     * owning.
     */
    readonly runner?: SubagentRunner;
    readonly maxDepth?: number;
    readonly maxActiveChildren?: number;
    /** Receives the composed capability. Called once, before the first turn. */
    grant(capability: SubagentCapability): void;
  };
  readonly steeringOwner?: SteeringOwner;
  readonly onSteer?: { readonly afterMs: number; readonly text: string };
  /**
   * Run the prompt as a goal for bounded rounds (D45) instead of one turn: each round is one in-process delegated child
   * under this run's delegation grant, seeing the previous round's answer, through `runGoalRounds`. Requires in-process
   * delegation; `maxRounds` is the hard ceiling and nothing extends it.
   */
  readonly goalRounds?: { readonly maxRounds: number; readonly signal?: AbortSignal; readonly handsOff?: readonly string[]; readonly handsOffTaken?: Readonly<Record<string, string>>; readonly onRound?: (round: number) => void };
  /** Run a reviewed workflow plan headless under this run's delegation grant (SH-ORCH-03) instead of a model turn. */
  readonly workflowPass?: WorkflowPassOptions;
  /**
   * Plan mode (SH-LOOP-04): the caller's toolset was narrowed with `applyPlanMode`, the model is told so through the
   * always-registered plan-mode context plugin, and a signed NATIVE_PLAN_MODE audit names the turn. Per turn, never in a
   * digest: the executing turn resumes the same session without it.
   */
  readonly planMode?: { readonly withheldTools: readonly string[] };
  /** Operator run limits (SH-LOOP-06), enforced by the driver and recorded when they fire; not part of the policy digest. */
  readonly runLimits?: RunLimits;
  /** HP-35: the caller's harness inputs (credentials home, dispatch and tool modes, a skill's tool filter). */
  readonly harness?: CallerHarnessInputs;
  /** HP-42 shadow run: admission requires exactly the candidate version and writes a shadow row, not a canary assignment. */
  readonly shadow?: ShadowAdmission;
}

export interface ComposedTurnOutcome {
  readonly sessionId: string;
  /** The driver's terminal state. `failed` means the spine refused a closer. */
  readonly status: AgentStatus;
  /** Mechanical schedule outcomes, never goal-quality or cold-verification claims. */
  readonly scheduleResults?: readonly ScheduleRunResult[];
  /** How a goal-rounds run stopped; mechanical, never a goal-quality claim. */
  readonly goalRounds?: GoalRoundsResult;
  readonly workflow?: WorkflowRunResult;
  readonly validation: NativeValidationResult;
  /**
   * The `system/prompt` row every request in this run cites.
   *
   * Returned so a caller can read the prompt back out of the SIGNED LOG rather
   * than trusting a copy this function handed it. The two would agree today;
   * only one of them is evidence.
   */
  readonly systemPromptEventId: string;
  /** The section names in the order they assembled, for an operator summary. */
  readonly promptSections: readonly string[];
  /** Set when this turn continued an existing session (AMC-1511). */
  readonly resumed?: ResumeReport | null;
  readonly orphanSessions?: ResumeReport["orphanSessions"];
  /** Set when this session was forked from a verified parent. */
  readonly parent?: SessionLineage | null;
  /** True when the session was left unsealed for a later process. */
  readonly keptOpen?: boolean;
  /** Set when an operator run limit ended this run's work; the signed `loop/cancel` row carries the same cause. */
  readonly runLimit?: RunLimitBreach;
  /** The turn guard (repeated call, malformed responses, denials) that ended a turn of this run, if any. */
  readonly guardStop?: RunLimitBreach;
}

/**
 * Compose the seams, run ONE turn to completion, and tear the tree down.
 *
 * "To completion" means `whenIdle()`: a follow-up queued by a tool, or a steer
 * that arrived while the turn was stopping, runs before this returns. That is
 * the loop's own definition of done, and second-guessing it here would let a
 * command exit with work still committed to the inbox.
 */
export async function runComposedTurn(options: ComposedTurnOptions): Promise<ComposedTurnOutcome> {
  if (options.audioParts !== undefined && (options.prompt !== "" || (options.images?.length ?? 0) > 0 || options.schedulePass !== undefined)) {
    throw new Error("Audio input requires its complete ordered sequence, without legacy prompt/images or schedule execution.");
  }
  // SH-LOOP-04: plan mode narrows the ROOT toolset only. Children, goal rounds and schedule passes build their toolsets
  // afresh, so the restriction and its signed per-turn claim would not hold for them, unless they only read: refused before any session row.
  if (options.planMode !== undefined && ((options.delegation !== undefined && options.delegation.scope?.join() !== "READ_ONLY") || options.goalRounds !== undefined || options.schedulePass !== undefined)) {
    throw new Error("Plan mode narrows the root toolset only; delegation beyond READ_ONLY, goal rounds and schedule passes cannot run under it. No session was opened.");
  }
  // SH-LOOP-06: goal rounds, schedules and workflows start no root driver. The rounds of a goal count tokens and dollars together;
  // a limit that could not be enforced is refused rather than silently dropped.
  if (options.runLimits !== undefined && (options.goalRounds !== undefined && (options.runLimits.maxTurns ?? options.runLimits.deadlineMs) !== undefined || options.schedulePass !== undefined || options.workflowPass !== undefined)) {
    throw new Error("Run limits bound the root driver. Goal rounds, schedule passes and workflow passes run no root turn. No session was opened.");
  }
  const family = limitFamily(), audioParts = options.audioParts === undefined ? undefined : materializeNativeAudioParts(snapshotNativeAudioParts(options.audioParts));
  const images = materializeNativeImages(snapshotNativeImages(options.images));
  if (options.schedulePass !== undefined) {
    if (options.resume !== undefined || options.forkFrom !== undefined || options.keepOpen
      || options.delegation !== undefined || options.tools !== undefined || options.validation !== undefined
      || options.onSteer !== undefined || options.prompt !== "" || images.length > 0 || options.approvalGate === undefined
      || (options.approvalGate.answerers?.length ?? 0) > 0 || options.approvalGate.toolNames !== undefined
      || options.approvalGate.gatesClasses !== undefined || options.approvalGate.exemptToolNames !== undefined) {
      throw new Error("A native schedule pass requires a fresh owned session, native leaf runners and the actual all-tools signed approval gate. Resume, custom runners/tools, validation, approval exceptions and ordinary prompts are not schedule admission.");
    }
    if (!Number.isSafeInteger(options.schedulePass.now) || options.schedulePass.now < 0) throw new Error("Invalid native schedule clock.");
    if (options.schedulePass.signal?.aborted) throw new Error("Native schedule pass cancelled before composition.");
    assertNativeScheduleAdmission({ workspace: options.workspace, ...options.schedulePass,
      approvalClass: options.approvalGate.actionClass });
  }
  assertNonModelPassAdmission(options, images.length);
  // P1-79: no in-process child may run without the run's principal; refused before any session row, spawn or lease.
  if ((options.schedulePass !== undefined || (options.delegation !== undefined && options.delegation.runner === undefined))
    && options.leaseToken === undefined && planRequiresPrincipal(options.workspace)) {
    throw new LeasePrincipalRefused("the active plan requires a principal for every tool call, and this run holds no lease for its in-process children to inherit; no session was opened");
  }
  // AXR-20: refuse a lease-less run with root tools once, before any session row, instead of denying every governed call.
  if (options.tools !== undefined && options.leaseToken === undefined && planRequiresAgentLease(loadActiveCompiledPolicy(options.workspace))) {
    // Session open would refuse this workspace's storage first: say that reason in words rather than "start it from Studio".
    const held = storageAdmissionRefusal(options.workspace);
    if (held !== null) throw new Error(`RESIDENCY_REFUSED: ${held.message}`);
    throw new Error("IDENTITY_UNRESOLVED: the active plan's identity-binding requires a verified agent lease for every tool call, and this run holds none; no session was opened. Start the task from Studio, or issue a lease with `amc lease issue` and pass it with --lease-file <path> (a private 0600 file).");
  }
  if (options.delegation !== undefined) {
    // An in-process child opens a second session writer; a foreign runner's process opens none here.
    if (options.delegation.runner === undefined) assertSecondSessionWriter(options.workspace, "In-process delegation");
    const parsed = parseSubagentStopConditions(options.delegation.stopConditions);
    if (!parsed.ok) throw new Error(`Delegation stop conditions: ${parsed.reason}`);
    // Pin the operator's declaration before asynchronous composition or provider
    // work. A later caller mutation cannot change the child authorization.
    options = { ...options, delegation: Object.freeze({ ...options.delegation,
      ...(options.delegation.scope === undefined ? {} : { scope: Object.freeze([...options.delegation.scope]) }),
      ...(options.delegation.stopConditions === undefined ? {} : { stopConditions: Object.freeze([...parsed.conditions]) })
    }) };
  }
  // HP-09: no compiled plan names fallback routes, so under an active plan a list would be an unreviewed model change.
  if ((options.fallbackRoutes?.length ?? 0) > 0 && loadActiveCompiledPolicy(options.workspace) !== null) {
    throw new Error("FALLBACK_ROUTES_REFUSED: this workspace runs under an active compiled plan, and the plan names no fallback routes. Remove `fallbacks` from the preset; no session was opened.");
  }
  const profile = promptProfileFor(options);
  const identity = {
    agentId: options.agentId,
    harnessVersion: amcVersion,
    compositionDigest: compositionDigestOf(options, profile),
    policyDigest: policyDigestOf(options)
  };
  refuseRetired(options.workspace, options.agentId); // P2-23: before any session row
  let session: SessionService, closedTools: readonly string[] = [], answered: ComposedTurnOutcome | undefined;
  let resumed: ResumeReport | null = null;
  let parent: SessionLineage | null = null;
  if (options.resume !== undefined) {
    if (options.sessionId === undefined) throw new Error("runComposedTurn: resume requires sessionId");
    ({ service: session, report: resumed, closedTools } = resumeSession({ workspace: options.workspace, sessionId: options.sessionId, ...options.resume, ...identity, legacyCompositionDigest: (skills) => compositionDigestOf(options, profile, skills) }));
  } else if (options.forkFrom !== undefined) {
    refuseForkOfMovedSession(options.workspace, options.forkFrom.parentSessionId);
    const { parentSessionId, claimant, inheritConversation, handoffNote, words, forkTurn } = options.forkFrom;
    ({ service: session, parent, closedTools } = forkSession({ workspace: options.workspace, parentSessionId, claimant, inheritConversation, handoffNote, words, forkTurn, ai: { provider: options.route.providerId, model: options.route.model }, leaseToken: options.leaseToken, ...identity }));
  } else {
    session = startNativeSessionService(options.workspace, { sessionId: options.sessionId ?? randomUUID(), ...identity, ...nativeLeaseFields(options.workspace, options.agentId, options.leaseToken) });
  }
  const orphanNotice = nativeStartNotice(session);
  session = redactingSessionFor(session);
  const sessionId = session.sessionId;
  const ctx = new Context();
  const fibers: { dispose(): Promise<void> }[] = [];
  let steerTimer: NodeJS.Timeout | null = null;
  /** Set once the loop (or schedule pass) is ready; until then a throw is a failed composition, never a completion. */
  let composed = false;
  let hostShutdown = false, untouchedResume = false;
  let loopOwner: AgentLoopSeamService | undefined;

  try {
    // P2-12: interrupted calls follow their resume rules before this turn's first request; nothing is dispatched again.
    if (resumed !== null) {
      resumed = { ...resumed, interruptedCalls: await reconcileInterruptedCalls({ workspace: options.workspace, session,
        adapters: options.resume?.reconcileAdapters ?? defaultResumeAdapters(options.workspace, options.agentId) }) };
    }
    const toolSession: ComposedToolSession = {
      sessionId,
      recordProjectedEvidence: (row) => session.recordProjectedEvidence(row),
      assertWritable: () => session.assertWritable(),
      retainFileCheckpoint: (bytes, callId, cap) => session.retainFileCheckpoint(bytes, callId, cap), readEvents: () => session.readEvents(), retainOversizeInput: (what, bytes, cap, subject) => session.retainOversizeInput(what, bytes, cap, subject)
    };
    options.bindToolSession?.(toolSession);
    keepToolsClosed(options.tools, closedTools); // what a skill closed on an earlier line of this chat
    // Smoke L-3: a keyless composition (no route names a credential) never reads, or permission-checks, the store.
    const credentialsFiber = ctx.plugin(credentialsServices, { projectEnvAdmitted, ...options.credentials, // HL-24: .env only in a trusted folder
      ...(options.routes.every(route => route.credentialRef === null) ? { lazy: true } : { needs: options.routes.map(({ credentialRef: ref }) => ref) }) });
    await credentialsFiber.await();
    fibers.push(credentialsFiber);

    const llmFiber = ctx.plugin(llmServices, {
      session,
      credentials: serviceOn<CredentialsSeamService>(ctx, CREDENTIALS_SEAM.name),
      routes: options.routes,
      ...(options.onLiveText === undefined ? {} : { onLiveText: options.onLiveText }),
      ...(options.transport !== undefined ? { transport: options.transport } : {}),
      ...(options.encoders !== undefined ? { encoders: options.encoders } : {})
    });
    await llmFiber.await();
    fibers.push(llmFiber);
    // An unknown route fails composition here, before any prompt row or request (DXA-13).
    for (const route of [options.route, ...options.fallbackRoutes ?? []]) serviceOn<LlmSeamService>(ctx, LLM_SEAM.name).pin({ providerId: route.providerId, model: route.model });

    const promptFiber = ctx.plugin(promptServices, { profile, sessionId, session, route: options.route,
      ...(options.resourceStatus === undefined ? {} : { resourceStatus: options.resourceStatus }) });
    await promptFiber.await();
    fibers.push(promptFiber);
    const prompt = serviceOn<PromptSeamService>(ctx, PROMPT_SEAM.name);

    // Rendered BEFORE the loop is composed, so an unknown `{{variable}}` throws
    // here — with no turn started, no request sent, and a session that closes
    // cleanly in the `finally`. A prompt with a hole in it never reaches a model.
    const promptAssembly = prompt.assemble();
    const systemPromptText = renderPrompt(promptAssembly);
    const systemPromptRef = session.recordSystemPrompt(systemPromptText);

    const gate = options.approvalGate;
    let approval: ApprovalSeamService | null = null;
    if (gate !== undefined) {
      const approvalFiber = ctx.plugin(approvalServices, {
        session,
        workspace: options.workspace,
        agentId: options.agentId,
        // P1-78 on the CLI too (P2-13): the OS account running this turn initiates its approvals, so it cannot approve them.
        initiator: cliInitiator(),
        ...(gate.answerers === undefined ? {} : { answerers: gate.answerers }),
        ...(gate.onRaised === undefined ? {} : { onRaised: gate.onRaised }),
        ...(gate.refuses === undefined ? {} : { refuses: gate.refuses })
      });
      await approvalFiber.await();
      fibers.push(approvalFiber);
      approval = serviceOn<ApprovalSeamService>(ctx, APPROVAL_SEAM.name);
    }

    // The COMPOSED seam gates the COMPOSED tools. A gate built over a seam this
    // function constructed on the side would be a second approval path, and the
    // second one is always the one that forgets a rule.
    //
    // A gate with no tool seam still wraps EMPTY_TOOL_SEAM rather than being
    // skipped. That keeps the invariant the system prompt depends on airtight:
    // when `approvalGate` is set, EVERY call this loop can make goes through an
    // approval — including the invented call a model makes at a mount that
    // offers nothing — so the sentence telling the model so is true of the whole
    // composition and not only of its configured half.
    const tools: AgentToolSeam | undefined =
      approval === null || gate === undefined
        ? options.tools
        : gateToolCallsOnApproval(options.tools ?? EMPTY_TOOL_SEAM, approval, gate);
    // P2-23 reassessment triggers and P2-26 change envelopes run on the rendered prompt and composed tools, before the first request.
    let liveManifest: ReturnType<typeof nativeSessionManifest> | undefined;
    const manifest = () => liveManifest ??= nativeSessionManifest({ workspace: options.workspace,
      agentId: options.agentId, providerId: options.route.providerId, model: options.route.model, systemPrompt: systemPromptText,
      harnessVersion: identity.harnessVersion, compositionDigest: identity.compositionDigest, fallbacks: options.fallbackRoutes,
      tools: options.tools === undefined ? "none" : "workspace", surface: options.tools ?? EMPTY_TOOL_SEAM });
    const evidence = prepareCompositionEvidence(session, () => recordNativeComposition(session, promptAssembly, tools ?? EMPTY_TOOL_SEAM,
      options.route, options.compositionSources, options.fallbackRoutes, { settings: options, ...(options.harness === undefined ? {} : { caller: options.harness }) }));
    admitNativeSessionAtOpen({ workspace: options.workspace, agentId: options.agentId, manifest, harnessDigest: evidence.harnessDigest,
      recordUpdate: row => session.recordProjectedEvidence(row), sessionId: session.sessionId, priorRows: () => session.readEvents(), shadow: options.shadow });
    evidence.record();
    const failover = (options.fallbackRoutes?.length ?? 0) === 0 ? undefined : new RouteFailover(options.route, options.fallbackRoutes!, session.readEvents());
    failover?.recordPlan(session);
    const userPrompt = options.prepareMcpPrompt === undefined ? options.prompt : await options.prepareMcpPrompt(toolSession);
    if (options.mcpSampling !== undefined) bindMcpSampling(options.mcpSampling, options, session, identity, approval,
      serviceOn<LlmSeamService>(ctx, LLM_SEAM.name), serviceOn<CredentialsSeamService>(ctx, CREDENTIALS_SEAM.name), failover);

    // Always present, so context reaches the model whether or not anyone asked
    // to watch. `notify` is the live mirror and is optional; `preStep` is how the
    // workspace's own instructions get in front of the agent, and is not.
    const hooks: LoopHooks = {
      // Plan mode records its signed per-turn fact inside each turn the run opens; see planModePreStep.
      preStep: options.planMode === undefined ? prompt.preStep : planModePreStep(session, options.planMode, prompt.preStep),
      turnStopping: () => Promise.resolve(),
      notify:
        options.notify ??
        ((): void => {
          // A run with no observer is a normal configuration, not an error.
        })
    };

    // Built here because nowhere else has all three inputs: the parent's own
    // session for the delegation rows, a child-session-bound LLM factory, and
    // the prompt this composition rendered.
    if (options.delegation !== undefined || options.schedulePass !== undefined) {
      const llmSeam = serviceOn<LlmSeamService>(ctx, LLM_SEAM.name);
      // A recursive native closure uses each child's own identity, session and
      // inherited scope. The existing spawn boundary enforces the real depth.
      // An explicitly supplied foreign runner keeps its existing contract.
      let runner = options.delegation?.runner;
      const expectedToolsDigest = tools?.expectedToolsDigest ?? options.schedulePass?.expectedToolsDigest;
      // Non-model passes bypass root model preparation, which ordinarily rechecks the shared tool policy before dispatch.
      if (expectedToolsDigest !== undefined && (options.workflowPass !== undefined || options.goalRounds !== undefined)) tools?.schemas();
      if (runner === undefined) {
        const runNative: SubagentRunner = (child) => runner!(child);
        runner = createDriverRunner({
          workspace: options.workspace,
          parentUpdate: { sessionId: session.sessionId, manifest: () => {
            if (liveManifest === undefined) throw new Error("The parent version was not captured when its session opened");
            return liveManifest;
          } },
          makeLlm: (childSession) => llmSeam.runtimeForSession(childSession),
          // HP-09: a child is given the route the session is on when it is spawned, never the list.
          route: failover === undefined ? options.route : failover.view(options.route),
          systemPrompt: prompt.render(),
          // The SAME control the root loop is about to run under (IMPL-3): a
          // child governed by a different waterfall than its parent is a child
          // the parent's guards cannot see. `notify` is deliberately not part
          // of it; see `LoopHookControl`.
          hookControl: hooks,
          // HP-04: the root's own setting, handed down as data so no child reads the workspace checks again.
          parentChecks: resolveVerifyOnStop(options.workspace, options.validation !== undefined, options.verifyOnStop).setting,
          harnessVersion: amcVersion,
          compositionDigest: compositionDigestOf(options, profile),
          policyDigest: policyDigestOf(options),
          ...(options.config === undefined ? {} : { config: options.config }),
          ...(gate === undefined ? {} : { approvalGate: gate }),
          ...(options.approvalMode === undefined ? {} : { approvalMode: options.approvalMode }),
          ...(options.parentShell === undefined ? {} : { parentShell: options.parentShell }), commandLimits: options.commandLimits, ...(options.webSearchProvider === undefined ? {} : { webSearchProvider: options.webSearchProvider }),
          ...(options.runLimits === undefined ? {} : { runLimits: childRunLimits(options.runLimits, family) }), ...(expectedToolsDigest === undefined ? {} : { expectedToolsDigest }),
          ...(options.leaseToken === undefined ? {} : { leaseToken: options.leaseToken }),
          ...(options.delegation === undefined ? {} : { grantDelegation: { runner: runNative,
            ...(options.delegation.maxDepth === undefined ? {} : { maxDepth: options.delegation.maxDepth }),
            ...(options.delegation.maxActiveChildren === undefined ? {} : { maxActiveChildren: options.delegation.maxActiveChildren }),
            ...(options.delegation.scope === undefined ? {} : { delegationScope: options.delegation.scope }),
            ...(options.delegation.stopConditions === undefined ? {} : { stopConditions: options.delegation.stopConditions }) } })
        });
        // The forwarding closure carries the driver runner's declaration, so a
        // grandchild spawn is not recorded as an undeclared runner in its parent.
        Object.assign(runNative, { hookControl: runner.hookControl });
      }
      const passOutcome = (result: Pick<ComposedTurnOutcome, "scheduleResults" | "workflow" | "goalRounds">): ComposedTurnOutcome => ({
        sessionId, status: "idle", ...result, ...orphanNotice, validation: projectNativeValidation(options.workspace, session.readStoredEvents()),
        systemPromptEventId: systemPromptRef.eventId, promptSections: prompt.assemble().sections.map(section => section.name)
      });
      if (options.schedulePass !== undefined) {
        composed = true;
        const pass = options.schedulePass;
        const nativeRunner = runner;
        const scheduleResults = await runDueSchedules({
          workspace: options.workspace, parent: rootIdentity(options.agentId), session,
          runner: Object.assign(async (child: SubagentRunContext) => {
            // Recheck each actual dispatch, including later rounds. Timers and
            // signed schedules cannot grandfather a replaced tools policy.
            assertNativeScheduleAdmission({ workspace: options.workspace, ...pass,
              approvalClass: options.approvalGate!.actionClass });
            return nativeRunner(child);
          }, { hookControl: nativeRunner.hookControl }),
          mintSessionId: randomUUID, now: pass.now, parentSessionId: sessionId,
          expectedSchedulesDigest: pass.expectedSchedulesDigest,
          ...(pass.signal === undefined ? {} : { signal: pass.signal })
        });
        return passOutcome({ scheduleResults });
      }
      if (options.workflowPass !== undefined) {
        composed = true; // as for goal rounds: a non-model pass whose composition succeeded is not composition_failed
        const workflow = await runWorkflowPass({ workspace: options.workspace, parent: rootIdentity(options.agentId), session, runner,
          delegation: options.delegation!, pass: options.workflowPass });
        untouchedResume = leavesResumeAsFound(options.resume !== undefined, workflow); // refused before dispatch: unsealed
        return passOutcome({ workflow });
      }
      if (options.goalRounds !== undefined) {
        composed = true; // composition succeeded: a goal-rounds parent is not sealed composition_failed
        const goalRounds = limitNamed(family, await runGoalRounds({
          workspace: options.workspace, parent: rootIdentity(options.agentId), session, runner,
          mintSessionId: randomUUID, runAs: "goal-round", goal: options.prompt, maxRounds: options.goalRounds.maxRounds, beforeRound: ({ round }) => { options.goalRounds?.onRound?.(round); },
          ...(options.delegation!.scope === undefined ? {} : { scope: options.delegation!.scope }),
          ...(options.delegation!.stopConditions === undefined ? {} : { stopConditions: options.delegation!.stopConditions }),
          ...(options.delegation!.maxDepth === undefined ? {} : { maxDepth: options.delegation!.maxDepth }),
          ...(options.goalRounds.signal === undefined ? {} : { signal: options.goalRounds.signal }),
          ...goalRoundChecks({ workspace: options.workspace, session, tools: tools ?? EMPTY_TOOL_SEAM, ...(options.validation === undefined ? {} : { validation: options.validation }), ...(options.verifyOnStop === false ? { verifyOnStop: false as const } : {}), ...(options.goalRounds.handsOff === undefined ? {} : { handsOff: options.goalRounds.handsOff }), ...(options.goalRounds.handsOffTaken === undefined ? {} : { handsOffTaken: options.goalRounds.handsOffTaken }), ...(options.goalRounds.signal === undefined ? {} : { signal: options.goalRounds.signal }), ...(options.config?.toolAbandonGraceMs === undefined ? {} : { abandonGraceMs: options.config.toolAbandonGraceMs }) })
        }));
        return passOutcome({ goalRounds });
      }
      options.delegation!.grant({
        ...(options.delegation!.maxActiveChildren === undefined ? {} : { maxActiveChildren: options.delegation!.maxActiveChildren }),
        identity: rootIdentity(options.agentId),
        session,
        runner,
        ...(options.delegation!.maxDepth === undefined
          ? {}
          : { maxDepth: options.delegation!.maxDepth }),
        ...(options.delegation!.scope === undefined
          ? {}
          : { delegationScope: options.delegation!.scope }),
        ...(options.delegation!.stopConditions === undefined ? {} : { stopConditions: options.delegation!.stopConditions })
      });
    }

    const loopFiber = ctx.plugin(agentLoopServices, {
      session,
      llm: serviceOn<LlmSeamService>(ctx, LLM_SEAM.name),
      route: failover === undefined ? options.route : { ...options.route, failover },
      systemPromptEventId: systemPromptRef.eventId,
      ...(tools !== undefined ? { tools } : {}),
      ...(options.validation !== undefined ? { validation: options.validation } : {}),
      ...(options.verifyOnStop === false ? { verifyOnStop: false } : {}),
      ...(options.config !== undefined ? { config: options.config } : {}),
      // A resumed session's earlier steps count toward the token bound; unmeasured ones fail it closed. A fork is a new
      // session: it records its parent's counts as FORK_TOKEN_COUNTS and starts its own budget at zero.
      ...(options.runLimits === undefined ? {} : { runLimits: { limits: options.runLimits, family,
        ...(resumed === null ? {} : priorUse(options.workspace, options.runLimits, session.readEvents())) } }),
      hooks
    });
    await loopFiber.await();
    fibers.push(loopFiber);
    composed = true;

    const loop = loopOwner = serviceOn<AgentLoopSeamService>(ctx, AGENT_LOOP_SEAM.name), owner = options.steeringOwner;
    if (owner) loop.agent.bindSteeringOwner(owner);
    let abandon!: (error: Error) => void;
    const shutdownFailure = new Promise<never>((_resolve, reject) => { abandon = reject; });
    void shutdownFailure.catch(() => undefined);
    options.onReady?.({
      sessionId,
      resourceStatus: prompt.resourceStatus,
      cancel: (cause: TurnCancelCause, options = {}) => {
        loop.cancel(cause, options);
      },
      shutdown: async () => {
        hostShutdown = true;
        const confirmed = await loop.agent.dispose();
        if (!confirmed) abandon(new Error("TOOL_OUTCOME_UNKNOWN: native driver did not drain within its shutdown grace."));
        return confirmed;
      },
      ...(owner === undefined ? {} : { steerChat: (text: string) => loop.agent.steerOwned(text, owner) }),
      steer: (text, clientRequestId) => loop.agent.send(text, "next-step", true, undefined, clientRequestId),
      queue: (text, clientRequestId) => loop.followup(text, undefined, clientRequestId),
      withdraw: (messageId) => loop.agent.withdraw(messageId),
      readEvents: () => session.readStoredEvents()
    });
    if (audioParts !== undefined) loop.agent.followupAudioParts(audioParts);
    else loop.followup(userPrompt, images);
    if (options.onSteer !== undefined) {
      const steer = options.onSteer;
      steerTimer = setTimeout(() => {
        // A driver that already reached a terminal `failed` state refuses input,
        // and a steer that threw here would replace the real failure with this
        // one. The inbox row is worth attempting; the throw is not worth raising.
        try {
          loop.steer(steer.text);
        } catch {
          // Reported by the summary the caller reads from the log.
        }
      }, steer.afterMs);
    }
    await Promise.race([loop.whenIdle(), shutdownFailure]);
    return answered = {
      sessionId,
      status: loop.status,
      validation: projectNativeValidation(options.workspace, session.readStoredEvents()),
      systemPromptEventId: systemPromptRef.eventId,
      // From the ASSEMBLY, not from `sectionNames()`: a `complete` section
      // replaces the section list, and reporting the registered names there
      // would name sections the prompt does not contain.
      promptSections: prompt.assemble().sections.map((section) => section.name),
      ...orphanNotice, ...(resumed === null ? {} : { resumed }),
      ...(loop.agent.runLimitEnding === null ? {} : { runLimit: loop.agent.runLimitEnding }),
      ...(loop.agent.turnGuardEnding === null ? {} : { guardStop: loop.agent.turnGuardEnding })
    };
  } finally {
    if (steerTimer !== null) clearTimeout(steerTimer);
    // Reverse order: the loop lets go of the model seam before the model seam
    // lets go of the credentials it resolves per request.
    let disposalError: unknown;
    await options.mcpSampling?.controller.close();
    for (const fiber of [...fibers].reverse()) {
      try { await fiber.dispose(); }
      catch (error) {
        disposalError ??= error; // Try every owner, including the session writer, before reporting failure.
      }
    }
    const driverConfirmed = await (loopOwner?.agent.dispose() ?? Promise.resolve(true));
    let resourcesConfirmed = false;
    try { resourcesConfirmed = await (options.tools?.shutdown?.() ?? Promise.resolve(true)); }
    catch (error) { disposalError ??= error; }
    sealComposedSession(session, { stopped: driverConfirmed && loopOwner?.status !== "failed", resourcesConfirmed,
      keepOpen: options.keepOpen === true || untouchedResume, composed, hostShutdown, schedulePass: options.schedulePass !== undefined });
    // oxlint-disable-next-line no-unsafe-finally -- Report failed disposal after attempting every schedule owner.
    if (disposalError !== undefined) throw new CleanupUnconfirmed("native service cleanup failed.", answered, { cause: disposalError });
    // oxlint-disable-next-line no-unsafe-finally -- A cleanup timeout cannot be reported as successful shutdown.
    if (!driverConfirmed || !resourcesConfirmed) throw new CleanupUnconfirmed("native resources did not confirm cleanup.", answered);
  }
}
