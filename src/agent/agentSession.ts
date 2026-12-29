import type { SteeringOwner, SteeringResult } from "./steering.js";
import { randomUUID } from "node:crypto";
import type { FileBoundary } from "../tools/toolTypes.js";
import { copyContext } from "../tools/chatCopy.js";
import { placeInCopy } from "../session/chatCopyRow.js";
import type { UntrustedSourceFindings } from "../shield/injection/untrustedTextScan.js";
import { resolve } from "node:path";
import { applyToolRouting, switchCompositionProblem, type HarnessSwitchName } from "./harnessSwitches.js";
import type { CompactionRule } from "./compaction/promptPressure.js";
import { withWorkspaceScope } from "../enforce/evidenceEmitter.js";
import { describeRunLimit, wayOnFrom } from "./runLimits.js";
import type { AgentDriver, AgentShutdownResult } from "./agentDriver.js";
import { shutdownTimeoutMs } from "./agentShutdown.js";
import { composeNativeAgent, settleFailedComposition, type NativeAgent } from "./nativeAgentComposition.js";
import { agentPromptProfile } from "../prompt/agentPromptProfile.js";
import type { NativeImageInput } from "../attachments/nativeImageInput.js";
import { materializeNativeInputParts, snapshotNativeInputParts, type NativeInputPart } from "../attachments/nativeOrderedInput.js";
import { materializeNativeAudioParts, snapshotNativeAudioParts, type NativeAudioPart } from "../attachments/nativeAudioInput.js";
import { agentToolset, type AgentToolset, type AgentToolsetOptions } from "./agentToolset.js";
import type { NativeToolCapability } from "./nativeToolCapabilities.js";
import type { CommandLimits } from "./commandLimits.js";
import type { ExplicitShellOptIn } from "../sandbox/nativeShellGate.js";
import type { NativeValidationPlan, NativeValidationResult } from "./nativeValidation.js";
import { RECORDS_BUSY, recordsBusy } from "../ledger/recordsBusy.js";
import { nativeFailureGuidance, type NativeRunDiagnostic } from "./nativeFailureGuidance.js";
import { EMPTY_TOOL_SEAM, keepToolsClosed, type AgentToolSeam } from "./toolSeam.js";
import type { AgentStatus, CompactionConfig, InboxReceipt, LoopHookControl } from "./loopTypes.js";
import { resolveCompactionConfig } from "./compaction/promptPressure.js";
import { readAgentRunSummary } from "./runReport.js";
import type { LoopLlm, LoopRoute } from "./stepRunner.js";
import { sessionRowStamp } from "../session/sessionOpenMeta.js";
import type { SessionOpenParams } from "../session/sessionApiTypes.js";
import type { TurnCancelCause, TurnEndReason } from "../session/sessionTypes.js";
import type { EvidenceEvent } from "../types.js";
import type { SessionService } from "../session/sessionService.js";
import { createNativeSessionService, nativeStartNotice } from "../session/nativeSessionService.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import { resumeSession } from "../session/sessionResume.js";
import { reconcileInterruptedCalls } from "../session/resumeRules.js";
import { defaultResumeAdapters } from "../lighthouse/finance/financeResumeAdapter.js";
import type { SessionResumeNotice } from "../session/sessionOrphanDisposition.js";
import { runLease } from "../leases/runLease.js";
import { nativeLeaseFields } from "../leases/nativeRunIdentity.js";
import { refuseRetired } from "../lifecycle/reassessment.js";
import { nativeSessionManifest } from "../lifecycle/versionManifest.js";
import type { RecoveryClaimant } from "../session/sessionRecovery.js";
import { admitNativeSessionAtOpen } from "../lifecycle/admitNativeUpdate.js";
import { projectNativeResourceStatus, type NativeResourceStatus } from "../prompt/context/nativeResourceStatus.js";
import type { CompositionSource } from "../prompt/context/compositionProvenance.js";
import { recordSkillStart } from "../skills/skillEvidence.js";
import { withItsChange } from "../skills/ready/change.js";
import { applySkillToolRestriction, prepareSkillTurn, workspaceSkillRoots } from "../skills/skillTurn.js";
import { activeSkillGuard } from "../skills/skillSessionGuard.js";
import type { GovernedSkill } from "../skills/skillTiers.js";
import type { ContextPlugin } from "../prompt/context/contextTypes.js";
import { organisationContext } from "../prompt/context/organisationContext.js";
import { handOver } from "./handOver.js";
import { needsHere } from "../rules/commandsWanted.js";
import { planModePreStep } from "./planMode.js";
import { SKILL_CONTEXT_ORDER } from "../skills/skillPrompt.js";
import { promptHookRefusal } from "../extensions/nativeCommandHooks.js";
import { consentedToolsDigest, requireWorkspaceTrust, suppliedTrustConsent, type TrustConsentSource } from "../security/workspaceTrust.js";

