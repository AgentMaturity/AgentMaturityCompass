import { defaultCredentialRefFor } from "../llm/nativeRouteDefaults.js";
import { CHATGPT_ACCESS_REF } from "../llm/providers/chatgptTrialAdapter.js";
import { validateTrial, trialContext, assertContinuable, type TrialLaunch } from "./nativeTrial.js";
import { TRUST_WORKSPACE_ENV } from "../security/workspaceTrust.js";
import { answerSteerWithin, assertFolderTrustedForRuntime, bindTaskWaitCheck, endedTurnState, failedTurnOutcome, keptFailureWords, lifetimeStopWords, restingError,
  stopOutcomeWords, workspaceToolBlockers } from "./nativeTaskGuidance.js";
import { controlCheckpointRoot } from "../lifecycle/controlCheckpointStorage.js";
import { assertNativeTaskValidationPin, inspectNativeTaskValidation, nativeTaskValidationView } from "./nativeTaskValidation.js";
import { assertNativeTaskData, assertNativeTaskInputCapability, assertQueuedInputWithinCap, dispatchNativeTaskInput, nativeTaskInputCapabilities,
  nativeTaskForkSchema, nativeTaskStartSchema, nativeTaskTurnSchema, prepareNativeTaskInput, type PreparedNativeTaskInput, NATIVE_TASK_MAX_PARTS_BYTES } from "./nativeTaskInput.js";
import { sessionSpillCap } from "../session/sessionPayloadCap.js";
import { resolve } from "node:path";
import { runtimeChildEnv } from "../utils/providerKeys.js";
import { fileURLToPath } from "node:url";
import { AMCNativeClient, AMCNativeRefusedError, type AMCNativeSession, type AMCNativeTurn } from "../sdk/nativeAgentClient.js";
import { bindStudioSteeringLaunch } from "../sdk/nativeSdkLaunch.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { resolveCredentialsPaths } from "../credentials/credentialsPaths.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { verifyNativeTaskEvidence } from "./nativeTaskVerdict.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { ControlCheckpointRootInWorkspaceError, loadActiveCompiledPolicy } from "../catalog/compiler/activate.js";
import { planRequiresAgentLease } from "../tools/guards/compiledPolicyGuard.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { issueSessionLease } from "../leases/delegatedLease.js";
import { delegationChainView } from "../agent/delegationChain.js";
import { loadWorkloadTrustConfig } from "../identity/workload/workloadTrust.js";
import { LeasePrincipalRefused } from "../leases/leasePrincipal.js";
import { revokeLease, revokedLeaseIdSet } from "../leases/leaseStore.js";
import { workspaceIdFromDirectory } from "../workspaces/workspaceId.js";
import { NATIVE_TRIAL_REVIEW_ENV, NATIVE_TASK_INITIATOR_ENV, NATIVE_TASK_SYSTEM_PROMPT_ENV } from "../acp/acpRuntimeContracts.js";
import { loadNativeTaskContext } from "./nativeTaskContext.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { NativeTaskDescriptors, nativeTaskId, taskBodyHash, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { readAcpSessionUpdatePage } from "../acp/acpSessionUpdatePage.js";
import { readNativeTaskProjection, projectNativeTaskUpdate, type NativeTaskProjection } from "./nativeTaskProjection.js";
import { inspectJsonlSessionRecovery } from "../session/jsonlContinuation.js";
import { sessionOrphanWarning } from "../session/sessionOrphanDisposition.js";
import { deriveExecutionStatus } from "../execution/executionContract.js";
import { sessionReceipts } from "../execution/executionStatus.js";
import { assertNativeStorageAdmission, nativeUpdateStartupRefusal, type Withdrawal } from "./nativeResidency.js";
import { STUDIO_KEY_PROVIDERS, STUDIO_LOCAL_PROVIDERS, NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration, type NativeTaskLimits,
  type NativeTaskService, type NativeTaskState, type NativeTaskView } from "./nativeTaskTypes.js";
const LIMITS: NativeTaskLimits = Object.freeze({ maxActive: 4, maxSteps: 8, maxTokens: 1024, turnTimeoutMs: 120_000,
  idleTimeoutMs: 15 * 60_000, lifetimeMs: 60 * 60_000, maxEvents: 512, maxEventBytes: 2 * 1024 * 1024, maxPromptBytes: 16_384 });
function operatorRef(provider: NativeTaskDescriptor["provider"]): string | null {
  if (provider === "chatgpt") return CHATGPT_ACCESS_REF;
  if (!(STUDIO_KEY_PROVIDERS as readonly string[]).includes(provider)) return null;
  const ref = defaultCredentialRefFor(provider, undefined);
  if (!ref) throw new NativeTaskServiceError("PROVIDER_DEFAULT", 409, "This provider has no approved default credential.");
  return ref;
}
const SWEEP_MS = 10_000;
/** P0-62: how long reads may keep meeting a moving store (CHANGED) before Studio fails closed and names that cause. */
const SETTLE_MS = 30_000;
/** Reads of one history page before a store that keeps moving is reported as such (each read is synchronous). */
const PAGE_READ_ATTEMPTS = 5;
const MOVING = "Committed history was changing while it was read, so no authenticated snapshot is shown yet. Nothing was concluded from a partial read; refresh in a moment.";
const UNSETTLED = "Committed history kept changing while it was read, for 30 s, so no authenticated snapshot could be taken. Nothing was concluded from a partial read; refresh once writers are quiet.";
const reasonOf = (error: unknown): string => error instanceof Error ? error.message : String(error);
interface Entry {
  descriptor: NativeTaskDescriptor; state: NativeTaskState; error: string | null;
  client?: AMCNativeClient; session?: AMCNativeSession; turn?: AMCNativeTurn; work?: Promise<void>;
  preparation?: Promise<void>; runtimeStartedAt: number;
  /** P1-67: the lease this process minted for its runtime, until it is revoked (another process may record a newer one). */
  leaseId?: string;
  /** P2-25: the delegation chain that lease binds, for the session detail; absent for a v1 lease. */
  delegationChainDigest?: string;
  startupCancelled: boolean; startupAbort: AbortController;
  validationPriorTurn?: number | null;
  projection?: NativeTaskProjection; projectionError?: string; projectionAt: number; touchedAt: number; withdrawal?: Withdrawal;
  /** P0-62: when reads began to be refused because another writer moved the store during the read (CHANGED). */
  changedSince?: number;
  verificationStoreHead?: string;
  verification: NativeTaskView["verification"]; verificationScope?: NativeTaskView["verificationScope"]; finishing?: Promise<void>;
  /** Process closure is distinct from a successful signed session handover. */
  processCleanupConfirmed?: boolean;
  /** P2-13: verified receipt states read with the projection, and whether a start or fork was refused before any session. */
  receipts?: ReturnType<typeof sessionReceipts>; admissionRefused?: boolean;
}
export interface NativeTaskServiceOptions {
  readonly workspace: string;
  /** Operator configuration only. Never populated from HTTP input. */
  readonly validationConfig?: string;
  readonly credentialsHome?: string; readonly credentialsFile?: string;
  readonly environment?: NodeJS.ProcessEnv;
}

/** One native ACP client per task. This is a fixed AMC protocol binding, not a command bridge. */
export function createNativeTaskService(options: NativeTaskServiceOptions): NativeTaskService {
  const workspace = resolve(options.workspace), descriptors = new NativeTaskDescriptors(workspace);
  const environment = { ...(options.environment ?? process.env) };
  const validationConfig = options.validationConfig ?? environment.AMC_NATIVE_VALIDATION_CONFIG;
  // Studio's only shell opt-in (P0-06): the operator's environment at Studio start, read once, exactly "1".
  // Never forwarded to the child; the explicit option becomes its --unsafe-unconfined-shell, recorded as "cli-flag".
  const unconfinedShell = environment.AMC_UNSAFE_UNCONFINED_SHELL === "1";
  // The queued input becomes one signed session row, or above the per-event cap a signed spill commitment plus a
  // descriptor row (src/session/spill/spillInput.ts), so its bound is the smaller of the prompt frame and the
  // workspace's signed blob cap. Advertise the effective bound so the browser refuses early, and refuse here
  // before a signed admission for anything larger.
  const queuedInputCap = () => Math.min(NATIVE_TASK_MAX_PARTS_BYTES, sessionSpillCap(workspace));
  const inputCapabilities = (id: Parameters<typeof nativeTaskInputCapabilities>[0]) => ({ ...nativeTaskInputCapabilities(id),
    maxSerializedPartsBytes: Math.max(1, queuedInputCap() - 512) });
  const paths = resolveCredentialsPaths({ env: environment, ...(options.credentialsHome ? { homeDir: options.credentialsHome } : {}),
    ...(options.credentialsFile ? { path: options.credentialsFile } : {}) });
  const command = [process.execPath, fileURLToPath(new URL("../cli.js", import.meta.url))] as const;
  const entries = new Map<string, Entry>();
  let shuttingDown = false, shutdown: Promise<void> | undefined;
  function assertActor(actor: NativeTaskActor): void {
    if (!actor.principalId || actor.principalId.length > 256 || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(actor.agentId))
      throw new NativeTaskServiceError("ACTOR_INVALID", 403, "A valid authenticated owner and selected agent are required.");
  }
  function assertOwner(actor: NativeTaskActor, d: NativeTaskDescriptor): void {
    assertActor(actor);
    if (d.principalId !== actor.principalId || d.agentId !== actor.agentId || (actor.demo && (!d.demo || d.provider !== "stub" || d.tools !== "none")))
      throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "Native task was not found for this owner and selected agent.");
  }
  function remember(d: NativeTaskDescriptor): Entry {
    let entry = entries.get(d.taskId);
    if (entry) reconcileClosedClient(entry);
    if (!entry) {
      entry = { descriptor: d, state: d.closed ? "closed" : d.sessionId ? "released" : "failed",
        error: restingError(d),
        projectionAt: 0, touchedAt: Date.now(), runtimeStartedAt: Date.now(), startupCancelled: false, startupAbort: new AbortController(), verification: "not-verified" };
      entries.set(d.taskId, entry);
    } else if (taskBodyHash(entry.descriptor) !== taskBodyHash(d)) {
      if (entry.client || entry.session || entry.preparation || entry.turn || entry.work || entry.finishing
        || entry.state === "starting" || entry.state === "verifying")
        throw new NativeTaskServiceError("TASK_CHANGED", 409, "Native task admission changed while this process still owns an operation.");
      // An observer may have cached revision N before another owner admitted
      // N+1. Refresh authenticated control state without resuming or replaying
      // any prompt, so the original lost-ack retry can reach deduplication.
      entry.descriptor = d; entry.state = d.closed ? "closed" : d.sessionId ? "released" : "failed";
      entry.error = restingError(d);
      entry.verification = "not-verified"; entry.projection = undefined; entry.projectionAt = 0;
    }
    return entry;
  }
  function owned(actor: NativeTaskActor, taskId: string): Entry {
    const d = descriptors.read(taskId);
    if (!d) throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "Native task was not found.");
    assertOwner(actor, d);
    const entry = remember(d);
    if (entry.descriptor.revision !== d.revision || entry.descriptor.sessionId !== d.sessionId)
      throw new NativeTaskServiceError("TASK_CHANGED", 409, "Native task admission changed in another process. Refresh before continuing.");
    return entry;
  }
  function control(actor: NativeTaskActor, taskId: string, expectedRevision: number): Entry {
    owned(actor, taskId); // Refuse unknown/foreign identities before creating any lock directory.
    return descriptors.lock(() => {
      const entry = owned(actor, taskId);
      assertRevision(entry, expectedRevision);
      return entry;
    });
  }
  function assertRevision(entry: Entry, expectedRevision: number): void {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== entry.descriptor.revision) throw new NativeTaskServiceError("STALE_REVISION", 409,
      "The task revision changed. Refresh before controlling a newer turn.");
  }
  function capacity(): void {
    if (shuttingDown) throw new NativeTaskServiceError("SHUTTING_DOWN", 409, "Studio is stopping; no new native work was admitted.");
    for (const entry of entries.values()) reconcileClosedClient(entry);
    if ([...entries.values()].filter(e => e.client || e.preparation || e.state === "starting").length >= LIMITS.maxActive)
      throw new NativeTaskServiceError("CAPACITY", 429, "Four native tasks are active. Release an idle task before starting another.");
  }
  function assertUniqueSubmission(actor: NativeTaskActor, taskId: string, requestId: string): void {
    for (const d of descriptors.scan()) {
      if (d.principalId === actor.principalId && d.taskId !== taskId && d.submissions.some(s => s.clientRequestId === requestId))
        throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "That request ID already belongs to another native task.");
    }
  }
  function assertToolPin(d: NativeTaskDescriptor): void {
    assertNativeTaskValidationPin(validationConfig, d.validation);
    if (d.tools === "workspace") {
      const snapshot = loadVerifiedToolsConfigSnapshot(workspace);
      if (!snapshot.signatureValid || snapshot.digestSha256 !== d.toolsDigest) throw new NativeTaskServiceError("SCOPE_CHANGED", 409,
        "The signed workspace tool scope changed. Review the current scope and create a new task; this task cannot silently adopt new grants.");
    }
  }
  function persist(entry: Entry, patch: Partial<Pick<NativeTaskDescriptor, "sessionId" | "pendingTurn" | "closed" | "leaseId" | "lastFailure">>): void {
    descriptors.lock(() => {
      const current = descriptors.read(entry.descriptor.taskId);
      if (!current || current.revision !== entry.descriptor.revision || current.sessionId !== entry.descriptor.sessionId) throw new NativeTaskServiceError("TASK_CHANGED", 409, "Native task descriptor changed during execution.");
      const { lastFailure, ...next } = { ...current, ...patch, updatedAt: Date.now() }; // `lastFailure: undefined` drops it
      entry.descriptor = lastFailure === undefined ? next : { ...next, lastFailure }; descriptors.write(entry.descriptor);
    });
  }
  /** P1-67: revoke a lease once. Throws when the signed revocation store cannot be verified or written, or no key signs it. */
  function revokeTaskLease(leaseId: string, reason: string): void {
    if (!revokedLeaseIdSet(workspace).has(leaseId)) revokeLease(workspace, leaseId, reason);
  }
  /** After the runtime is gone: revoke the lease this process minted for it, or say on the task why it still lapses on its own. */
  function retireLease(entry: Entry): void {
    if (entry.leaseId === undefined) return;
    try { revokeTaskLease(entry.leaseId, "native task runtime stopped"); entry.leaseId = undefined; }
    catch (error) { entry.error = `${entry.error ? `${entry.error} ` : ""}The runtime's lease could not be revoked (${reasonOf(error)}). It lapses within an hour of the runtime's start; fix that, then archive the task to revoke it.`; }
  }
  /**
   * P1-67: under a compiled plan whose identity-binding requires a lease (L0-IDN-01), a lease for this runtime alone (its
   * agent, this task as the work order, the classes of its pinned signed tools, its own caps, at most the runtime's
   * lifetime). The token goes to the child alone. prepare records the id, and revokes the previous runtime's lease, only
   * once this runtime holds the session's writer claim, so a refused resume never touches another process's runtime.
   */
  function runtimeLease(entry: Entry, scope: NativeTaskConfiguration["scope"]): ReturnType<typeof issueSessionLease> | null {
    const d = entry.descriptor;
    if (d.tools !== "workspace") return null;
    let plan: ReturnType<typeof loadActiveCompiledPolicy>;
    try { plan = loadActiveCompiledPolicy(workspace); }
    catch (error) {
      if (error instanceof ControlCheckpointRootInWorkspaceError) throw new NativeTaskServiceError(error.code, 409, `${error.message} Nothing was started.`);
      throw new NativeTaskServiceError("POLICY_UNVERIFIED", 409, `The active compiled policy cannot be verified (${reasonOf(error)}). Nothing was started. Restore .amc/control-plan/ from backup, or recompile and reactivate.`);
    }
    if (!planRequiresAgentLease(plan)) return null;
    if (scope.digest !== d.toolsDigest) throw new NativeTaskServiceError("SCOPE_CHANGED", 409,
      "The signed workspace tool scope changed. Review the current scope and create a new task; this task cannot silently adopt new grants.");
    let lease: ReturnType<typeof issueSessionLease>;
    try {
      // P1-78: the lease names the task's Studio user when they are an active users.yaml user; none refuses here.
      // P2-25: that user roots the signed delegation chain the lease binds (lease v2).
      lease = issueSessionLease({ workspace, workspaceId: workspaceIdFromDirectory(workspace), agentId: d.agentId, workOrderId: d.taskId,
        principalKey: d.principalId.startsWith("session:") ? d.principalId.slice("session:".length) : null,
        ttlMs: LIMITS.lifetimeMs, scopes: ["toolhub:execute"], executeActionClasses: [...new Set(scope.tools.map(t => t.actionClass).filter(isActionClass))],
        routeAllowlist: ["/native-task"], modelAllowlist: [d.model ?? d.provider], maxTokensPerMinute: d.maxTokens, maxRequestsPerMinute: d.maxSteps, maxCostUsdPerDay: null });
    } catch (error) {
      if (error instanceof LeasePrincipalRefused) throw new NativeTaskServiceError("PRINCIPAL_UNRESOLVED", 409, `${error.message}. Nothing was started. Sign in as an active workspace user.`);
      throw new NativeTaskServiceError("LEASE_UNAVAILABLE", 409, `The active compiled plan requires an agent lease for this runtime, and none could be minted (${reasonOf(error)}). Nothing was started.`);
    }
    entry.leaseId = lease.payload.leaseId; // From here stop() revokes it.
    entry.delegationChainDigest = lease.chain?.digest;
    return lease;
  }
  /**
   * Read the session's authenticated projection; true only for a fresh, complete read. CHANGED (another writer appended
   * while this read ran) is not unauthenticated evidence (P0-62): the last authenticated snapshot stays for display
   * until SETTLE_MS of continuous change, which fails closed with that cause. Every other refusal fails closed at once.
   * Decisions (dispatch, a turn's outcome, verification, resume) use only fresh reads.
   */
  function refresh(entry: Entry): boolean {
    if (!entry.descriptor.sessionId || Date.now() - entry.projectionAt < 250) return entry.projection !== undefined;
    try {
      entry.projection = readNativeTaskProjection(workspace, entry.descriptor.sessionId, entry.descriptor.agentId);
      entry.receipts = sessionReceipts(workspace, entry.descriptor.sessionId);
      entry.projectionError = undefined; entry.changedSince = undefined;
      // A later read never softens a failed verdict; it only withdraws a positive one whose head moved.
      if (entry.verification !== "failed" && entry.verificationStoreHead !== entry.projection.storeHeadEventHash) entry.verification = "not-verified";
      entry.projectionAt = Date.now();
      return true;
    } catch (error) {
      const moving = error instanceof SessionHistoryRefused && error.code === "CHANGED";
      entry.changedSince = moving ? entry.changedSince ?? Date.now() : undefined;
      if (entry.verification !== "failed") entry.verification = "not-verified";
      entry.verificationStoreHead = undefined;
      if (moving && Date.now() - entry.changedSince! < SETTLE_MS) {
        if (!entry.projection) entry.projectionError = MOVING;
        return false;
      }
      entry.projection = undefined; entry.receipts = undefined;
      entry.projectionError = moving ? UNSETTLED : "Committed native evidence could not be authenticated or exceeded the display bound. No transcript or approval is shown. Restore the original evidence and refresh; no alternate history was substituted.";
      return false;
    }
  }
  /** A fresh read that waits, with bounded backoff, for a moving store to settle (P0-62); false when none was taken. */
  async function settledRefresh(entry: Entry): Promise<boolean> {
    const deadline = Date.now() + SETTLE_MS;
    for (let delay = 25; ; delay = Math.min(delay * 2, 1_000)) {
      entry.projectionAt = 0;
      if (refresh(entry)) return true;
      if (entry.changedSince === undefined || Date.now() + delay > deadline) return false;
      await new Promise(done => setTimeout(done, delay));
    }
  }
  function reconcileClosedClient(entry: Entry): void {
    // Never infer process death from elapsed time or an RPC failure. Preparation,
    // turn settlement and explicit cleanup retain their own handles until done.
    if (entry.client?.processClosed !== true || entry.preparation || entry.turn || entry.work || entry.finishing
      || ["starting", "verifying", "releasing"].includes(entry.state)) return;
    entry.client = undefined; entry.session = undefined;
    entry.processCleanupConfirmed = true;
    entry.state = entry.descriptor.closed ? "closed" : "failed";
    // A runtime the client stopped as unresponsive keeps that reason (kept on the descriptor for this revision).
    entry.error = keptFailureWords(entry.descriptor) ?? "The native runtime process exited. No successful writer release or completed side effect is inferred. Refresh the original evidence and explicitly resume an eligible session before submitting a new turn.";
    entry.projection = undefined; entry.projectionAt = 0;
    entry.verification = "not-verified"; entry.verificationStoreHead = undefined;
    retireLease(entry); // P1-67: a runtime that exited also stops holding a live lease.
    // Keep the signed descriptor, pendingTurn and every submission untouched.
    // Only resume() may rebuild the fixed native approval/validation controller.
  }
  /** P2-25: the runtime lease's chain as it verifies now; an unreadable trust config or revocation list reads as refused. */
  function delegationView(entry: Entry): NativeTaskView["delegation"] {
    if (entry.delegationChainDigest === undefined) return null;
    try {
      return delegationChainView(workspace, entry.delegationChainDigest,
        { declaredServices: loadWorkloadTrustConfig(workspace)?.services ?? [], revokedIds: revokedLeaseIdSet(workspace) });
    } catch (error) {
      return { chainDigest: entry.delegationChainDigest, status: "refused", reason: reasonOf(error), links: [] };
    }
  }
  function view(entry: Entry, retainProjection = false): NativeTaskView {
    reconcileClosedClient(entry);
    refresh(entry);
    const d = entry.descriptor, p = entry.projection;
    const history: NativeTaskView["history"] = p?.history ?? { status: d.sessionId ? "unavailable" : "not-started",
      backend: null, headEventHash: null, eventCount: 0,
      message: d.sessionId ? entry.projectionError ?? "Persisted history is unavailable. Refresh after restoring the original evidence."
        : "No native session has been recorded yet. Admission is not task completion." };
    const recovery = !entry.client && d.sessionId && !d.closed && !p?.closed && p?.history.backend === "jsonl"
      ? inspectJsonlSessionRecovery({ workspace, sessionId: d.sessionId, agentId: d.agentId }) : null;
    const resumeBlockedReason = d.trial ? "Review a new example in A4 Forge. This run allows one turn." : !entry.client && d.sessionId && !d.closed && !p?.closed
      ? !p ? "Authenticate the original persisted history before requesting resume."
        : recovery && !recovery.eligible ? recovery.message : null : null;
    const validation = nativeTaskValidationView(d.validation, p?.validation,
        !!d.validation && d.pendingTurn && (entry.state === "starting" || (["running", "cancel-requested"].includes(entry.state) && (p?.validation.turn ?? null) === entry.validationPriorTurn)),
        d.pendingTurn && (!entry.client || (p?.validation.turn ?? null) === entry.validationPriorTurn));
    const running = ["running", "cancel-requested"].includes(entry.state) || (entry.state === "starting" && d.pendingTurn);
    const execution = d.sessionId ? deriveExecutionStatus({ sessionId: d.sessionId, admission: "admitted",
      turn: running ? "running" : p ? p.ending : "unreadable", receiptStates: p ? entry.receipts?.states ?? null : null,
      recheckFailures: entry.receipts?.recheckFailures ?? [],
      verified: entry.verification === "not-verified" ? null : entry.verification !== "failed" })
      : entry.admissionRefused ? deriveExecutionStatus({ sessionId: "", admission: "refused", turn: null, receiptStates: [], verified: null }) : null;
    const result: NativeTaskView = { ...(d.trial ? { trial: { ...d.trial } } : {}), taskId: d.taskId, sessionId: d.sessionId, agentId: d.agentId, provider: d.provider, model: d.model, tools: d.tools, toolsDigest: d.toolsDigest,
      maxSteps: d.maxSteps, maxTokens: d.maxTokens, revision: d.revision, clientRequestId: d.submissions[0]!.clientRequestId,
      lastClientRequestId: d.submissions[d.submissions.length - 1]!.clientRequestId, state: entry.state !== "verifying" && !entry.client && p?.closed ? "closed" : entry.state,
      createdAt: d.createdAt, updatedAt: d.updatedAt, archived: d.archivedAt !== undefined, turnEndReason: p?.ending ?? null, error: entry.projectionError ?? entry.error,
      validationSelection: d.validation ?? null, validation, plans: p?.plans ?? [], usage: p?.usage,
      validationOutputs: (p?.validationOutputs ?? []).filter(output => validation.checks.some(check => check.outputEventId === output.outputEventId && check.id === output.checkId)),
      verification: entry.verification, verificationScope: entry.verification === "externally-anchored" || entry.verification === "anchored-prefix" ? entry.verificationScope ?? null : null, approvals: p?.approvals ?? [], approvalError: p?.approvalError ?? null,
      nextCursor: p?.nextCursor ?? 0, firstCursor: p?.firstCursor ?? 1, droppedEvents: p?.droppedEvents ?? 0,
      history, resumeBlockedReason, runtimeStopsAt: entry.client ? entry.runtimeStartedAt + LIMITS.lifetimeMs - SWEEP_MS : null, recovery: recovery ? { eligible: recovery.eligible, state: recovery.state, message: recovery.message } : null,
      canResume: !d.trial && !!d.sessionId && !!p && (p.history.backend === "sqlite" || recovery?.eligible === true) && !d.closed && !p.closed && !entry.client && entry.state !== "starting" && entry.state !== "verifying",
      execution, delegation: delegationView(entry), ...(entry.session?.orphanSessions === undefined ? {} : {
        orphanSessions: entry.session.orphanSessions, workspaceWarning: sessionOrphanWarning(entry.session.orphanSessions.count)! }) };
    // Released task history is reconstructed on demand, not retained for every descriptor in memory.
    if (!entry.client && !retainProjection) { entry.projection = undefined; entry.projectionAt = 0; }
    return result;
  }
  function childEnvironment(provider: NativeTaskDescriptor["provider"]): NodeJS.ProcessEnv {
    // Erase every ambient key before the fixed allowlist: this is also the credential store's environment, and an
    // inheritEnv SDK launch would otherwise merge them back.
    const env: NodeJS.ProcessEnv = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]));
    const permitted = ["HOME", "USERPROFILE", "SystemRoot", "WINDIR", "PATH", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL",
      "AMC_VAULT_PASSPHRASE", "AMC_VAULT_PASSPHRASE_FILE", "AMC_EXPECTED_MONITOR_FINGERPRINT", "AMC_CONTROL_CHECKPOINT_DIR",
      // SH-SANDBOX-07: the operator's workspace-trust consent at Studio start; the child records it in the credentials home below.
      TRUST_WORKSPACE_ENV];
    const ref = operatorRef(provider);
    if (ref && provider !== "chatgpt") permitted.push(ref);
    for (const name of permitted) if (environment[name] !== undefined) env[name] = environment[name];
    env.AMC_HOME = paths.homeDir; env.AMC_CREDENTIALS_FILE = paths.file; env.AMC_VAULT_REMEMBER = "0";
    const checkpoints = controlCheckpointRoot(environment.AMC_HOME?.trim() || environment.AMC_CONTROL_CHECKPOINT_DIR?.trim() ? environment : process.env, workspace);
    if (!env.AMC_CONTROL_CHECKPOINT_DIR?.trim() && controlCheckpointRoot(env) !== checkpoints) env.AMC_CONTROL_CHECKPOINT_DIR = checkpoints;
    return runtimeChildEnv(env, true);
  }
  async function configuration(actor: NativeTaskActor): Promise<NativeTaskConfiguration> {
    assertActor(actor);
    const tools = loadVerifiedToolsConfigSnapshot(workspace);
    const supportedTools = selectSupportedNativeTools(tools);
    let toolBlockers: readonly string[] = [];
    let ready = false;
    try {
      const readiness = checkToolsetReadiness(workspace, { snapshot: tools });
      const unmet = workspaceToolBlockers(workspace, readiness.blockers);
      toolBlockers = unmet.blockers;
      ready = tools.signatureValid && toolBlockers.length === 0 && unmet.firewallTrusted;
    } catch { /* Explicitly unavailable, never initialize policies in a read. */ }
    const providers: NativeTaskConfiguration["providers"][number][] = [{ id: "stub", local: true, model: "fixed", credential: null, input: inputCapabilities("stub") }];
      if (!actor.demo) for (const id of STUDIO_KEY_PROVIDERS) {
        const ref = operatorRef(id)!;
        // Describe with exactly that child's intentional reference, never resolve or expose its value.
        const providerStore = new LocalCredentialsService({ homeDir: paths.homeDir, path: paths.file, env: childEnvironment(id), projectDir: null, includeDotenv: false, watch: false });
        try { const description = providerStore.describe(credentialRef(ref));
          providers.push({ id, local: false, model: "required", input: inputCapabilities(id), credential: { ref: ref, configured: description.configured,
            source: description.source === "env" || description.source === "file" ? description.source : null } });
        } finally { await providerStore.close(); }
      }
      // A local model server on the Studio host: no credential, but the operator still names the model; nothing is probed here.
      if (!actor.demo) for (const id of STUDIO_LOCAL_PROVIDERS) providers.push({ id, local: true, model: "required", credential: null, input: inputCapabilities(id) });
      return { schemaVersion: "2026-09-08", agentId: actor.agentId, demo: actor.demo, providers, limits: LIMITS,
        scope: { ready: ready && !actor.demo, digest: tools.digestSha256, approvalRequired: true,
          tools: supportedTools.map(t => ({ name: t.name, actionClass: t.actionClass,
            paths: t.allow?.paths ?? [], deniedPaths: t.deny?.paths ?? [], hosts: t.allow?.hostAllowlist ?? [], binaries: t.allow?.binariesAllowlist ?? [],
            nativeSandbox: t.nativeSandbox ?? null })),
          message: actor.demo ? "Demo authentication permits local stub recording with no workspace tools."
            : ready ? (supportedTools.every(tool => tool.actionClass === "READ_ONLY")
              ? "Read-only tools are available; editing and shell are not granted. Every workspace tool call still requires the signed WRITE_HIGH approval quorum."
              : "Existing signed tool grants apply. Every workspace tool call also requires the signed WRITE_HIGH approval quorum.")
              : toolBlockers.length ? `Workspace tools are unavailable: ${toolBlockers.join("; ")}`
                : "Workspace tools require signed tools, firewall, budgets and a WRITE_HIGH approval policy with a nonzero reviewer quorum." },
        validation: inspectNativeTaskValidation(validationConfig, actor.demo),
        boundary: "Provider access is not pre-tested. Stub records a canned local demonstration, not a model answer. Limits apply per native turn; existing signed budgets govern aggregate spending. No custom origins, commands, MCP mounts or grants can be supplied by the browser." };
  }
  async function prepare(actor: NativeTaskActor, entry: Entry, mode: "new" | "resume" | { readonly forkFrom: string }, input?: PreparedNativeTaskInput, trial?: TrialLaunch): Promise<void> {
    const resume = mode === "resume", d = entry.descriptor;
    assertToolPin(d);
    const config = await configuration(actor);
    if (d.tools === "workspace" && !config.scope.ready) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, config.scope.message);
    // Refuse a provider Studio does not offer, or one whose operator reference is unset; a local server is offered with none.
    const offered = config.providers.find(p => p.id === d.provider);
    const plan = d.provider === "chatgpt" && trial?.binding.connection === "chatgpt" && mode === "new";
    if (!plan && (offered === undefined || (offered.credential?.configured === false && !trial?.secret)))
      throw new NativeTaskServiceError("CREDENTIAL_MISSING", 409, "The selected provider's operator credential reference is not configured.");
    if (shuttingDown || entry.startupCancelled) throw new NativeTaskServiceError("START_CANCELLED", 409, "Native startup was cancelled before dispatch.");
    const previousLeases = new Set([d.leaseId, entry.leaseId].filter((id): id is string => id !== undefined));
    // The lifetime clock starts no later than the lease, so the sweeper stops the runtime before the lease expires.
    entry.runtimeStartedAt = Date.now();
    // P2-37: the agent's signed prompt pack and A4 context plugin; an unverified one refuses here in a regulated workspace.
    const agentContext = trial ? trialContext(workspace, d.agentId, d.provider)
      : loadNativeTaskContext({ workspace, agentId: d.agentId, provider: d.provider, regulated: regulatedLeaseProfile(workspace).regulated });
    if (trial && (!("contextDigest" in agentContext) || agentContext.contextDigest !== trial.binding.contextDigest))
      throw new NativeTaskServiceError("REVIEW_CHANGED", 409, "The instructions changed before startup. Review the example again.");
    const childEnv = childEnvironment(d.provider);
    if (trial?.secret) childEnv[operatorRef(d.provider)!] = trial.secret;
    assertFolderTrustedForRuntime(workspace, childEnv);
    const lease = runtimeLease(entry, config.scope);
    entry.client = await AMCNativeClient.start(bindTaskWaitCheck(bindStudioSteeringLaunch({ workspace, command, ...(lease ? { leaseToken: lease.token } : {}), env: { ...childEnv,
      ...(agentContext.systemPrompt === null ? {} : { [NATIVE_TASK_SYSTEM_PROMPT_ENV]: agentContext.systemPrompt }),
      ...(d.trial ? { [NATIVE_TRIAL_REVIEW_ENV]: d.trial.reviewDigest } : {}),
      // P1-78: the task's Studio principal raises its runtime's approvals (`LOCAL_USER:<id>`, `WORKSPACE_ROUTER:<id>`, or the admin token).
      [NATIVE_TASK_INITIATOR_ENV]: d.principalId.startsWith("session:") ? d.principalId.slice("session:".length) : d.principalId }, provider: d.provider,
      ...(d.model === null ? {} : { model: d.model }), agentId: d.agentId, tools: d.tools,
      credential: operatorRef(d.provider) ?? undefined,
      ...(d.tools === "workspace" ? { approveTools: "WRITE_HIGH", approveRisk: "high" as const } : {}),
      ...(trial ? { maxRetries: 0 } : unconfinedShell ? { allowUnconfinedShell: true } : {}),
      ...(d.toolsDigest === null ? {} : { expectedToolsDigest: d.toolsDigest }),
      ...(entry.descriptor.validation ? { validationConfig, validationConfigSha256: entry.descriptor.validation.configSha256, validate: entry.descriptor.validation.checkIds } : {}),
      credentialsMode: "operator-only", credentialsHome: paths.homeDir, credentialsFile: paths.file,
      maxSteps: d.maxSteps, maxTokens: d.maxTokens, timeoutMs: LIMITS.turnTimeoutMs, startupSignal: entry.startupAbort.signal }, d.taskId), () => ({ workspace, ...entry.descriptor })));
    if (shuttingDown || entry.startupCancelled) throw new NativeTaskServiceError("START_CANCELLED", 409, "Native startup was cancelled before dispatch.");
    if (input) assertNativeTaskInputCapability(entry.client.capabilities, input);
    const abortSetup = () => { void entry.client?.close(); };
    entry.startupAbort.signal.addEventListener("abort", abortSetup, { once: true });
    try { entry.session = resume ? await entry.client.resumeSession(d.sessionId!) : typeof mode === "object" ? await entry.client.forkSession(mode.forkFrom) : await entry.client.newSession(); }
    catch (error) { throw nativeUpdateStartupRefusal(error); }
    finally { entry.startupAbort.signal.removeEventListener("abort", abortSetup); }
    if (!resume || lease) persist(entry, { ...(resume ? {} : { sessionId: entry.session.sessionId }), ...(lease ? { leaseId: lease.payload.leaseId } : {}) });
    // P1-67: this runtime now holds the writer claim, so the previous one is gone; its lease must not stay live.
    try { for (const leaseId of previousLeases) revokeTaskLease(leaseId, "superseded by a new native task runtime"); }
    catch (error) { throw new NativeTaskServiceError("LEASE_UNREVOKED", 409, `The previous runtime's lease could not be revoked (${reasonOf(error)}), so this runtime was stopped.`); }
    if (shuttingDown || entry.startupCancelled) throw new NativeTaskServiceError("START_CANCELLED", 409, "Native startup was cancelled before dispatch.");
    entry.state = "idle"; entry.error = null; entry.touchedAt = Date.now(); entry.projectionAt = 0;
  }
  /** `why`: the stop in words, from what was withdrawn, kept as the task's error once the turn settles (a lifetime stop). */
  async function stop(entry: Entry, why?: (withdrawal: Withdrawal) => string): Promise<void> {
    if (entry.finishing) return entry.finishing;
    entry.startupCancelled = true; entry.startupAbort.abort();
    entry.processCleanupConfirmed = false;
    entry.finishing = (async () => {
      entry.state = "releasing";
      try {
        if (entry.preparation) { try { await entry.preparation; } catch { /* Own all partially prepared child resources below. */ } }
        try { entry.turn?.cancel(); } catch { /* Failed protocol still closes below. */ }
        if (entry.work) {
          let timer: NodeJS.Timeout | undefined;
          const settled = await Promise.race([entry.work.then(() => true), new Promise<false>(resolveTimeout => { timer = setTimeout(() => resolveTimeout(false), 5_000); })]);
          if (timer) clearTimeout(timer);
          if (!settled) { await entry.client?.close(); await entry.work; throw new Error("Native cancellation required forced client shutdown"); }
        }
        if (entry.session && entry.client) await entry.session.release();
        entry.state = entry.descriptor.closed ? "closed" : "released";
      } catch { entry.state = "failed"; entry.error = "The native writer did not release cleanly. Inspect signed evidence before attempting recovery."; }
      finally { try { await entry.client?.close(); entry.processCleanupConfirmed = true; } catch { entry.state = "failed"; entry.error = "Native process cleanup did not complete cleanly."; }
        finally { retireLease(entry); entry.client = undefined; entry.session = undefined; entry.turn = undefined; entry.finishing = undefined; entry.projectionAt = 0;
          if (why !== undefined) entry.error = stopOutcomeWords({ workspace, ...entry.descriptor }, entry.withdrawal, entry.state === "failed" ? entry.error : null, why); } }
    })();
    return entry.finishing;
  }
  async function verifyEntry(entry: Entry): Promise<NativeTaskView> {
    if (entry.state === "verifying") return view(entry);
    if (entry.turn || entry.finishing || entry.state === "starting") throw new NativeTaskServiceError("VERIFY_BUSY", 409, "Wait for the active operation before verifying.");
    if (!entry.descriptor.sessionId) throw new NativeTaskServiceError("NO_SESSION", 409, "No native session was recorded to verify.");
    entry.state = "verifying";
    try {
      if (entry.client) { await entry.client.close(); entry.client = undefined; entry.session = undefined; entry.processCleanupConfirmed = true;
        entry.projectionAt = 0; if (refresh(entry) && entry.projection?.closed) persist(entry, { closed: true }); }
      entry.projectionAt = 0;
      const verificationHead = refresh(entry) ? entry.projection?.storeHeadEventHash : undefined;
      // P0-51: the operator's trust (the AMC home trust list, AMC_EXPECTED_MONITOR_FINGERPRINT in Studio's environment)
      // decides, as `amc agent-loop verify` does; with it, report.ok also needs the monitor key admitted.
      const trust = loadTrustContext({ env: environment, ...(options.credentialsHome ? { amcHome: options.credentialsHome } : {}) });
      // P0-14: Studio's own gateway session stays open while it serves. The verdict may name it as unfinalized, as a
      // separate "anchored-prefix" state; any throw or unexpected result is "failed" (nativeTaskVerdict.ts).
      const verdict = await verifyNativeTaskEvidence(workspace, entry.descriptor.sessionId, trust);
      entry.projectionAt = 0;
      const sameHead = refresh(entry) && verificationHead !== undefined && verificationHead === entry.projection?.storeHeadEventHash;
      const passed = verdict.verification !== "failed";
      // The verdict and finalization come from the verifier's one read; it counts only if the authenticated store head
      // was the same before and after that read. A writer appending meanwhile makes it fail, never pass, and says so beside any verdict (P0-62).
      entry.verification = !passed || !sameHead ? "failed" : verdict.verification;
      entry.verificationStoreHead = sameHead ? verificationHead : undefined;
      entry.verificationScope = verdict.scope;
      entry.error = sameHead ? verdict.error : [verdict.error, "Recorded history changed during verification. Refresh and explicitly verify the current snapshot; the earlier verdict is not current."].filter(Boolean).join(" ");
    } catch { entry.verification = "failed"; entry.error = "Cold native verification did not complete. No verified result is claimed."; }
    finally { entry.state = entry.descriptor.closed ? "closed" : "released"; entry.projectionAt = 0; retireLease(entry); }
    return view(entry);
  }
  async function dispatch(entry: Entry, input: PreparedNativeTaskInput, assertCurrent?: () => void): Promise<void> {
    if (!entry.session) throw new NativeTaskServiceError("NOT_ACTIVE", 409, "Explicitly resume the released native session before submitting a new turn.");
    const prior = entry.state, session = entry.session, revision = entry.descriptor.revision;
    entry.state = "running"; // holds off another admission while the history settles
    const fresh = await settledRefresh(entry);
    // Compare-and-set: dispatch only if nothing released, cancelled or replaced this task while its history settled.
    if (entry.finishing || entry.startupCancelled || shuttingDown || entry.state !== "running" || entry.session !== session
      || entry.descriptor.revision !== revision) {
      throw new NativeTaskServiceError("TASK_CHANGED", 409, "The task was released, cancelled or changed while its history settled. This turn was not dispatched.");
    }
    if (!fresh || !entry.projection) {
      entry.state = prior;
      throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, entry.changedSince === undefined
        ? "The native session did not authenticate before dispatch. No provider request was submitted." : `${UNSETTLED} No provider request was submitted.`);
    }
    // History may have taken seconds to settle. Recheck the A4 head, hold, identity and context after that await.
    assertCurrent?.();
    const precedingEndingId = entry.projection.endingId;
    entry.validationPriorTurn = entry.projection.validation.turn;
    entry.state = "running"; entry.error = null; entry.verification = "not-verified"; entry.touchedAt = Date.now(); entry.withdrawal = undefined;
    try { entry.turn = dispatchNativeTaskInput(entry.session, input); }
    catch { entry.state = "failed"; entry.error = "Prompt submission was not confirmed. It was not automatically retried."; void stop(entry); return; }
    const turn = entry.turn;
    entry.work = (async () => {
      try {
        // The turn result is the runtime's completion signal; judge it only from a read taken while the store holds still.
        await turn.result;
        if (!await settledRefresh(entry) && entry.changedSince !== undefined) throw new NativeTaskServiceError("EVIDENCE_UNSETTLED", 409, UNSETTLED);
        // The outcome comes from that one authenticated snapshot, and is recorded only through the descriptor's
        // compare-and-set on the revision it was decided for (persist throws TASK_CHANGED otherwise).
        const snapshot = entry.projection, reason = snapshot?.ending;
        if (!snapshot || !reason || snapshot.endingId === precedingEndingId) throw new Error("No new authenticated turn ending");
        if (entry.descriptor.revision !== revision) throw new NativeTaskServiceError("TASK_CHANGED", 409, "The task changed while its turn settled; no outcome was recorded from it.");
        persist(entry, { pendingTurn: false });
        Object.assign(entry, endedTurnState({ workspace, ...entry.descriptor }, reason)); // review M1-4: a failed ending withdraws and says so
      } catch (error) {
        entry.state = "failed";
        // Review M1-4: every failed turn (a crash, a protocol failure, a refusal, a forced close) withdraws from a fresh read.
        const { failure, ...outcome } = failedTurnOutcome({ workspace, ...entry.descriptor }, error, revision);
        Object.assign(entry, outcome);
        // Kept on the descriptor so a restarted Studio says the same; if the task changed meanwhile (TASK_CHANGED), in memory only.
        if (failure) try { persist(entry, { lastFailure: failure }); } catch (kept) {
          if (!(kept instanceof NativeTaskServiceError && kept.code === "NATIVE_TASK_CHANGED")) entry.error += " These words could not be kept for after a Studio restart."; }
      }
      finally {
        entry.turn = undefined; entry.touchedAt = Date.now(); entry.projectionAt = 0;
        // A one-use connection has no follow-up. Seal even if the owner's browser closed during inference.
        try {
          if (entry.descriptor.trial && entry.client && !entry.finishing && !shuttingDown) await verifyEntry(entry);
        } catch {
          entry.state = "failed"; entry.error = "Could not close and verify this example. Check the recorded task.";
        } finally { entry.work = undefined; }
      }
    })();
  }
  const sweep = setInterval(() => {
    // One sweep early on lifetime, so a runtime never outlives its lease (minted with the full lifetime).
    for (const entry of entries.values()) if (entry.client && !entry.finishing
      && (Date.now() - entry.runtimeStartedAt >= LIMITS.lifetimeMs - SWEEP_MS || (!entry.turn && Date.now() - entry.touchedAt >= LIMITS.idleTimeoutMs))) void stop(entry, entry.turn ? lifetimeStopWords : undefined);
  }, SWEEP_MS);
  sweep.unref();
  return {
    shellOptIn: unconfinedShell ? "cli-flag" : null,
    configuration,
    list(actor, includeArchived = false) { assertActor(actor); return descriptors.list(includeArchived).filter(d => d.principalId === actor.principalId && d.agentId === actor.agentId
      && (!actor.demo || (d.demo && d.provider === "stub" && d.tools === "none"))).map(d => view(remember(d))).sort((a, b) => b.createdAt - a.createdAt); },
    async start(actor, input, trial) {
      assertActor(actor);
      assertNativeTaskData(input);
      const parsed = nativeTaskStartSchema.safeParse(input);
      if (!parsed.success) throw new NativeTaskServiceError("INPUT_INVALID", 400, "Invalid native task input.");
      input = parsed.data; // Own every check ID and original ordered input before asynchronous startup.
      if (input.agentId !== actor.agentId || (actor.demo && (input.provider !== "stub" || input.tools !== "none"))) throw new NativeTaskServiceError("SCOPE_REFUSED", 403, "The selected identity or demo execution scope was not authorized.");
      if (input.provider !== "stub" && (!input.model?.trim() || /[\x00-\x1f\x7f]/.test(input.model))) throw new NativeTaskServiceError("MODEL_REQUIRED", 400, "Choose an accessible model ID for the selected provider.");
      if (input.provider === "stub" && input.model !== undefined) throw new NativeTaskServiceError("STUB_MODEL_UNUSED", 400, "The local stub does not accept a model override.");
      if ((input.tools === "workspace") !== (input.toolsDigest !== undefined)) throw new NativeTaskServiceError("SCOPE_PIN_REQUIRED", 400, "Workspace tools require the exact reviewed scope digest; no-tools tasks must omit it.");
      if (!trial && input.provider === "chatgpt")
        throw new NativeTaskServiceError("REVIEW_REQUIRED", 403, "Use ChatGPT from a reviewed A4 draft.");
      if (trial) validateTrial(actor, input, trial);
      const taskId = nativeTaskId(actor.principalId, input.clientRequestId), bodyHash = taskBodyHash(input);
      let preparedInput: PreparedNativeTaskInput | undefined;
      let admitted = false;
      const d = descriptors.lock(() => {
        assertUniqueSubmission(actor, taskId, input.clientRequestId);
        const existing = descriptors.read(taskId);
        if (existing) { assertOwner(actor, existing); if (existing.submissions[0]!.bodyHash !== bodyHash || existing.trial?.reviewDigest !== trial?.binding.reviewDigest) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "That request ID already names a different task."); return existing; }
        // An exact lost-ack retry returns its signed admission even if current
        // attachment policy changed. Only genuinely new work is re-admitted.
        preparedInput = prepareNativeTaskInput(input, input.provider);
        assertQueuedInputWithinCap(preparedInput, queuedInputCap());
        assertNativeTaskValidationPin(validationConfig, input.validation);
        if (input.validation) {
          const tools = loadVerifiedToolsConfigSnapshot(workspace);
          if (actor.demo || input.tools !== "workspace" || !tools.signatureValid || tools.digestSha256 !== input.toolsDigest
            || !selectSupportedNativeTools(tools).some(tool => tool.name === "bash"))
            throw new NativeTaskServiceError("VALIDATION_SCOPE_REQUIRED", 403, "Public checks require signed workspace bash and an authenticated operator; selecting a check creates no grant.");
        }
        assertNativeStorageAdmission(workspace); capacity();
        if (descriptors.list().length >= 256) throw new NativeTaskServiceError("TASK_HISTORY_LIMIT", 409, "This workspace has 256 current tasks. Close and explicitly archive a reviewed task before creating more tasks.");
        const now = Date.now();
        const descriptor: NativeTaskDescriptor = { kind: "amc/studio-native-task/v1", taskId, principalId: actor.principalId, agentId: actor.agentId,
          demo: actor.demo, sessionId: null, provider: input.provider, model: input.model ?? null, tools: input.tools, toolsDigest: input.toolsDigest ?? null,
          ...(trial ? { trial: { ...trial.binding } } : {}),
          ...(parsed.data.validation ? { validation: { configSha256: parsed.data.validation.configSha256, checkIds: [...parsed.data.validation.checkIds] } } : {}),
          maxSteps: input.maxSteps ?? LIMITS.maxSteps, maxTokens: input.maxTokens ?? LIMITS.maxTokens,
          createdAt: now, updatedAt: now, revision: 1, pendingTurn: true, closed: false,
          submissions: [{ clientRequestId: input.clientRequestId, bodyHash, revision: 1 }] };
        descriptors.write(descriptor); admitted = true; return descriptor;
      });
      const entry = remember(d);
      if (!admitted) return view(entry);
      entry.state = "starting";
      try { entry.preparation = prepare(actor, entry, "new", preparedInput!, trial); await entry.preparation;
        if (shuttingDown || entry.finishing || entry.startupCancelled) throw new Error("Studio is stopping"); await dispatch(entry, preparedInput!, trial?.assertCurrent); }
      catch (error) { entry.error = error instanceof NativeTaskServiceError ? error.message : "Native startup did not finish. No model request was automatically retried; inspect setup and task status.";
        entry.admissionRefused = error instanceof NativeTaskServiceError && !entry.descriptor.sessionId; await stop(entry); entry.state = "failed"; }
      finally { entry.preparation = undefined; }
      return view(entry);
    },
    poll(actor, taskId, cursor = 0) {
      // A cursor is a position reference only. Re-authenticate the descriptor's owner for every page/reconnect.
      const entry = owned(actor, taskId);
      if (typeof cursor === "object" && cursor !== null && !Array.isArray(cursor)) {
        const task = view(entry, true), sessionId = entry.descriptor.sessionId;
        if (!sessionId) return { task, events: [], truncated: false };
        // Evidence that did not authenticate while nothing was writing stays so until it is restored: say that with the task
        // (history "unavailable", no events), as a cursor read does, instead of a 409 the page reads as a passing race.
        if (task.history.status === "unavailable" && entry.changedSince === undefined && !entry.client && cursor.cursor === undefined) return { task, events: [], truncated: true };
        try {
          // CHANGED means a writer (this task's own turn, a heartbeat) appended while the page was read; nothing failed to
          // authenticate. Read again a bounded number of times, and name that cause when the store never holds still.
          const readPage = () => readAcpSessionUpdatePage({ workspace, sessionId, agentId: actor.agentId,
            consumerId: actor.principalId, ...(cursor.cursor === undefined ? {} : { cursor: cursor.cursor }),
            ...(cursor.limit === undefined ? {} : { limit: cursor.limit }) });
          let read: ReturnType<typeof readAcpSessionUpdatePage> | undefined;
          for (let attempt = 1; read === undefined; attempt++) {
            try { read = readPage(); }
            catch (error) {
              if (!(error instanceof SessionHistoryRefused && error.code === "CHANGED")) throw error;
              if (attempt >= PAGE_READ_ATTEMPTS) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409,
                "The task's history kept changing while it was read. No partial event page was returned; read it again.");
            }
          }
          const { updates, ...page } = read;
          if (task.history.status !== "authenticated") throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, entry.changedSince !== undefined
            ? "The task's history kept changing while it was read. No partial event page was returned; read it again."
            : "Committed task state could not be authenticated. No partial event page was returned.");
          const events = updates.flatMap(item => { const event = projectNativeTaskUpdate(item.update, item.seq); return event ? [event] : []; });
          const response = { task, events, truncated: false, page };
          if (Buffer.byteLength(JSON.stringify({ ok: true, data: response }), "utf8") > LIMITS.maxEventBytes) {
            throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "Native task state exceeds the page response bound. No partial event page or shortened task state was returned.");
          }
          return response;
        } catch (error) {
          if (error instanceof NativeTaskServiceError) throw error;
          if (error instanceof SessionHistoryRefused && error.code === "INVALID_INPUT") throw new NativeTaskServiceError("CURSOR_INVALID", 400,
            "The native history page selection is invalid. Refresh from the original task before reconnecting.");
          throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409,
            "Committed task evidence or its cursor could not be authenticated. No partial event page was returned.");
        } finally { if (!entry.client) { entry.projection = undefined; entry.projectionAt = 0; } }
      }
      if (!Number.isSafeInteger(cursor) || (cursor as number) < 0) throw new NativeTaskServiceError("CURSOR_INVALID", 400, "Choose a nonnegative event cursor.");
      const task = view(entry, true);
      if (task.history.status !== "unavailable" && (cursor as number) > task.nextCursor) throw new NativeTaskServiceError("CURSOR_AHEAD", 409, "The event cursor is ahead of authenticated history. Refresh from cursor zero.");
      const events = entry.projection?.events.filter(e => e.cursor > (cursor as number)) ?? [];
      if (!entry.client) { entry.projection = undefined; entry.projectionAt = 0; }
      return { task, events, truncated: task.history.status === "unavailable" || task.droppedEvents > 0 || (cursor as number) + 1 < task.firstCursor };
    },
    async turn(actor, taskId, input) {
      const entry = owned(actor, taskId);
      assertContinuable(entry.descriptor);
      assertNativeTaskData(input);
      const parsed = nativeTaskTurnSchema.safeParse(input);
      if (!parsed.success) throw new NativeTaskServiceError("INPUT_INVALID", 400, "Invalid native task turn.");
      input = parsed.data;
      const bodyHash = taskBodyHash(input);
      let preparedInput: PreparedNativeTaskInput | undefined;
      let admitted = false;
      descriptors.lock(() => {
        const d = descriptors.read(taskId)!;
        assertUniqueSubmission(actor, taskId, input.clientRequestId);
        const prior = d.submissions.find(s => s.clientRequestId === input.clientRequestId);
        if (prior) { if (prior.bodyHash !== bodyHash) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "That request ID already names different turn content."); return; }
        if (shuttingDown || d.closed || !entry.session || entry.turn || entry.finishing || entry.state !== "idle") throw new NativeTaskServiceError(
          d.archivedAt !== undefined ? "TASK_ARCHIVED" : "TURN_BUSY", 409,
          d.archivedAt !== undefined ? "Archived tasks retain their evidence and cannot accept new turns. Create a new task." : "Wait for the active turn, or explicitly resume the released task.");
        if (input.expectedRevision !== d.revision || d.revision !== entry.descriptor.revision) throw new NativeTaskServiceError("STALE_REVISION", 409, "The task revision changed. Refresh before submitting.");
        if (d.revision >= 32) throw new NativeTaskServiceError("TURN_LIMIT", 409, "This task reached its 32-submission limit. Release it and create a new task.");
        assertToolPin(d);
        if (!entry.client) throw new NativeTaskServiceError("NOT_ACTIVE", 409, "Explicitly resume the native runtime before a new turn.");
        preparedInput = prepareNativeTaskInput(input, d.provider);
        assertQueuedInputWithinCap(preparedInput, queuedInputCap());
        assertNativeTaskInputCapability(entry.client.capabilities, preparedInput);
        entry.descriptor = { ...d, revision: d.revision + 1, pendingTurn: true, updatedAt: Date.now(),
          submissions: [...d.submissions, { clientRequestId: input.clientRequestId, bodyHash, revision: d.revision + 1 }] };
        descriptors.write(entry.descriptor); admitted = true;
      });
      if (admitted) await dispatch(entry, preparedInput!);
      return view(entry);
    },
    async steer(actor, taskId, { expectedRevision, text }) {
      const entry = control(actor, taskId, expectedRevision);
      assertContinuable(entry.descriptor);
      if (entry.state !== "running" || !entry.turn) return { status: "not-consumed", turn: null, reason: "No live native turn can receive this message." };
      const answer = entry.turn.steer(text).catch((error: unknown) => {
        if (error instanceof AMCNativeRefusedError) throw new NativeTaskServiceError("STEERING_REFUSED", 409, "The native runtime refused steering for this turn.");
        throw error;
      });
      return answerSteerWithin(answer);
    },
    cancel(actor, taskId, expectedRevision) { const entry = control(actor, taskId, expectedRevision);
      if (entry.preparation || entry.state === "starting" || (entry.state === "running" && !entry.turn)) { entry.startupCancelled = true; void stop(entry); }
      else if (entry.turn) { entry.state = "cancel-requested"; entry.turn.cancel(); }
      return view(entry); },
    async release(actor, taskId, expectedRevision) { const entry = control(actor, taskId, expectedRevision);
      assertContinuable(entry.descriptor);
      if (entry.state === "verifying") throw new NativeTaskServiceError("OPERATION_BUSY", 409, "Wait for native verification to finish.");
      await stop(entry); return view(entry); },
    async resume(actor, taskId, expectedRevision) {
      const entry = control(actor, taskId, expectedRevision);
      assertContinuable(entry.descriptor);
      if (entry.state === "idle" && entry.client) return view(entry);
      if (entry.client || entry.preparation || entry.finishing || entry.state === "starting" || entry.state === "verifying") throw new NativeTaskServiceError("ALREADY_ACTIVE", 409, "This task already has an active native operation.");
      if (!entry.descriptor.sessionId || entry.descriptor.closed) throw new NativeTaskServiceError(
        entry.descriptor.archivedAt !== undefined ? "TASK_ARCHIVED" : "NOT_RESUMABLE", 409,
        entry.descriptor.archivedAt !== undefined ? "Archived tasks retain their evidence and cannot be resumed. Create a new task." : "This task has no resumable recorded native session.");
      entry.projectionAt = 0;
      if (!refresh(entry) || !entry.projection) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409,
        "Resume requires authenticated original session history. Restore it and refresh; no replacement session was created.");
      if (entry.projection.history.backend === "jsonl") {
        const recovery = inspectJsonlSessionRecovery({ workspace, sessionId: entry.descriptor.sessionId, agentId: entry.descriptor.agentId });
        if (!recovery.eligible) throw new NativeTaskServiceError("RECOVERY_REFUSED", 409, recovery.message);
      }
      capacity(); entry.state = "starting"; entry.startupCancelled = false; entry.startupAbort = new AbortController();
      try { entry.preparation = prepare(actor, entry, "resume"); await entry.preparation;
        if (shuttingDown || entry.finishing || entry.startupCancelled) throw new Error("Studio is stopping"); persist(entry, { pendingTurn: false, lastFailure: undefined }); }
      catch (error) {
        // A named refusal keeps its reason; stop() then appends any lease it could not revoke.
        entry.error = error instanceof NativeTaskServiceError ? `Native resume was refused: ${error.message}`
          : "Native resume was refused. Restore the original execution settings and signed policies, confirm the prior writer has exited, then refresh. No replacement session or provider request was created.";
        await stop(entry); entry.state = "failed";
      }
      finally { entry.preparation = undefined; }
      return view(entry);
    },
    /**
     * fork (P2-13): a new owned task whose session's signed open row names this task's verified session. It keeps the
     * parent's pinned provider, model, tools digest, checks and limits (equal grants, re-checked at start), with its own
     * runtime lease and limits; no model context is inherited. A parent that does not verify is refused NATIVE_FORK_<reason>.
     */
    async fork(actor, taskId, input) {
      assertNativeTaskData(input);
      const parsed = nativeTaskForkSchema.safeParse(input);
      if (!parsed.success) throw new NativeTaskServiceError("INPUT_INVALID", 400, "Invalid native task fork.");
      const parent = control(actor, taskId, parsed.data.expectedRevision).descriptor;
      assertContinuable(parent);
      const parentSession = parent.sessionId;
      if (!parentSession) throw new NativeTaskServiceError("NO_SESSION", 409, "No native session was recorded to fork.");
      const { clientRequestId } = parsed.data, childId = nativeTaskId(actor.principalId, clientRequestId), bodyHash = taskBodyHash({ fork: taskId, ...parsed.data });
      let admitted = false;
      const d = descriptors.lock(() => {
        assertUniqueSubmission(actor, childId, clientRequestId);
        const existing = descriptors.read(childId);
        if (existing) { assertOwner(actor, existing); if (existing.submissions[0]!.bodyHash !== bodyHash || existing.trial !== undefined) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "That request ID already names a different task."); return existing; }
        capacity(); assertNativeStorageAdmission(workspace);
        if (descriptors.list().length >= 256) throw new NativeTaskServiceError("TASK_HISTORY_LIMIT", 409, "This workspace has 256 current tasks. Close and explicitly archive a reviewed task before creating more tasks.");
        const now = Date.now();
        const descriptor: NativeTaskDescriptor = { kind: parent.kind, taskId: childId, principalId: parent.principalId, agentId: parent.agentId, demo: parent.demo,
          sessionId: null, provider: parent.provider, model: parent.model, tools: parent.tools, toolsDigest: parent.toolsDigest,
          ...(parent.validation ? { validation: parent.validation } : {}), maxSteps: parent.maxSteps, maxTokens: parent.maxTokens,
          createdAt: now, updatedAt: now, revision: 1, pendingTurn: false, closed: false, forkedFrom: { taskId, sessionId: parentSession },
          submissions: [{ clientRequestId, bodyHash, revision: 1 }] };
        descriptors.write(descriptor); admitted = true; return descriptor;
      });
      const entry = remember(d);
      if (!admitted) return view(entry);
      entry.state = "starting";
      let refusal: string | undefined;
      try { entry.preparation = prepare(actor, entry, { forkFrom: parentSession }); await entry.preparation; }
      catch (error) {
        const reason = error instanceof AMCNativeRefusedError ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
        refusal = typeof reason === "string" && /^[A-Z_]{1,64}$/.test(reason) ? reason : undefined;
        entry.error = error instanceof NativeTaskServiceError ? error.message : refusal ? `The parent session was refused for forking (${refusal}); nothing was forked.`
          : "Native fork did not finish. No model request was sent; inspect setup and task status.";
        entry.admissionRefused = error instanceof NativeTaskServiceError || refusal !== undefined;
        await stop(entry); entry.state = "failed";
      } finally { entry.preparation = undefined; }
      if (refusal) throw new NativeTaskServiceError(`FORK_${refusal}`, 409, entry.error!);
      return view(entry);
    },
    archive(actor, taskId, expectedRevision) {
      owned(actor, taskId);
      return descriptors.lock(() => {
        const entry = owned(actor, taskId);
        assertRevision(entry, expectedRevision);
        const d = entry.descriptor;
        if (entry.client || entry.session || entry.preparation || entry.turn || entry.work || entry.finishing
          || ["starting", "running", "cancel-requested", "releasing", "verifying"].includes(entry.state))
          throw new NativeTaskServiceError("ARCHIVE_BUSY", 409, "Wait for all native operations to finish and close the session before archiving.");
        if (d.pendingTurn) throw new NativeTaskServiceError("ARCHIVE_UNCERTAIN", 409, "A prior submission is unresolved. Inspect and reconcile its signed evidence before archiving.");
        if (!d.sessionId) throw new NativeTaskServiceError("NO_SESSION", 409, "No recorded native session exists to authenticate for archival.");
        let projection: NativeTaskProjection;
        try { projection = readNativeTaskProjection(workspace, d.sessionId, d.agentId); }
        catch { throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "Native evidence did not authenticate; this task was not archived."); }
        if (!projection.closed) throw new NativeTaskServiceError("ARCHIVE_NOT_CLOSED", 409, "The authenticated native session is still open. Close it before archiving.");
        try { for (const leaseId of new Set([d.leaseId, entry.leaseId])) if (leaseId !== undefined) revokeTaskLease(leaseId, "native task archived"); }
        catch (error) { throw new NativeTaskServiceError("LEASE_UNREVOKED", 409, `The task's lease could not be revoked (${reasonOf(error)}). Fix that, then archive; nothing was archived.`); }
        entry.leaseId = undefined;
        if (d.archivedAt === undefined) {
          const now = Date.now();
          const archived = { ...d, closed: true, archivedAt: now, updatedAt: now };
          descriptors.write(archived); entry.descriptor = archived;
        }
        entry.state = "closed"; entry.projection = projection; entry.projectionAt = Date.now();
        return view(entry);
      });
    },
    async verify(actor, taskId, expectedRevision) {
      return verifyEntry(control(actor, taskId, expectedRevision));
    },
    close() {
      if (shutdown) return shutdown;
      shuttingDown = true; clearInterval(sweep);
      const active = [...entries.values()].filter(e => e.client || e.preparation || e.state === "starting");
      shutdown = Promise.allSettled(active.map(entry => stop(entry))).then(results => {
        // A crashed session stays visibly failed; successful process shutdown
        // must not pretend a signed release occurred. Conversely, an observed
        // closed child must not make Studio impossible to restart for recovery.
        if (results.some(result => result.status === "rejected") || active.some(entry => !entry.processCleanupConfirmed))
          throw new Error("Native task shutdown could not cleanly release every owned writer; inspect its signed session before recovery.");
      });
      return shutdown;
    }
  };
}