/**
 * One AMC session, many prompts (plan P7.1a).
 *
 * WHY THIS EXISTS. `runComposedTurn` (../kernel/agentLoopRunner.ts) constructs a
 * `SessionService`, opens it, and closes it in its own `finally`. It takes no
 * session parameter, so a protocol server calling it once per incoming prompt
 * would mint a fresh session and a fresh hash chain every time: turn two would
 * not see turn one. Any surface that tells a client it holds a CONVERSATION --
 * ACP among them -- needs a session that outlives a single prompt, and there was
 * no composed entry point that offered one.
 *
 * IT IS DELIBERATELY KERNEL-FREE. `src/agent/` imports no `@amc/*` package, and
 * the architecture boundary permits Cordis only under `src/kernel/**`. That is
 * not a formality: `@amc/cordis` is a workspace package absent from the
 * published npm tarball, so anything routed through the kernel works only from a
 * repository checkout. A server an editor spawns from an installed `amc` cannot
 * live there. Every seam composed below -- toolset, driver, session, llm -- is
 * already outside the kernel, which is what makes this shippable.
 *
 * ONE PROMPT AT A TIME. `AgentDriver` is serial, and `whenIdle()` resolves when
 * the driver is idle rather than when a particular prompt finished. Two
 * overlapping prompts would therefore both observe the same idle edge and each
 * be handed the other's work. The slot is claimed synchronously, before the
 * first await, so two callers racing cannot both find it free.
 *
 * COMPOSED THROUGH `composeNativeAgent` (./nativeAgentComposition.ts), like
 * `createDriverRunner`'s delegated children, with the same prompt profile and
 * context pre-step as `amc agent-loop` (GAP-WP39). The shape here is the runner's
 * minus the delegation accounting: same fresh-text cursor, same refusal to hand
 * back unsigned output.
 */

export interface AgentSessionInit {
  /** Bound by the transport that owns this writer. */
  readonly steeringOwner?: SteeringOwner;
  readonly workspace: string;
  /** HP-36 third review: the file tools confine every path to this folder when they resolve it to open (an eval attempt). */
  readonly fileBoundary?: FileBoundary;
  /** The copy of the folder that the chat works in (src/toolhub/folderCopy.ts). A chat keeps it for good, because its signed record names it. */
  readonly folderCopy?: string | undefined;
  /** HP-36 third/fourth review: the system prompt is the whole context, sent literally: no identity, no runtime context, no variables (the eval judge). */
  readonly fixedContext?: boolean;
  /** With `fixedContext`: the text of the organisation goes along all the same, because a person gave this work, and no test. */
  readonly organisationText?: true;
  /** Minted when absent, so a caller that has no id of its own need not invent one. */
  readonly sessionId?: string;
  readonly acceptedWork?: SessionOpenParams["acceptedWork"];
  readonly agentId: string;
  readonly makeLlm: (session: SessionService) => LoopLlm;
  readonly route: LoopRoute;
  /** The deployment's persona; assembled with the harness identity, governance section and runtime context (GAP-WP39). */
  readonly systemPrompt: string;
  /**
   * True ONLY when `bindTools` gates every tool call on a signed approval: it decides whether the model is told a
   * guardrail exists (see agentPromptProfile).
   */
  readonly approvalGated?: boolean;
  /** The mode selected by the launcher, whose gate bindTools installs on this session. */
  readonly composedApproval?: ReturnType<typeof import("../approvals/approvalModes.js").composeApprovalMode>;
  /** Include the agent's validated mission and constraints as attributed runtime context. */
  readonly missionContext?: boolean;
  /** What the person of an ordinary chat told AMC about themselves (src/you/aboutYouChat.ts). Never with `fixedContext`. */
  readonly aboutYou?: { readonly part?: ContextPlugin; readonly stops: (rows: readonly EvidenceEvent[]) => boolean };
  readonly harnessVersion: string;
  readonly compositionDigest: string;
  readonly policyDigest: string;
  /** ACP explicitly defaults to none; existing direct callers retain workspace tools. */
  readonly tools?: "none" | "workspace";
  readonly expectedToolsDigest?: string;
  readonly toolNames?: readonly string[];
  /** A detached writer must journal even low impact writes and reads. */
  readonly journalAllCalls?: true;
  /** Every answer of this session object only reads (./planMode.ts). "read": without a plan at the end. */
  readonly planMode?: true | "read";
  /** A question of the AI ends its answer, and the reply is the next message (./handOver.ts). */
  readonly questionsEndAnswer?: true;
  /** Explicit acceptance of an unconfined macOS shell; see `AgentToolsetOptions.unconfinedShell`. */
  readonly unconfinedShell?: ExplicitShellOptIn;
  readonly commandLimits?: CommandLimits | undefined;
  /**
   * SH-SANDBOX-07: the host's consent for this workspace's signed configuration, recorded under its source (`true` is
   * the SDK option; `amc acp --trust-workspace` passes "acp-flag"); a headless host may set AMC_TRUST_WORKSPACE=1 instead.
   */
  readonly trustWorkspace?: boolean | TrustConsentSource;
  /**
   * The composer's lease for this runtime; see `AgentToolsetOptions.leaseToken` (P1-67). Absent, a workspace-tools session
   * under a plan that requires a principal mints the run's lease for the OS account's active users.yaml user, or is
   * refused PRINCIPAL_UNRESOLVED before any session row (P1-79, runLease). Never in a digest.
   */
  readonly leaseToken?: string;
  /** Server-composed, reviewed mounts; not a browser or wire-provided capability grant. */
  readonly additionalCapabilities?: readonly NativeToolCapability[];
  /** See `AgentToolsetOptions.chosenBesideList`. */
  readonly chosenBesideList?: readonly string[];
  /** Told once, before the first turn: the prompt and the control of this session, for helpers that work under both. */
  readonly onComposed?: (composed: { readonly systemPrompt: string; readonly hooks: LoopHookControl }) => void;
  /** WP40 seam: a surface's signed ask_user answerer and operator-configured web_search provider, passed to the toolset. */
  readonly askUser?: AgentToolsetOptions["askUser"];
  readonly webSearchProvider?: AgentToolsetOptions["webSearchProvider"];
  readonly nativeTerminal?: AgentToolsetOptions["nativeTerminal"];
  readonly maxSteps?: number;
  /** Limits of this run, and what the session used before it. In no digest. */
  readonly runLimits?: import("./agentDriver.js").AgentDriverInit["runLimits"];
  /** Automatic compaction defaults to reviewed route metadata; an explicit null window disables it. */
  readonly compaction?: Partial<CompactionConfig>;
  readonly validation?: NativeValidationPlan;
  /** HP-04: false turns the workspace's checks after edits off for this session (recorded on each turn). */
  readonly verifyOnStop?: false;
  readonly resourceStatus?: () => NativeResourceStatus;
  readonly compositionSources?: readonly CompositionSource[];
  /** HP-20: scan findings of outside text the caller mounted after open (MCP descriptions), recorded once in this session. */
  readonly untrustedFindings?: () => readonly UntrustedSourceFindings[];
  /** Bind approvals/extensions to the real owning session and its existing pipeline. */
  readonly bindTools?: (context: { readonly session: SessionService; readonly toolset: AgentToolset | null }) => AgentToolSeam;
  /** A new experiment session can stamp its matching agentId and caseExecution on every row. Refused on resume. */
  readonly rowStamp?: Readonly<Record<string, unknown>>;
}

/**
 * HL-14a: harness switches for measurement (src/agent/harnessSwitches.ts), outside AgentSessionInit so no public entry
 * can pass them. Only {@link openTrialAgentSession} takes them; not a run setting, not a preset field.
 */
export interface TrialSwitches {
  readonly switches?: readonly HarnessSwitchName[];
  /** HL-18: from the `compaction-smaller-of` switch. */
  readonly compactionRule?: CompactionRule;
  /** HL-14: false leaves the workspace instruction files out of the prompt (an eval suite's `context: none`). */
  readonly instructionFiles?: false;
}

/** The public openers refuse the keys: a caller that passes them is told so, never silently ignored. */
function refuseTrialKeys(init: object): void {
  if ("switches" in init || "compactionRule" in init) throw new Error("switches and compactionRule are not session options; they are set only by `amc eval suite run --variant`");
  if ("instructionFiles" in init) throw new Error("instructionFiles is not a session option; it is set only by an eval suite's `context: none`");
}

export interface AgentPromptOptions {
  readonly clientRequestId?: string;
}

export type AgentPromptResult =
  | {
      readonly ok: true;
      /** Only what this prompt produced, never the whole conversation. */
      readonly text: string;
      readonly status: AgentStatus;
      /** Native signed ending, independent of the driver's ability to accept more work. */
      readonly turnEndReason?: TurnEndReason;
      readonly validation: NativeValidationResult;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /** Recorded failure codes of the failed turn (e.g. AMC_NATIVE_BUDGET_REFUSED), so a client can tell AMC's refusal from a provider's. */
      readonly failureCodes?: readonly string[];
      /** With DATA_FLOW_REFUSED (P2-02): the recorded refusal's reason, processor and purpose, never the refused content. */
      readonly dataFlow?: NativeRunDiagnostic["dataFlow"];
      /** With AMC_RESIDENCY_EGRESS_BLOCKED: the refusal's fixed codes and channel, never its message. */
      readonly residency?: NativeRunDiagnostic["residency"];
      /** Original durable admission when a caller retries an already admitted request id. */
      readonly submission?: InboxReceipt;
    };

/** Shutdown reports sealing separately from local driver settlement and tool effects. */
export interface AgentSessionShutdownResult extends AgentShutdownResult {
  /** True only after session.close returned successfully; false does not rule out a partial close. */
  readonly sessionClosed: boolean;
}

export interface AgentSession {
  readonly sessionId: string;
  /** Unrelated sessions isolated when this handle's writer was opened or resumed. */
  readonly orphanSessions?: SessionResumeNotice;
  /** Process-local observations; unbound hosts and unmeasured execution remain explicitly unknown. */
  resourceStatus?(): NativeResourceStatus;
  /** Run one prompt to completion. Rejects a second while one is in flight. */
  prompt(text: string, images?: readonly NativeImageInput[], options?: AgentPromptOptions): Promise<AgentPromptResult>;
  /** Optional on externally supplied legacy factories; native composition implements it. */
  promptParts?(parts: readonly NativeInputPart[], options?: AgentPromptOptions): Promise<AgentPromptResult>;
  promptAudioParts?(parts: readonly NativeAudioPart[], options?: AgentPromptOptions): Promise<AgentPromptResult>;
  /** Presence attests that prompt options are admitted through the durable inbox identity fold. */
  submissionReceipt?(clientRequestId: string): InboxReceipt | undefined;
  withdraw?(messageId: string): boolean;
  steer?(text: string, owner: SteeringOwner, revalidate?: () => boolean): Promise<SteeringResult>;
  cancel(cause: TurnCancelCause, by: string): void;
  /**
   * This session's committed rows.
   *
   * Exposed because the log is the only signed record of what a prompt did, so
   * a caller that must report progress reads rows rather than being handed a
   * second, unsigned narration of the same events.
   */
  readEvents(): readonly EvidenceEvent[];
  readStoredEvents?(): readonly EvidenceEvent[];
  /** Seals the session. Safe to call more than once. */
  close(): void | Promise<void>;
  /** Native composition implements bounded, typed shutdown; optional for legacy factories. */
  shutdown?(options?: { readonly timeoutMs?: number }): Promise<AgentSessionShutdownResult>;
  /** Explicit signed handoff at an idle boundary; ordinary close still seals. */
  release?(): void | Promise<void>;
}

export interface OrderedAgentSession extends AgentSession {
  reconcileOnResume(signal?: AbortSignal): Promise<void>;
  shutdown(options?: { readonly timeoutMs?: number }): Promise<AgentSessionShutdownResult>;
  promptParts(parts: readonly NativeInputPart[], options?: AgentPromptOptions): Promise<AgentPromptResult>;
  promptAudioParts(parts: readonly NativeAudioPart[], options?: AgentPromptOptions): Promise<AgentPromptResult>;
}

/** A prompt a UserPromptSubmit hook or a missing change refused, by its fixed code (src/agent/nativeFailureGuidance.ts). */
class PromptHookRefused { constructor(readonly code: "AMC_PROMPT_HOOK_UNTRUSTED" | "AMC_PROMPT_HOOK_REFUSED" | "AMC_ABOUT_YOU_REFUSED" | "AMC_NO_CHANGE_TO_SHOW" | "AMC_CHANGE_NOT_READ") {} }

export function openAgentSession(init: AgentSessionInit): OrderedAgentSession {
  refuseTrialKeys(init);
  return composeAgentSession(init);
}

/** HL-14a: the eval trial runner's opener (not exported by any package entry): a new session with harness switches. */
export function openTrialAgentSession(init: AgentSessionInit, trial: TrialSwitches): OrderedAgentSession {
  refuseTrialKeys(init);
  return composeAgentSession(init, undefined, trial);
}

/** Reattach only through the native signature, ownership and crash-recovery gates. */
export function resumeAgentSession(init: AgentSessionInit & { readonly sessionId: string; readonly claimant: RecoveryClaimant }): OrderedAgentSession {
  refuseTrialKeys(init);
  return composeAgentSession(init, init.claimant);
}

function composeAgentSession(init: AgentSessionInit, claimant?: RecoveryClaimant, trial: TrialSwitches = {}): OrderedAgentSession {
  const workspace = resolve(init.workspace);
  return withWorkspaceScope(workspace, (): OrderedAgentSession => {
    // SH-SANDBOX-07: before the toolset, the prompt pack or any signed preset of this workspace is read.
    const trust = requireWorkspaceTrust(workspace, suppliedTrustConsent(init.trustWorkspace === true ? "sdk-option" : init.trustWorkspace || undefined));
    if (!trust.ok) throw new Error(trust.reason);
    if (init.tools !== undefined && init.tools !== "none" && init.tools !== "workspace") throw new Error("Unknown native tool mode.");
    if (init.expectedToolsDigest !== undefined && (init.tools !== "workspace" || !/^[a-f0-9]{64}$/.test(init.expectedToolsDigest))) throw new Error("A native tool policy pin requires explicit workspace tools and a SHA-256 digest.");
    // A consented tools policy is pinned for the session's life: re-signed mid-session, it is refused, not applied.
    const consentedDigest = init.tools === "none" ? null : consentedToolsDigest(trust);
    if (consentedDigest !== null && init.expectedToolsDigest !== undefined && init.expectedToolsDigest !== consentedDigest) {
      throw new Error("The native tool policy pin does not match the consented workspace policy.");
    }
    const expectedToolsDigest = init.expectedToolsDigest ?? consentedDigest ?? undefined;
    if (init.toolNames !== undefined && (init.tools !== "workspace" || !expectedToolsDigest))
      throw new Error("Named tools require the signed workspace tools policy.");
    const toolNames = init.toolNames === undefined ? undefined : [...init.toolNames];
    if (init.maxSteps !== undefined && (!Number.isSafeInteger(init.maxSteps) || init.maxSteps < 1 || init.maxSteps > 1024)) throw new Error("Native maxSteps must be an integer from 1 through 1024.");
    if (init.compaction !== undefined) resolveCompactionConfig(init.compaction);
    const compaction = init.compaction;
    refuseRetired(workspace, init.agentId); // P2-23: a retired agent opens no session
    const stamp = init.rowStamp === undefined ? undefined : sessionRowStamp(init.rowStamp, init.agentId);
    if (stamp && claimant !== undefined) throw new Error("A row stamp covers a whole new session; a resumed session cannot take one.");
    // P1-79: the caller's lease, or the run's (LeasePrincipalRefused before any session row or recovery).
    const lease = runLease({ workspace, agentId: init.agentId, model: init.route.model || init.route.providerId, tools: init.tools ?? "workspace",
      ...(init.leaseToken === undefined ? {} : { leaseToken: init.leaseToken }) });
    const sessionId = init.sessionId ?? randomUUID();
    // P2-02: in an opted-in workspace, messages and tool results are tokenized before any row is committed.
    const resumed = claimant === undefined ? null : resumeSession({
      workspace, sessionId, agentId: init.agentId,
      harnessVersion: init.harnessVersion, compositionDigest: init.compositionDigest,
      policyDigest: init.policyDigest, claimant
    });
    let busy = false;
    const raw = resumed?.service ?? createNativeSessionService(workspace, sessionId);
    if (stamp) raw.stampEveryRow(stamp);
    const session = redactingSessionFor(raw);
    // The toolset writes its tool evidence into THIS session rather than into
    // `agentToolset`'s default `toolset-<agentId>`, which nothing ever starts --
    // so a run that actually called a tool left rows referencing a session with no
    // row of its own, and `amc verify` reported "references missing session". Tool
    // evidence also simply belongs to the session whose turn caused it.
    const questions = init.questionsEndAnswer ? handOver(needsHere(workspace, init.folderCopy), init.toolNames?.includes("web_fetch") !== false, init.toolNames?.includes("folder_read") !== false) : undefined;
    const makeToolset = () => agentToolset({
      workspace,
      agentId: init.agentId,
      sessionId,
      ...(init.composedApproval ? { approvalMode: init.composedApproval.mode } : {}),
      ...(init.journalAllCalls ? { journalAllCalls: true } : {}), ...(init.planMode ? { planMode: init.planMode } : {}),
      ...(init.fileBoundary === undefined ? {} : { fileBoundary: init.fileBoundary }), folderCopy: init.folderCopy,
      ...(init.additionalCapabilities === undefined ? {} : { additionalCapabilities: init.additionalCapabilities }),
      ...(init.chosenBesideList === undefined ? {} : { chosenBesideList: init.chosenBesideList }),
      ...(expectedToolsDigest === undefined ? {} : { expectedToolsDigest }),
      ...(toolNames === undefined ? {} : { toolNames }),
      ...(init.unconfinedShell === undefined ? {} : { unconfinedShell: init.unconfinedShell }), commandLimits: init.commandLimits,
      ...(init.askUser === undefined ? {} : { askUser: init.askUser }), ...(questions ? { questions: questions.tool } : {}),
      ...(init.webSearchProvider === undefined ? {} : { webSearchProvider: init.webSearchProvider }),
      ...(init.nativeTerminal === undefined ? {} : { nativeTerminal: init.nativeTerminal }),
      ...lease,
      // Handing over the writer is what keeps the session ANCHORABLE. Pointing the
      // rows at the right session id was only half of it: written through the raw
      // ledger they carry no envelope, and `sessionRootDescriptor` then refuses to
      // anchor the session because its root would cover less than the session does.
      recorder: session
    });

    let closed = false;
    let running = false;
    let reconciliationActive = false;
    let sessionClosed = false;
    let shutdownPromise: Promise<AgentSessionShutdownResult> | undefined;
    let shutdownPending = false;
    /** The loaded skill as the plugin `prepareSkillTurn` composed, so `$ARGUMENTS` substitution and its digests reach shared sessions too. */
    let activeSkill: ContextPlugin | undefined;
    let toolset: ReturnType<typeof agentToolset> | undefined;
    /**
     * How much assistant text the caller has already been told.
     *
     * `readAgentRunSummary` folds the WHOLE session, so without this cursor the
     * second prompt would return everything said so far -- the first answer quoted
     * back as though it were the new one.
     */
    let reported = 0;
    let reportedEndings = 0;

    let driver!: AgentDriver;
    let composed: NativeAgent | undefined;
    let composing = false;
    let closing: Promise<void> | undefined;
    const finish = (release: boolean): void | Promise<void> => withWorkspaceScope(workspace, () => {
      if (closed) return closing;
      if (running || reconciliationActive) throw new Error("Settle the active prompt or reconciliation before closing or releasing its session.");
      const pending = toolset?.hasOwnedWork() ?? false;
      closed = true; // Close admission before the first await, including duplicate close/release calls.
      const seal = (confirmed: boolean): void => {
        const errors: unknown[] = [];
        try {
          if (release) {
            if (!confirmed) throw new Error("Cannot release a session whose owned resource cleanup is unknown.");
            session.releaseWithoutClosing();
          } else {
            if (driver?.status === "failed") throw new Error("Cannot seal a failed driver with incomplete evidence.");
            session.close({ reason: confirmed ? "completed" : "resource_outcome_unknown" });
            sessionClosed = true;
          }
        } catch (error) {
          errors.push(error);
          try { session.disposeWithoutClosing(); } catch (error) { errors.push(error); }
        } finally {
          for (const cleanup of [() => composed?.dispose(), () => { void toolset?.close(); }]) {
            try { cleanup(); } catch (error) { errors.push(error); }
          }
        }
        if (errors.length) throw new AggregateError(errors, errors.map(error => error instanceof Error ? error.message : String(error)).join("; "));
      };
      // HP-28: a SessionEnd hook runs before the seal, so a close with one configured waits for it (as with owned work).
      const ending = !release && driver?.sessionEndPending === true ? driver.endSession("close") : null;
      const shutdown = composed?.shutdown() ?? Promise.resolve(true);
      if (pending || ending !== null) { closing = Promise.all([shutdown, ending]).then(([confirmed]) => seal(confirmed)); return closing; }
      // Preserve the synchronous no-resource close contract. shutdown already closed idle driver admission.
      void shutdown.catch(() => undefined);
      seal(true);
    });

    try {
      if (claimant !== undefined) {
        const history = readAgentRunSummary(workspace, sessionId, "idle");
        reported = history.assistantText.length;
        reportedEndings = history.endings.length;
      }
      // GAP-WP39: the same prompt profile and context pre-step as `amc agent-loop` -- workspace instruction files, time
      // and governance reach this session too. The caller's system prompt is the deployment's persona.
      const profile = agentPromptProfile({ workspace, agentId: init.agentId, persona: init.systemPrompt,
        chatWithoutTools: init.aboutYou !== undefined && init.tools === "none", approvalGated: init.approvalGated === true, planMode: init.planMode ?? false,
        ...(trial.switches === undefined || trial.switches.length === 0 ? {} : { switches: trial.switches }),
        ...(init.missionContext === true ? { missionContext: true } : {}), ...(trial.instructionFiles === false ? { instructionFiles: false as const } : {}),
        ...(init.fixedContext === true ? { contextPlugins: [], literalSystemText: true } : {}),
        extraContextPlugins: init.fixedContext === true ? init.organisationText === true ? organisationContext() : [] : [{ name: "context:operator-skill", order: SKILL_CONTEXT_ORDER,
          collect: async (context) => activeSkill === undefined ? "" : activeSkill.collect(context),
          findings: () => [...(activeSkill?.findings?.() ?? []), ...(init.untrustedFindings?.() ?? [])] },
        ...copyContext(init.folderCopy), ...(init.aboutYou?.part === undefined ? [] : [init.aboutYou.part])] });
      composing = true;
      composed = composeNativeAgent({
        session,
        ...(claimant === undefined ? { open: { sessionId, agentId: init.agentId, harnessVersion: init.harnessVersion,
          compositionDigest: init.compositionDigest, policyDigest: init.policyDigest,
          ...nativeLeaseFields(workspace, init.agentId, lease.leaseToken),
          ...(init.acceptedWork === undefined ? {} : { acceptedWork: init.acceptedWork }) } } : {}),
        // A busy writer may be unable to record even the failure. Keep its live classification for this prompt.
        prompt: { profile, notify: event => { if (event.kind === "error") busy = recordsBusy(event.error); } },
        approvalSettings: { ...(init.composedApproval ? { approvalMode: init.composedApproval.mode, approvalGate: init.composedApproval.gate } : {}), ...(init.planMode ? { planMode: { withheldTools: [] } } : {}) },
        aroundPreStep: (inner) => {
          const planned = init.planMode ? planModePreStep(session, { withheldTools: toolset?.planModeWithheld ?? [], ...(init.planMode === "read" ? { way: "read" as const } : {}) }, inner) : inner;
          return questions?.preStep(planned) ?? planned;
        },
        makeLlm: init.makeLlm,
        route: init.route,
        resourceStatus: init.resourceStatus ?? (() => projectNativeResourceStatus({ skillRoots: workspaceSkillRoots(workspace) })),
        ...(init.compositionSources === undefined ? {} : { compositionSources: init.compositionSources }),
        tools: () => {
          toolset = init.tools === "none" ? undefined : makeToolset();
          const seam = init.bindTools?.({ session, toolset: toolset ?? null }) ?? toolset?.seam ?? EMPTY_TOOL_SEAM;
          // HL-31: a prompt switch's section names tools; a session that does not offer them is refused here, at open.
          // ponytail: checks the registry's offered set after bindTools; a signed tools policy that hides one of them at step time is not seen here.
          const offered = new Set(toolset?.registry.offered(init.agentId).keys() ?? []);
          const problem = trial.switches === undefined || trial.switches.length === 0 ? null : switchCompositionProblem(trial.switches, offered);
          if (problem !== null) throw new Error(problem);
          // HL-32: after bindTools, so a sentence naming a sibling tool is added only when that sibling is offered.
          if (toolset !== undefined && trial.switches?.includes("tool-routing-descriptions") === true) applyToolRouting(toolset.registry, offered);
          return seam;
        },
        cleanup: () => toolset?.shutdown() ?? Promise.resolve(true),
        hasOwnedWork: () => toolset?.hasOwnedWork() ?? false,
        // P2-23 reassessment triggers and P2-26 change envelopes run on the composed tool surface, before the first turn;
        // an out-of-envelope change throws here and the session is settled as a failed composition.
        admit: ({ systemPrompt, tools, hooks, harnessDigest }) => { init.onComposed?.({ systemPrompt, hooks }); admitNativeSessionAtOpen({ workspace, agentId: init.agentId, harnessDigest, sessionId: session.sessionId, priorRows: () => session.readEvents(), recordUpdate: row => session.recordProjectedEvidence(row), manifest: () => nativeSessionManifest({ workspace, agentId: init.agentId,
          providerId: init.route.providerId, model: init.route.model, systemPrompt, harnessVersion: init.harnessVersion,
          compositionDigest: init.compositionDigest, tools: init.tools ?? "workspace", surface: tools,
          ...(init.additionalCapabilities === undefined ? {} : { additionalCapabilities: init.additionalCapabilities }) }) }); },
        driver: {
          ...(init.runLimits === undefined ? {} : { runLimits: init.runLimits }),
          ...(init.validation === undefined ? {} : { validation: init.validation }),
          // The checks of the folder run there and not in a copy, so they would check other files than the chat changed.
          ...(init.verifyOnStop === false || init.folderCopy !== undefined ? { verifyOnStop: false as const } : {}),
          ...(trial.compactionRule === undefined ? {} : { compactionRule: trial.compactionRule }),
          config: { ...(init.maxSteps === undefined ? {} : { maxStepsPerTurn: init.maxSteps }), ...(compaction === undefined ? {} : { compaction }) }
        }
      });
      driver = composed.driver;
      if (resumed === null) placeInCopy(session, init.folderCopy);
      // After the admission above, so the record shows the chat's own tools; before any request, as the driver starts none.
      if (resumed !== null) keepToolsClosed(toolset?.seam, resumed.closedTools);
      if (init.steeringOwner) driver.bindSteeringOwner(init.steeringOwner);
    } catch (error) {
      // composeNativeAgent settled the session (never as `completed`); before it ran, nothing was opened here.
      closed = true;
      if (!composing) settleFailedComposition(session, claimant === undefined ? "dispose" : "release");
      try { toolset?.close(); } catch { /* retain the original composition error */ }
      throw error;
    }

    /**
     * SH-EXT-01 UserPromptSubmit on shared sessions (ACP, SDK, Studio), as on `agent-loop run`: the workspace's trusted
     * hooks see the submitted text (every text part, as typed) and the skill it names, and may refuse it before it is queued.
     */
    const promptRefusal = async (submitted: string, skill?: string): Promise<PromptHookRefused | undefined> => {
      if (init.aboutYou?.stops(session.readEvents()) === true) return new PromptHookRefused("AMC_ABOUT_YOU_REFUSED"); // before a hook sees the text
      const refused = await promptHookRefusal({ workspace, prompt: submitted, ...(skill === undefined ? {} : { skill }), sessionId,
        record: row => session.recordProjectedEvidence({ eventType: "audit", payload: JSON.stringify(row), meta: row }) }); // HP-28 row
      return refused === undefined ? undefined : new PromptHookRefused(refused.kind === "untrusted" ? "AMC_PROMPT_HOOK_UNTRUSTED" : "AMC_PROMPT_HOOK_REFUSED");
    };
    const textOf = (parts: readonly { readonly type: string; readonly text?: string }[]): string => parts.flatMap(part => part.type === "text" && part.text !== undefined ? [part.text] : []).join("\n");

    /** A refused skill command is a string; an admitted prompt is the inbox receipt. */
    const queueSkill = async (text: string, enqueue: (prompt: string) => InboxReceipt, submitted = text): Promise<InboxReceipt | string | PromptHookRefused> => {
      if (init.fixedContext) return (await promptRefusal(submitted)) ?? enqueue(text);
      // HP-29 review M1: checked against the session's skill baseline at use; a person's load is recorded with its tier.
      const guard = toolset?.skillGuard ?? activeSkillGuard(workspace);
      const loaded = prepareSkillTurn({ workspace, prompt: text, ...(guard === undefined ? {} : { guard }) });
      const prepared = await withItsChange(loaded, { workspace, chat: sessionId, folder: init.tools !== "none", page: true, folderCopy: init.folderCopy });
      if (!prepared.ok) return loaded.ok ? new PromptHookRefused(prepared.unread ? "AMC_CHANGE_NOT_READ" : "AMC_NO_CHANGE_TO_SHOW") : prepared.reason;
      const refused = await promptRefusal(submitted, prepared.loaded?.name);
      if (refused !== undefined) return refused;
      // SH-EXT-05: the skill's disallowed-tools narrows this session's registry for the rest of the session.
      const restricted = toolset === undefined ? undefined : applySkillToolRestriction(toolset.registry, prepared, init.agentId);
      if (restricted !== undefined) return restricted;
      // Written before the line that carries the skill's text: a chat that stops between the two still knows what is closed.
      if (prepared.loaded !== undefined) {
        const skill = prepared.loaded as GovernedSkill;
        if (toolset?.recordSkillLoad === undefined) recordSkillStart(skill, session, prepared.nameAlone); else toolset.recordSkillLoad(skill, "now", prepared.nameAlone);
      }
      activeSkill = prepared.contextPlugins[0];
      return enqueue(prepared.prompt);
    };

    let reconciliation: Promise<void> | undefined;
    const reconcileOnResume = (signal?: AbortSignal): Promise<void> => {
      if (resumed === null) return Promise.resolve();
      if (closed || shutdownPromise) return Promise.reject(new Error("Session is closed or shutting down."));
      if (reconciliation !== undefined) return reconciliation;
      reconciliationActive = true;
      return reconciliation = withWorkspaceScope(workspace, async () => {
        await reconcileInterruptedCalls({ workspace, session, adapters: defaultResumeAdapters(workspace, init.agentId),
          ...(signal === undefined ? {} : { signal }) });
      }).finally(() => { reconciliationActive = false; });
    };

    const runPrompt = (enqueue: () => Promise<InboxReceipt | string | PromptHookRefused> | InboxReceipt | string, clientRequestId?: string): Promise<AgentPromptResult> =>
      withWorkspaceScope(workspace, async (): Promise<AgentPromptResult> => {
        if (closed || shutdownPromise) return { ok: false, reason: "session is closed or shutting down" };
        // Claimed before any await. Checking after one would let two callers both
        // pass the check and then interleave on a serial driver.
        if (running) return { ok: false, reason: "a prompt is already running on this session" };
        running = true;
        busy = false;
        try {
          if (resumed !== null) await reconcileOnResume();
          const limit = driver.runLimitEnding;
          if (limit !== null) return { ok: false, reason: `the session reached its limit ${describeRunLimit(limit)}. ${wayOnFrom(limit, session.sessionId)}` };
          const previous = clientRequestId === undefined ? undefined : driver.inbox.requestReceipt(clientRequestId);
          const receipt = await enqueue();
          if (typeof receipt === "string") return { ok: false, reason: receipt };
          if (receipt instanceof PromptHookRefused) { // fixed words and a code: the hook's text names local paths
            const guidance = nativeFailureGuidance(receipt.code);
            return { ok: false, reason: `${guidance.summary} ${guidance.nextAction}`, failureCodes: [receipt.code] };
          }
          if (previous) return { ok: false, reason: "duplicate clientRequestId; the original submission is already admitted", submission: receipt };
          await driver.whenIdle();

          const status = driver.status;
          const summary = readAgentRunSummary(workspace, sessionId, status);
          const fresh = summary.assistantText.slice(reported);
          const endings = summary.endings.slice(reportedEndings);
          // Retire this prompt's text even on a failed outcome. A later successful
          // prompt must not receive an earlier failed turn's observations as its own.
          reported = summary.assistantText.length;
          reportedEndings = summary.endings.length;

          // `failed` is terminal: the spine refused a `turn/end` or `turn/seal`, so
          // the log has an open turn nothing may build on. The text may look
          // complete; the run it came from is not.
          if (status === "failed") {
            return { ok: false, reason: "driver failed; the session log has an open turn", ...(busy ? { failureCodes: [RECORDS_BUSY] } : {}) };
          }
          // Output with no provenance is not output this surface will hand on:
          // quoting it to a client would launder it into whatever the client signs.
          if (summary.unsignedRows > 0) {
            return {
              ok: false,
              reason: `session wrote ${summary.unsignedRows} unsigned row(s); its output has no provenance`
            };
          }

          const knownEndings: readonly TurnEndReason[] = ["complete", "cancelled", "max_tokens", "max_steps", "blocked", "error", "interrupted"];
          const failed = endings.find(ending => ending.reason === "error" || ending.reason === "interrupted"
            || !knownEndings.some(reason => reason === ending.reason));
          if (failed) {
            const diagnostics = (summary.diagnostics ?? []).filter(row => row.turn === failed.turn);
            const failureCodes = [...diagnostics.map(row => row.guidance.code), ...(busy ? [RECORDS_BUSY] : [])], dataFlow = diagnostics.filter(row => row.dataFlow).at(-1)?.dataFlow;
            const residency = diagnostics.filter(row => row.residency).at(-1)?.residency;
            return { ok: false, reason: `signed turn ${failed.turn} ended ${failed.reason}; idle is not successful completion`,
              ...(failureCodes.length === 0 ? {} : { failureCodes }), ...(dataFlow === undefined ? {} : { dataFlow }), ...(residency === undefined ? {} : { residency }) };
          }
          const turnEndReason = knownEndings.find(reason => reason === endings.at(-1)?.reason);
          if (turnEndReason === undefined) return { ok: false, reason: "the prompt produced no recorded turn ending" };
          return { ok: true, text: fresh.join("\n"), status, turnEndReason, validation: summary.validation };
        } finally {
          activeSkill = undefined;
          running = false;
        }
      });

    return {
      sessionId,
      reconcileOnResume,
      ...(resumed?.report.orphanSessions === undefined ? nativeStartNotice(raw) : { orphanSessions: resumed.report.orphanSessions }),
      resourceStatus: () => composed!.resourceStatus(),
      prompt: (text, images, options) => runPrompt(() => queueSkill(text, prompt => driver.followup(prompt, images, options?.clientRequestId)), options?.clientRequestId),
      promptParts: (parts, options) => runPrompt(async () => {
        // Validate and snapshot before changing the leading command. Media,
        // suffix text, empty parts and their relative order remain exact.
        const stable = materializeNativeInputParts(snapshotNativeInputParts(parts));
        const first = stable[0];
        if (first?.type !== "text") return (await promptRefusal(textOf(stable))) ?? driver.followupParts(stable, options?.clientRequestId);
        return queueSkill(first.text, text => driver.followupParts([{ type: "text", text }, ...stable.slice(1)], options?.clientRequestId), textOf(stable));
      }, options?.clientRequestId),
      promptAudioParts: (parts, options) => runPrompt(async () => {
        const stable = materializeNativeAudioParts(snapshotNativeAudioParts(parts));
        const first = stable[0];
        if (first?.type !== "text") return (await promptRefusal(textOf(stable))) ?? driver.followupAudioParts(stable, options?.clientRequestId);
        return queueSkill(first.text, text => driver.followupAudioParts([{ type: "text", text }, ...stable.slice(1)], options?.clientRequestId), textOf(stable));
      }, options?.clientRequestId),
      steer: (text, owner, revalidate) => withWorkspaceScope(workspace, () => driver.steerOwned(text, owner, revalidate)),
      submissionReceipt: clientRequestId => withWorkspaceScope(workspace, () => driver.inbox.requestReceipt(clientRequestId)),
      withdraw: messageId => withWorkspaceScope(workspace, () => { if (closed) throw new Error("Session is closed."); return driver.withdraw(messageId); }),
      readEvents: () => withWorkspaceScope(workspace, () => session.readEvents()),
      readStoredEvents: () => withWorkspaceScope(workspace, () => session.readStoredEvents()),

      cancel(cause: TurnCancelCause, by: string): void {
        // `keepInbox` so a cancelled prompt does not discard anything queued
        // behind it -- the caller cancelled one prompt, not the conversation.
        withWorkspaceScope(workspace, () => driver.cancel(cause, { by, keepInbox: true }));
      },

      shutdown(options = {}) {
        if (shutdownPromise) return shutdownPromise;
        const timeoutMs = shutdownTimeoutMs(options.timeoutMs);
        shutdownPending = true;
        // Publish the local admission stop before driver cancellation can notify observers.
        shutdownPromise = Promise.resolve().then(() => withWorkspaceScope(workspace, async () => {
          const result = await driver.shutdown({ timeoutMs });
          if (result.state !== "settled") return Object.freeze({ ...result, sessionClosed });
          try { await finish(false); }
          catch (error) {
            return Object.freeze({ ...result, state: "incomplete" as const, sessionClosed,
              errors: Object.freeze([...result.errors, error instanceof Error ? error.message : String(error)]) });
          }
          return Object.freeze({ ...result, sessionClosed });
        })).finally(() => { shutdownPending = false; });
        return shutdownPromise;
      },
      close: () => { if (shutdownPending && !closed) throw new Error("Wait for native shutdown before closing the session."); return finish(false); },
      release: () => { if (shutdownPending && !closed) throw new Error("Wait for native shutdown before releasing the session."); return finish(true); }
    };
  });
}
