import { endProgramChats } from "./programTasks.js";
import { ONLY_WATCHED, serverNeeded, serversForChat, serversLeftOut } from "../mcp/chatServers.js";
import { aiView, assertPersonal, endPlanChats, lastAiFailure, personalLaunch, runtimeEnd } from "./nativePlanChat.js";
import type { Entry } from "./nativeTaskEntry.js";
import { assertShortForm, placeShortForm } from "./nativeTaskShorten.js";
import { nativeTaskLeases } from "./nativeTaskLeases.js";
import { superviseNativeTasks, type InternalTaskService } from "./nativeTaskSupervisor.js";
import { assertChosenAi, assertUsualPlace, taskConnections, placeForStart } from "./nativeTaskConnections.js";
import { nativeTaskFork, type CopyMode } from "./nativeTaskFork.js";
import { validateTrial, trialContext, assertContinuable, type TrialLaunch } from "./nativeTrial.js";
import { approvalUpdates, type ApprovalNotice, answerSteerWithin, assertFolderTrustedForRuntime, bindTaskWaitCheck, endedTurnState, failedTurnOutcome, keptFailureWords, lifetimeStopWords, planPassStopWords, restingError, stopOutcomeWords, workspaceToolBlockers } from "./nativeTaskGuidance.js";
import { assertNativeTaskValidationPin, inspectNativeTaskValidation, nativeTaskValidationView } from "./nativeTaskValidation.js";
import { assertNativeTaskData, assertNativeTaskInputCapability, assertQueuedInputWithinCap, dispatchNativeTaskInput, nativeTaskStartSchema, nativeTaskTurnSchema, prepareNativeTaskInput, type PreparedNativeTaskInput, NATIVE_TASK_MAX_PARTS_BYTES, CHAT_MAX_TEXT_BYTES, NATIVE_MESSAGE_BYTES, wordsRefusal } from "./nativeTaskInput.js";
import { sessionSpillCap } from "../session/sessionPayloadCap.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AMCNativeClient, AMCNativeRefusedError } from "../sdk/nativeAgentClient.js";
import { bindStudioSteeringLaunch, bindStudioTurn, chatBackground, stopChatHelper } from "../sdk/nativeSdkLaunch.js";
import { CHAT_MAX_TOKENS, chatMaxTokens } from "../llm/chatOutputLimit.js";
import { whyNotFast } from "../llm/fastRules.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { resolveAmcHome, resolveCredentialsPaths } from "../credentials/credentialsPaths.js";
import { listFits, listOfChat } from "../toolhub/listFits.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { CAREFUL_STEPS, MOST_STEPS, USUAL_STEPS } from "../agent/answerSteps.js";
import { checkToolsetReadiness } from "../agent/agentToolset.js";
import { selectSupportedNativeTools } from "../agent/nativeToolCapabilities.js";
import { verificationNotice } from "./nativeTaskVerdict.js";
import { nativeTaskSealing } from "./nativeTaskSealing.js";
import { loadTrustContext } from "../trust/trustContext.js";
import { answerStopWords, chatTimes, LONGEST_TIMES } from "./chatTimes.js";
import { chatProgram } from "./nativeTaskLaunch.js";
import { nativeTaskTools } from "./nativeTaskTools.js";
import { startWithSetup, withSetupWords } from "./chatSetup.js";
import { assertNoStop, goPast, stopOf } from "./nativeTaskStop.js";
import { browserPerson } from "../you/aboutYouPerson.js";
import { assertChatMonth, assertMonth, chatMonthStop } from "./personMonth.js";
import { nearLimit } from "./nativeTaskNear.js";
import { checkedPrivate } from "./nativeTaskPrivate.js";
import { chosenSteps, recordedSize, settingsForChat } from "./nativeTaskSettings.js";
import { loadNativeTaskContext } from "./nativeTaskContext.js";
import { webOptions, requireWeb } from "./nativeWeb.js";
import { proxyHere, proxyProblem } from "./firmProxy.js";
import { chatStart } from "./chatStart.js";
import { folderChatMode, planMode } from "./folderChatApproval.js";
import { asksHere, assertNoPlan, namesForNewChat, namesInPlan, noTools, plannedHere, shownInChat } from "./chatToolNames.js";
import { regulatedLeaseProfile } from "../leases/regulatedProfile.js";
import { NativeTaskDescriptors, recordWentByItself, withByItself, nativeTaskId, pendingExampleStart, taskBodyHash, visible, withName, withPause, withSubmission, type NativeTaskDescriptor } from "./nativeTaskDescriptors.js";
import { assertSmallChanges, letSmallChangesRun, smallChangesHere } from "./chatSmallChanges.js";
import { assertWay, wayNow, waysHere, withWay } from "./chatWay.js"; import { assertFolderCopy, copyView, namesInCopy } from "./chatCopyFolder.js";
import { handedKind, handedView } from "./handedOver.js";
import { nativeTaskNames } from "./nativeTaskNames.js";
import { readAcpSessionUpdatePage } from "../acp/acpSessionUpdatePage.js";
import { completionForTask, MOST_EVENT_BYTES, MOST_EVENTS, NOT_READ, readNativeTaskProjection, TOO_LONG, unavailableTaskHistory, projectNativeTaskUpdate, type NativeTaskProjection } from "./nativeTaskProjection.js";
import { inspectJsonlSessionRecovery } from "../session/jsonlContinuation.js";
import { sessionOrphanWarning } from "../session/sessionOrphanDisposition.js";
import { deriveExecutionStatus } from "../execution/executionContract.js";
import { liveDoor, LiveWords } from "./nativeTaskLive.js";
import { nativeTaskReads, SETTLE_MS, UNSETTLED } from "./nativeTaskReads.js";
import { nativeTaskRest } from "./nativeTaskRest.js";
import { assertNextMessage, checkStart, startProgram, inUse, nativeTaskWake, nativeTaskPlaces } from "./nativeTaskWake.js";
import { assertNotPaused, endPause, markPause } from "./nativeTaskPause.js";
import { assertNativeStorageAdmission, nativeUpdateStartupRefusal, type Withdrawal } from "./nativeResidency.js";
import { isPersonOnlyProvider, isTrialOnlyProvider, NATIVE_TASK_MAX_MESSAGES, NativeTaskServiceError, type NativeTaskActor, type NativeTaskConfiguration, type NativeTaskLimits, type NativeTaskService, type NativeTaskServiceOptions, type NativeTaskView } from "./nativeTaskTypes.js";
const LIMITS: NativeTaskLimits = Object.freeze({ maxActive: 4, maxMessages: NATIVE_TASK_MAX_MESSAGES, maxSteps: MOST_STEPS, steps: USUAL_STEPS, maxTokens: CHAT_MAX_TOKENS, ...LONGEST_TIMES, idleTimeoutMs: 15 * 60_000, maxEvents: MOST_EVENTS, maxEventBytes: MOST_EVENT_BYTES, maxPromptBytes: CHAT_MAX_TEXT_BYTES });
/** A runtime's start, load or release that takes longer is given up. A reviewed example's one answer has no more time either. */
const REQUEST_TIMEOUT_MS = 120_000, SWEEP_MS = 10_000;
/** Reads of one history page before a store that keeps moving is reported as such (each read is synchronous). */
const PAGE_READ_ATTEMPTS = 5;
/** One native ACP client per task. This is a fixed AMC protocol binding, not a command bridge. */
export function createNativeTaskService(options: NativeTaskServiceOptions): NativeTaskService {
  const workspace = resolve(options.workspace), descriptors = new NativeTaskDescriptors(workspace);
  const { uncleanOf, cleanupOf, taskLeaseIds, runtimeLease, delegationView, retireLease, revokeSuperseded, revokeForArchive,
    pendingRetirement, endProvisionalLease } = nativeTaskLeases(workspace, descriptors);
  const approvals = approvalUpdates(workspace, options.onApproval), environment = { ...(options.environment ?? process.env) };
  // The credentials directory controls key-file permissions and locks. Moving
  // that file must not change the operator's trust roots or workspace consent.
  const amcHome = resolveAmcHome({ env: environment, ...(options.credentialsHome ? { homeDir: options.credentialsHome } : {}) });
  const operatorTrust = () => loadTrustContext({ env: environment, amcHome });
  const validationConfig = options.validationConfig ?? environment.AMC_NATIVE_VALIDATION_CONFIG;
  // Studio's only shell opt-in (P0-06): the operator's environment at Studio start, read once, exactly "1".
  // Never forwarded to the child; the explicit option becomes its --unsafe-unconfined-shell, recorded as "cli-flag".
  const unconfinedShell = environment.AMC_UNSAFE_UNCONFINED_SHELL === "1";
  // The queued input becomes one signed session row, or above the per-event cap a signed spill commitment plus a
  // descriptor row (src/session/spill/spillInput.ts), so its bound is the smaller of the prompt frame and the
  // workspace's signed blob cap. Advertise the effective bound so the browser refuses early, and refuse here
  // before a signed admission for anything larger.
  const queuedInputCap = () => Math.min(NATIVE_TASK_MAX_PARTS_BYTES, sessionSpillCap(workspace));
  const { file } = resolveCredentialsPaths({ env: environment, homeDir: amcHome,
    ...(options.credentialsFile ? { path: options.credentialsFile } : {}) });
  const { describeProviders, childEnvironment, removeChatKey, openKeyStore, describeKeys, keyRefusal } = taskConnections(workspace, environment, { amcHome, file }, queuedInputCap);
  const command = [process.execPath, fileURLToPath(new URL("../amc.js", import.meta.url))] as const;
  const entries = new Map<string, Entry>(), openLive = liveDoor(), names = nativeTaskNames(workspace, descriptors);
  let shuttingDown = false, shutdown: Promise<void> | undefined;
  function assertActor(actor: NativeTaskActor): void {
    if (!actor.principalId || actor.principalId.length > 256 || !/^[a-z0-9][a-z0-9_-]{0,127}$/.test(actor.agentId))
      throw new NativeTaskServiceError("ACTOR_INVALID", 403, "A valid authenticated owner and selected agent are required.");
  }
  function assertOwner(actor: NativeTaskActor, d: NativeTaskDescriptor): void {
    assertActor(actor);
    if (!visible(actor, d))
      throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "This chat was not found. Check the account and agent you chose.");
  }
  function remember(d: NativeTaskDescriptor): Entry {
    let entry = entries.get(d.taskId);
    if (entry) reconcileClosedClient(entry);
    if (!entry) {
      entry = { descriptor: d, state: d.closed ? "closed" : d.sessionId ? "released" : "failed",
        error: restingError(d, workspace),
        projectionAt: 0, touchedAt: Date.now(), runtimeStartedAt: Date.now(), times: LONGEST_TIMES, startupCancelled: false, startupAbort: new AbortController(), verification: "not-verified", live: new LiveWords() };
      entries.set(d.taskId, entry);
    } else if (taskBodyHash(withPause(withName(entry.descriptor, d.name), d.pausedByPerson)) === taskBodyHash(d)) {
      if (entry.descriptor.name !== d.name || entry.descriptor.pausedByPerson !== d.pausedByPerson) entry.descriptor = d; // another Studio gave it a name, or its person paused it there. Neither is a reason to stop its work
    } else {
      if (entry.client || entry.session || entry.preparation || entry.turn || entry.work || entry.finishing
        || entry.state === "starting" || entry.state === "verifying")
        throw new NativeTaskServiceError("TASK_CHANGED", 409, "Another window changed this chat. Open it again.");
      // An observer may have cached revision N before another owner admitted
      // N+1. Refresh authenticated control state without resuming or replaying
      // any prompt, so the original lost-ack retry can reach deduplication.
      entry.descriptor = d; entry.state = d.closed ? "closed" : d.sessionId ? "released" : "failed";
      entry.error = restingError(d, workspace);
      entry.verification = "not-verified"; entry.projection = undefined; entry.projectionAt = 0;
    }
    return entry;
  }
  function owned(actor: NativeTaskActor, taskId: string): Entry {
    const d = descriptors.read(taskId);
    if (!d) throw new NativeTaskServiceError("TASK_NOT_FOUND", 404, "This chat was not found. Open the chat list again.");
    assertOwner(actor, d);
    const entry = remember(d);
    if (entry.descriptor.revision !== d.revision || entry.descriptor.sessionId !== d.sessionId)
      throw new NativeTaskServiceError("TASK_CHANGED", 409, "Another window changed this chat. Open it again.");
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
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== entry.descriptor.revision) throw new NativeTaskServiceError("STALE_REVISION", 409, "The chat revision changed. Open it again.");
  }
  function usedPlaces(): Entry[] { for (const entry of entries.values()) reconcileClosedClient(entry); return [...entries.values()].filter(inUse); }
  const { capacity, takePlace } = nativeTaskPlaces(workspace, LIMITS.maxActive, descriptors, usedPlaces, () => shuttingDown, stop);
  function assertUniqueSubmission(actor: NativeTaskActor, taskId: string, requestId: string): void {
    for (const d of descriptors.scan()) {
      if (d.principalId === actor.principalId && d.taskId !== taskId && d.submissions.some(s => s.clientRequestId === requestId))
        throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "AMC already used this request for another chat. Load the page again.");
    }
  }
  const { shellOptIn, offeredTools, chatAi, toolsNow, assertToolPin } = nativeTaskTools({ workspace, amcHome, unconfinedShell, validationConfig });
  function persist(entry: Entry, patch: Partial<Pick<NativeTaskDescriptor, "sessionId" | "pendingTurn" | "closed" | "leaseId" | "retiringLeaseIds" | "lastFailure" | "continuedBy" | "settings" | "stopSteps" | "handed">>): void {
    descriptors.lock(() => {
      const current = descriptors.read(entry.descriptor.taskId);
      if (!current || current.revision !== entry.descriptor.revision || current.sessionId !== entry.descriptor.sessionId
        || current.leaseId !== entry.descriptor.leaseId)
        throw new NativeTaskServiceError("TASK_CHANGED", 409, "This chat changed while AMC was working. Open it again.");
      if (patch.continuedBy && current.continuedBy && current.continuedBy !== patch.continuedBy)
        throw new NativeTaskServiceError("TASK_CONTINUED", 409, "The old chat already goes on in another new chat.");
      // A second Studio can cancel an abandoned admission before its original writer attaches a session.
      // The same lock protects that handoff. An in-flight writer cannot restore permission after cancellation.
      if (current.trial?.approvedPlan && patch.sessionId && !current.pendingTurn)
        throw new NativeTaskServiceError("START_CANCELLED", 409, "This example was cancelled before startup finished.");
      const { lastFailure, retiringLeaseIds, ...next } = { ...current, ...patch, updatedAt: Date.now() };
      const descriptor = { ...next, ...(lastFailure === undefined ? {} : { lastFailure }),
        ...(retiringLeaseIds?.length ? { retiringLeaseIds } : {}) };
      descriptors.write(descriptor); entry.descriptor = descriptor;
    });
  }
  const reads = nativeTaskReads(workspace), { refresh, earlier, settledRefresh, observedTrialClose } = reads;
  const { seal, endFor, verifyEntry } = nativeTaskSealing({ ...reads, workspace, operatorTrust, persist, retireLease, view });
  function reconcileClosedClient(entry: Entry): void {
    // Never infer process death from elapsed time or an RPC failure. Preparation,
    // turn settlement and explicit cleanup retain their own handles until done.
    if (entry.client?.processClosed !== true || entry.preparation || entry.turn || entry.work || entry.finishing
      || ["starting", "verifying", "releasing"].includes(entry.state)) return;
    entry.exitedWriter = entry.writerAtDispatch?.pid === entry.client.closedProcessId ? entry.writerAtDispatch : undefined;
    entry.client = undefined; entry.session = undefined; entry.processCleanupConfirmed = true;
    entry.state = entry.descriptor.closed ? "closed" : "failed";
    // A runtime the client stopped as unresponsive keeps that reason (kept on the descriptor for this revision).
    entry.error = entry.silence ?? keptFailureWords(entry.descriptor, workspace) ?? "The program behind this chat ended by itself. If an action was running, check whether it was finished. Your next message starts the program again.";
    entry.projection = undefined; entry.projectionAt = 0; entry.verification = "not-verified"; entry.verificationStoreHead = undefined;
    retireLease(entry); // P1-67: a runtime that exited also stops holding a live lease.
    // Keep the signed descriptor, pendingTurn and every submission untouched.
    // Only resume() may rebuild the fixed native approval/validation controller.
  }
  /** `listed`: one row of the list, whose name was looked up. The record of a plain chat is not read for it, unless the chat may wait for a decision. */
  function view(entry: Entry, retainProjection = false, listed = false): NativeTaskView {
    reconcileClosedClient(entry);
    const d = entry.descriptor, unread = listed && entry.state !== "running" && !d.trial && !d.detached && !d.validation;
    if (!listed) names.look([entry]);
    if (!unread) refresh(entry);
    const p = unread ? undefined : entry.projection;
    const history = unread ? NOT_READ : p?.history ?? unavailableTaskHistory(!!d.sessionId, entry.projectionError,
      entry.changedSince !== undefined && Date.now() - entry.changedSince < SETTLE_MS, entry.tooLong);
    const recovery = !entry.client && d.sessionId && !d.closed && !p?.closed && p?.history.backend === "jsonl"
      ? inspectJsonlSessionRecovery({ workspace, sessionId: d.sessionId, agentId: d.agentId }) : null;
    const resumeBlockedReason = d.trial ? "Review a new example in A4 Forge. This run allows one turn." : !unread && !entry.client && d.sessionId && !d.closed && !p?.closed
      ? !p ? entry.tooLong ? TOO_LONG : "Authenticate the original persisted history before requesting resume."
        : recovery && !recovery.eligible ? recovery.message : null : null;
    const validation = nativeTaskValidationView(d.validation, p?.validation,
        !!d.validation && d.pendingTurn && (entry.state === "starting" || (["running", "cancel-requested"].includes(entry.state) && (p?.validation.turn ?? null) === entry.validationPriorTurn)),
        d.pendingTurn && (!entry.client || (p?.validation.turn ?? null) === entry.validationPriorTurn));
    const running = ["running", "cancel-requested"].includes(entry.state) || (entry.state === "starting" && d.pendingTurn);
    const execution = unread ? null : d.sessionId ? deriveExecutionStatus({ sessionId: d.sessionId, admission: "admitted",
      turn: running ? "running" : p ? p.ending : "unreadable", receiptStates: p ? entry.receipts?.states ?? null : null,
      recheckFailures: entry.receipts?.recheckFailures ?? [],
      verified: entry.verification === "not-verified" ? null : entry.verification !== "failed" })
      : entry.admissionRefused ? deriveExecutionStatus({ sessionId: "", admission: "refused", turn: null, receiptStates: [], verified: null }) : null;
    const result: NativeTaskView = { ...aiView(d), ...(p?.leftOut ? { leftOut: p.leftOut } : {}), ...(entry.rulesOut ? { rulesOut: true as const } : {}), ...(p?.hosts.length ? { hosts: [...p.hosts] } : {}), ...(running && p?.waiting ? { waiting: p.waiting } : {}), ...(d.trial ? { trial: { ...d.trial } } : {}), taskId: d.taskId, sessionId: d.sessionId, agentId: d.agentId, title: names.title(entry), ...(names.named(entry) ? { named: true as const } : {}), ...(d.forkedFrom ? { forkedFrom: d.forkedFrom.taskId, ...(d.forkedFrom.stepsStay ? { stepsStayed: true as const } : {}) } : {}), ...(d.continuedBy ? { continuedBy: d.continuedBy } : {}), ...(d.tookOver ? { tookOver: { ...d.tookOver } } : {}), ...(d.wentByItself ? { wentByItself: [...d.wentByItself] } : {}), ...(d.pausedByPerson ? { pausedByPerson: true as const } : {}), provider: d.provider, model: d.model, tools: d.tools, toolsDigest: d.toolsDigest === null ? null : listOfChat(workspace, d.toolsDigest),
      ...(d.toolNames ? { toolNames: [...d.toolNames] } : {}), ...copyView(workspace, d.folderCopy),
      ...(d.mcp ? { mcp: d.mcp.map(one => entry.client && entry.mcpOut?.includes(one.id) ? { ...one, out: true as const } : one) } : {}),
      ...(pendingExampleStart(d) ? { pendingExampleStart: true } : {}),
      ...(pendingRetirement(entry) ? { pendingLeaseRetirement: true } : {}),
      maxSteps: d.maxSteps, maxTokens: d.maxTokens, revision: d.revision, clientRequestId: d.submissions[0]!.clientRequestId,
      lastClientRequestId: d.submissions[d.submissions.length - 1]!.clientRequestId, state: entry.state !== "verifying" && !entry.client && p?.closed ? "closed" : entry.state,
      createdAt: d.createdAt, updatedAt: d.updatedAt, archived: d.archivedAt !== undefined, turnEndReason: p?.ending ?? null, ...(p?.stopCause ? { stop: stopOf(d, p.stopCause) } : {}), ...(entry.near ? { near: entry.near } : {}), ...(cleanupOf(entry).length ? { cleanup: cleanupOf(entry) } : {}), ...(unread ? { error: entry.error, ...(d.handed ? { handed: { kind: d.handed } } : {}) } : { ...verificationNotice(entry, p?.storeHeadEventHash),
        completion: completionForTask(p, execution, validation, !!d.validation, running || d.pendingTurn || entry.state === "failed"), plans: p?.plans ?? [], usage: p?.usage, ...(p ? { memory: { ...p.memory, size: p.memory.size ?? recordedSize(d) } } : {}), ...(p?.kept && !d.pendingTurn ? { kept: p.kept } : {}), ...handedView(d, p) }),
      validationSelection: d.validation ?? null, validation,
      validationOutputs: (p?.validationOutputs ?? []).filter(output => validation.checks.some(check => check.outputEventId === output.outputEventId && check.id === output.checkId)),
      // Only the original, solitary missing-pin verdict at the same authenticated head is actionable as setup.
      verification: unread ? "not-verified" : entry.verification, verificationScope: !unread && (entry.verification === "externally-anchored" || entry.verification === "anchored-prefix") ? entry.verificationScope ?? null : null, approvals: p?.approvals ?? [], approvalError: p?.approvalError ?? null,
      nextCursor: p?.nextCursor ?? 0, firstCursor: p?.firstCursor ?? 1, droppedEvents: p?.droppedEvents ?? 0,
      history, resumeBlockedReason, runtimeStopsAt: entry.client ? runtimeEnd(entry) - SWEEP_MS : null, recovery: recovery ? { eligible: recovery.eligible, state: recovery.state, message: recovery.message } : null,
      canResume: !d.trial && !!d.sessionId && !!p && (p.history.backend === "sqlite" || recovery?.eligible === true) && !d.closed && !p.closed && !entry.client && entry.state !== "starting" && entry.state !== "verifying",
      execution, delegation: delegationView(entry), ...(entry.session?.orphanSessions === undefined ? {} : {
        orphanSessions: entry.session.orphanSessions, workspaceWarning: sessionOrphanWarning(entry.session.orphanSessions.count)! }) };
    // Released task history is reconstructed on demand, not retained for every descriptor in memory.
    if (!entry.client && !retainProjection) { entry.projection = undefined; entry.projectionAt = 0; }
    return result;
  }
  async function configuration(actor: NativeTaskActor): Promise<NativeTaskConfiguration> {
    assertActor(actor);
    const tools = loadVerifiedToolsConfigSnapshot(workspace);
    let supportedTools: ReturnType<typeof offeredTools> = [];
    let toolBlockers: readonly string[] = [];
    let ready = false, folder = {};
    try {
      const readiness = checkToolsetReadiness(workspace, { snapshot: tools, ...(shellOptIn ? { unconfinedShell: shellOptIn } : {}) });
      supportedTools = offeredTools(tools, readiness.shell).filter(shownInChat);
      const unmet = workspaceToolBlockers(workspace, readiness.blockers);
      toolBlockers = !supportedTools.length && !unmet.blockers.length ? ["None of the signed tools can run in this Studio session."] : unmet.blockers;
      ready = tools.signatureValid && toolBlockers.length === 0 && unmet.firewallTrusted;
      if (ready && !actor.demo) folder = { ...smallChangesHere(workspace, actor), ways: waysHere(workspace, actor.agentId), chatTools: namesForNewChat(workspace, { ...actor, pageChat: true }, supportedTools.map(t => t.name), selectSupportedNativeTools(tools), false), ...(asksHere(workspace, actor, selectSupportedNativeTools(tools)) ? { questions: true } : {}) };
    } catch { /* Explicitly unavailable, never initialize policies in a read. */ }
    const providers = webOptions(workspace, actor, await describeProviders(actor), ready), { through, words } = proxyHere(workspace, environment);
    return { schemaVersion: "2026-09-08", agentId: actor.agentId, demo: actor.demo, providers, limits: { ...LIMITS, ...chatTimes(workspace) }, ...chatStart(actor, workspace), ...(words === null || actor.demo ? {} : { proxy: { through, words } }),
      scope: { ready: ready && !actor.demo, digest: tools.digestSha256, approvalRequired: true, ...folder, ...plannedHere(workspace, actor.agentId),
        tools: supportedTools.map(t => ({ name: t.name, actionClass: t.actionClass,
          paths: t.allow?.paths ?? [], deniedPaths: t.deny?.paths ?? [], hosts: t.allow?.hostAllowlist ?? [], binaries: t.allow?.binariesAllowlist ?? [],
          ...(t.folders && { folders: t.folders.filter(({ agent }) => agent === actor.agentId).map(({ path }) => path) }), nativeSandbox: t.nativeSandbox ?? null })),
        message: actor.demo ? "Demo authentication permits local stub recording with no workspace tools."
          : ready ? (supportedTools.every(tool => tool.actionClass === "READ_ONLY")
            ? "Read-only tools are available. An AI cannot change files or run commands here."
            : "The signed list of tools applies. Settings, What an AI may do, says what needs a yes.")
            : toolBlockers.length ? `Workspace tools are unavailable: ${toolBlockers.join("; ")}`
              : "Workspace tools require signed tools, firewall, budgets and a WRITE_HIGH approval policy with a nonzero reviewer quorum." },
      validation: inspectNativeTaskValidation(validationConfig, actor.demo),
      boundary: "Provider access is not pre-tested. Stub records a canned local demonstration, not a model answer. Limits apply per native turn; existing signed budgets govern aggregate spending. The browser can name only tool programs that somebody here has reviewed. It cannot send commands, addresses or rights." };
  }
  /** Refuse a provider Studio does not offer, or one whose operator reference is unset; a local server is offered with none. */
  async function assertOffered(actor: NativeTaskActor, d: Pick<NativeTaskDescriptor, "provider" | "model" | "tools" | "detached">, trial?: TrialLaunch, reviewed = false): Promise<NativeTaskConfiguration> {
    requireWeb(workspace, actor, d);
    const unusable = proxyProblem(workspace, environment, d.provider);
    if (unusable) throw new NativeTaskServiceError("PROXY_UNUSABLE", 409, unusable);
    const config = await configuration(actor);
    if (d.tools === "workspace" && !config.scope.ready) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, config.scope.message);
    const offered = config.providers.find(p => p.id === d.provider);
    if (trial) assertUsualPlace(offered); else assertPersonal(actor, d);
    if (!trial && d.provider === "ondevice" && offered?.models?.[0]?.id !== d.model)
      throw new NativeTaskServiceError("MODEL_REQUIRED", 400, "Select the small AI installed on this Mac.");
    if (!trial && !offered && d.provider === "chatgpt") throw new NativeTaskServiceError("CHATGPT_SIGN_IN", 409, "Sign in to ChatGPT again.");
    if (!reviewed && (offered === undefined || (offered.credential?.configured === false && !trial?.secret))) throw await keyRefusal({ provider: d.provider, agentId: actor.agentId });
    return config;
  }
  async function prepare(actor: NativeTaskActor, entry: Entry, mode: "new" | "resume" | CopyMode, input?: PreparedNativeTaskInput, trial?: TrialLaunch): Promise<void> {
    const resume = mode === "resume", d = entry.descriptor;
    assertToolPin(d);
    const config = await assertOffered(actor, d, trial, !!trial && isPersonOnlyProvider(d.provider) && mode === "new");
    checkStart(entry);
    const previousLeases = taskLeaseIds(entry);
    // The lifetime clock starts no later than the lease, so the sweeper stops the runtime before the lease expires.
    entry.runtimeStartedAt = Date.now(); entry.times = chatTimes(workspace);
    // P2-37: the agent's signed prompt pack and A4 context plugin; an unverified one refuses here in a regulated workspace.
    if (trial && (d.trial?.practice || d.trial?.checksDigest)) {
      const { reserveTrialCheck } = await import("./nativeReplyCheck.js");
      checkStart(entry);
      await reserveTrialCheck(workspace, d, operatorTrust(), trial, entry.startupAbort.signal);
    }
    checkStart(entry);
    const agentContext = trial ? trialContext(workspace, d.agentId, d.provider, d.trial?.practice)
      : loadNativeTaskContext({ workspace, agentId: d.agentId, provider: d.provider, regulated: !!d.detached || regulatedLeaseProfile(workspace).regulated });
    if (trial && (!("contextDigest" in agentContext) || agentContext.contextDigest !== trial.binding.contextDigest))
      throw new NativeTaskServiceError("REVIEW_CHANGED", 409, "The instructions changed before startup. Review the example again.");
    const childEnv = childEnvironment(d.provider, d.agentId, d.mcp), credential = placeForStart(workspace, entry);
    const secret = trial?.secret ?? await personalLaunch(actor, entry);
    checkStart(entry);
    if (secret && credential) childEnv[credential] = secret;
    assertFolderTrustedForRuntime(workspace, childEnv);
    assertNativeStorageAdmission(workspace);
    assertToolPin(d);
    trial?.assertCurrent?.();
    await takePlace(entry, typeof mode === "object" ? mode.replaces : undefined);
    checkStart(entry);
    const lease = runtimeLease(entry, config.scope);
    // This provisional ID is recoverable before the child can receive a token. The old writer
    // stays current until the session is ours. A competing Studio cannot create its own lease.
    if (lease) persist(entry, { retiringLeaseIds: [lease.payload.leaseId] });
    entry.client = await AMCNativeClient.start(bindTaskWaitCheck(bindStudioTurn(bindStudioSteeringLaunch(chatProgram({ workspace, command, task: d, way: entry.wayRunning = wayNow(entry), environment: childEnv,
      systemPrompt: withSetupWords(workspace, d, agentContext.systemPrompt), leaseToken: lease?.token, unconfinedShell, monthUsd: chatMonthStop(workspace, d), validationConfig, credentialsHome: amcHome, credentialsFile: file,
      timeoutMs: REQUEST_TIMEOUT_MS, startupSignal: entry.startupAbort.signal }), d.taskId),
      { turnTimeoutMs: d.trial ? REQUEST_TIMEOUT_MS : entry.times.turnTimeoutMs, ...(typeof mode === "object" && mode.words ? { forkWords: mode.words } : {}),
        ...(d.trial || d.detached ? {} : { onLiveText: notice => { if (notice.sessionId === entry.descriptor.sessionId) entry.live.take(notice); },
          cancelOnWorkLimit: () => {
            if (!entry.turn || entry.state !== "running") return;
            entry.state = "cancel-requested";
            entry.turn.cancel();
            entry.error = answerStopWords(entry.times);
          } }) }), () => ({ workspace, ...entry.descriptor }), id => approvals.raised(d, id)));
    checkStart(entry);
    if (input) assertNativeTaskInputCapability(entry.client.capabilities, input);
    // Once the writer is opening, wait for its handle. Closing its pipe here could seal a resumable chat.
    try { entry.session = resume ? await entry.client.resumeSession(d.sessionId!, { withoutHistory: true }) : typeof mode === "object" ? await entry.client.forkSession(mode.forkFrom, mode.whole) : await entry.client.newSession(); }
    catch (error) { throw serverNeeded(d.mcp, error) ?? nativeUpdateStartupRefusal(error); }
    checkStart(entry);
    entry.mcpOut = d.mcp && await serversLeftOut(entry.client, entry.session.sessionId, d.mcp); entry.rulesOut = "skipped" in agentContext && agentContext.skipped.some((what) => what.includes("context plugin"));
    checkStart(entry);
    // Only the successful writer may replace the lease. Sign the outstanding IDs with its new
    // lease so a restart can finish revocation even if the revocation store is unavailable now.
    if (!resume || lease) persist(entry, { ...(resume ? {} : { sessionId: entry.session.sessionId }),
      ...(lease ? { leaseId: lease.payload.leaseId, retiringLeaseIds: previousLeases } : {}) });
    revokeSuperseded(previousLeases);
    if (entry.descriptor.retiringLeaseIds) persist(entry, { retiringLeaseIds: [] });
    checkStart(entry);
    entry.state = "idle"; entry.error = null; uncleanOf(entry).clear(); entry.touchedAt = Date.now(); entry.projectionAt = 0;
  }
  /** `why`: the stop in words, from what was withdrawn, kept as the task's error once the turn settles (a lifetime stop). */
  async function stop(entry: Entry, why?: (withdrawal: Withdrawal) => string): Promise<void> {
    if (entry.finishing) return entry.finishing;
    uncleanOf(entry).clear(); if (entry.preparation) entry.error = null;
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
      } catch { entry.state = "failed"; entry.error = "The native writer did not release cleanly. Inspect signed evidence before attempting recovery."; uncleanOf(entry).set("writer", entry.error); }
      finally { try { await entry.client?.close(); entry.processCleanupConfirmed = true; } catch { entry.state = "failed"; entry.error = "Native process cleanup did not complete cleanly."; uncleanOf(entry).set("process", entry.error); }
        finally { retireLease(entry); entry.client = undefined; entry.session = undefined; entry.turn = undefined; entry.finishing = undefined; entry.projectionAt = 0;
          if (why !== undefined) entry.error = stopOutcomeWords({ workspace, ...entry.descriptor }, entry.withdrawal, entry.state === "failed" ? entry.error : null, why); } }
    })();
    return entry.finishing;
  }
  async function dispatch(entry: Entry, input: PreparedNativeTaskInput, assertCurrent?: () => void): Promise<void> {
    if (!entry.session) throw new NativeTaskServiceError("NOT_ACTIVE", 409, "This chat is not running, so your message was not sent. Send it again.");
    const prior = entry.state, session = entry.session, revision = entry.descriptor.revision;
    entry.state = "running"; // holds off another admission while the history settles
    const fresh = await settledRefresh(entry);
    // Compare-and-set: dispatch only if nothing released, cancelled or replaced this task while its history settled.
    if (entry.finishing || entry.startupCancelled || shuttingDown || entry.state !== "running" || entry.session !== session
      || entry.descriptor.revision !== revision) {
      throw new NativeTaskServiceError("TASK_CHANGED", 409, "The chat stopped or changed while AMC checked its record. Your message was not sent. Open the chat again.");
    }
    if (!fresh || !entry.projection) {
      entry.state = prior;
      throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, entry.changedSince === undefined
        ? "The native session did not authenticate before dispatch. No provider request was submitted." : `${UNSETTLED} No provider request was submitted.`);
    }
    // History may have taken seconds to settle. Recheck the A4 head, hold, identity and context after that await.
    assertCurrent?.();
    if (entry.descriptor.detached) supervisor.beforeSend(entry.descriptor);
    entry.silence = entry.near = undefined;
    entry.writerAtDispatch = entry.projection.writer;
    entry.exitedWriter = undefined;
    const precedingEndingId = entry.projection.endingId;
    entry.validationPriorTurn = entry.projection.validation.turn;
    entry.state = "running"; entry.error = null; entry.verification = "not-verified"; entry.touchedAt = Date.now(); entry.withdrawal = undefined;
    entry.live.begin(revision);
    try { entry.turn = dispatchNativeTaskInput(entry.session, input); }
    catch { entry.state = "failed"; entry.error = "Prompt submission was not confirmed. It was not automatically retried."; void stop(entry); entry.live.end(false); return; }
    const turn = entry.turn;
    entry.work = (async () => {
      try {
        // The turn result is the runtime's completion signal; judge it only from a read taken while the store holds still.
        await turn.result;
        if (!await settledRefresh(entry) && entry.changedSince !== undefined) throw new NativeTaskServiceError("EVIDENCE_UNSETTLED", 409, UNSETTLED);
        // The outcome comes from that one authenticated snapshot, and is recorded only through the descriptor's
        // compare-and-set on the revision it was decided for (persist throws TASK_CHANGED otherwise).
        const snapshot = entry.projection, reason = snapshot?.ending;
        // A limit that was passed before took the question back, so no answer began. The page offers the ways on.
        if (snapshot?.endingId === precedingEndingId && snapshot?.stopCause) { entry.state = "idle"; entry.error = null; persist(entry, { pendingTurn: false }); return; }
        if (!snapshot || !reason || snapshot.endingId === precedingEndingId) throw new Error("No new authenticated turn ending");
        if (entry.descriptor.revision !== revision) throw new NativeTaskServiceError("TASK_CHANGED", 409, "The task changed while its turn settled; no outcome was recorded from it.");
        entry.near = nearLimit(workspace, entry.descriptor, snapshot.spentUsd);
        const failure = reason === "error" ? lastAiFailure(workspace, entry, precedingEndingId, revision) : null;
        const stopped = entry.state === "cancel-requested" && reason === "cancelled" ? entry.error : null;
        Object.assign(entry, endedTurnState({ workspace, ...entry.descriptor }, reason));
        if (stopped) entry.error = stopped;
        const handed = handedKind(snapshot.handed);
        persist(entry, { pendingTurn: false, ...(handed ? { handed } : {}), ...(failure ? { lastFailure: { ...failure, ...entry.withdrawal } } : {}) });
        if (handed) options.onApproval?.("CHAT_WAITS", entry.descriptor.agentId);
        if (failure) entry.error = entry.silence ?? keptFailureWords(entry.descriptor, workspace);
      } catch (error) {
        entry.state = "failed";
        // Review M1-4: every failed turn (a crash, a protocol failure, a refusal, a forced close) withdraws from a fresh read.
        const { failure: known, ...outcome } = failedTurnOutcome({ workspace, ...entry.descriptor }, error, revision);
        const failure = known && known.kind !== "budget" && known.kind !== "residency" ? known : lastAiFailure(workspace, entry, precedingEndingId, revision) ?? known;
        Object.assign(entry, outcome);
        // Kept on the descriptor so a restarted Studio says the same; if the task changed meanwhile (TASK_CHANGED), in memory only.
        if (failure) try { persist(entry, { lastFailure: { ...failure, ...outcome.withdrawal } }); entry.error = entry.silence ?? keptFailureWords(entry.descriptor, workspace); } catch (kept) {
          if (!(kept instanceof NativeTaskServiceError && kept.code === "NATIVE_TASK_CHANGED")) entry.error += " These words could not be kept for after a Studio restart."; }
      }
      finally {
        approvals.settled(entry.descriptor);
        entry.turn = undefined; entry.touchedAt = Date.now(); entry.projectionAt = 0;
        if (!entry.descriptor.trial && entry.descriptor.provider === "chatgpt" && entry.state === "failed" && !entry.finishing) queueMicrotask(() => { void stop(entry); });
        // A one-use connection has no follow-up. Seal even if the owner's browser closed during inference.
        try {
          if (entry.descriptor.trial && entry.client && !entry.finishing && !shuttingDown) await verifyEntry(entry);
        } catch {
          entry.state = "failed"; entry.error = "Could not close and verify this example. Check the recorded task.";
        } finally { if (entry.descriptor.trial?.checksDigest) entry.startupAbort.abort(); entry.work = undefined; entry.live.end(entry.state === "idle"); }
      }
    })();
  }
  const { startAgain, wake } = nativeTaskWake({ workspace, capacity, settledRefresh, persist, stop, control,
    timeLeft: entry => entry.runtimeStartedAt + entry.times.lifetimeMs - SWEEP_MS - Date.now(), prepare: (actor, entry) => prepare(actor, entry, "resume") }), rest = nativeTaskRest(stop);
  const sweep = setInterval(() => {
    // One sweep early on lifetime, so a runtime never outlives its lease (minted with the full lifetime).
    for (const entry of entries.values()) if (entry.client && !entry.finishing) if (Date.now() >= runtimeEnd(entry) - SWEEP_MS) void stop(entry, entry.turn ? entry.planStopsAt ? planPassStopWords : lifetimeStopWords(entry.times) : undefined);
      else if (!entry.turn && entry.state !== "running" && Date.now() - entry.touchedAt >= LIMITS.idleTimeoutMs) void rest(entry);
  }, SWEEP_MS).unref();
  const service: InternalTaskService = {
    async trialManifest(actor, taskId, sessionId, projectId) {
      const { signedTrial } = await import("./nativeTrialManifest.js");
      const entry = owned(actor, taskId), prior = entry.descriptor;
      // A second writer can outlast both automatic close reads. Only recover the
      // same owner's matching, finished trial. Never resume the runtime or send another prompt.
      if (prior.trial?.projectId === projectId && prior.sessionId === sessionId && !prior.closed && !entry.work && !entry.finishing && !entry.client) {
        try {
          if (await observedTrialClose(entry) && owned(actor, taskId).descriptor === prior) persist(entry, { closed: true });
        } finally {
          // As in view(), the next owner read must authenticate again, even within 250 ms.
          entry.projection = undefined;
          entry.projectionAt = 0;
        }
      }
      return signedTrial(workspace, owned(actor, taskId).descriptor, sessionId, projectId, operatorTrust());
    },
    shellOptIn: shellOptIn ?? null,
    configuration,
    chatAi: ai => chatAi(ai, {}),
    openKeyStore, removeChatKey, describeKeys, endPlanChats: id => endPlanChats(entries.values(), id, stop),
    list(actor, includeArchived = false) {
      assertActor(actor);
      const mine = descriptors.list(includeArchived).filter(d => visible(actor, d)).map(d => remember(d));
      names.lookForList(mine);
      return mine.map(entry => view(entry, false, true)).sort((a, b) => b.createdAt - a.createdAt);
    },
    async start(actor, input, trial, source) {
      assertActor(actor);
      assertNativeTaskData(input, NATIVE_MESSAGE_BYTES);
      const parsed = nativeTaskStartSchema.safeParse(input);
      if (!parsed.success) throw wordsRefusal(parsed.error) ?? new NativeTaskServiceError("INPUT_INVALID", 400, "AMC did not understand this request. Load the page again.");
      input = parsed.data; // Own every check ID and original ordered input before asynchronous startup.
      if (input.agentId !== actor.agentId) throw new NativeTaskServiceError("SCOPE_REFUSED", 403, "You cannot use this agent. Choose another one.");
      assertChosenAi(actor, input, !!trial);
      if ((input.tools === "workspace") !== (input.toolsDigest !== undefined)) throw new NativeTaskServiceError("SCOPE_PIN_REQUIRED", 400, "Check which tools this chat can use, then try again.");
      if (!trial) assertPersonal(actor, input);
      if (!trial && !input.detached && !descriptors.read(nativeTaskId(actor.principalId, input.clientRequestId))) assertMonth(workspace, browserPerson(actor.principalId), input.provider);
      if (input.detached) supervisor.assertAdmission(actor, input, !!trial, !!source?.scheduleId && !source.workflow?.permit);
      if (trial) validateTrial(actor, input, trial);
      if (input.mcp && (!actor.pageChat || actor.demo || actor.thisComputer || trial || input.detached || input.tools !== "workspace")) throw new NativeTaskServiceError("MCP_WATCHED", 403, ONLY_WATCHED);
      const taskId = nativeTaskId(actor.principalId, input.clientRequestId), bodyHash = taskBodyHash(input);
      let preparedInput: PreparedNativeTaskInput | undefined;
      let admitted = false;
      const d = descriptors.lock(() => {
        assertUniqueSubmission(actor, taskId, input.clientRequestId);
        const existing = descriptors.read(taskId);
        if (existing) { assertOwner(actor, existing); if (existing.submissions[0]!.bodyHash !== bodyHash || existing.trial?.reviewDigest !== trial?.binding.reviewDigest) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "AMC already used this request for another chat. Load the page again."); return existing; }
        const setup = startWithSetup(workspace, actor, input);
        if (setup) input = setup.input;
        const mode = !trial && !source && !input.detached && input.tools === "workspace" ? { ...folderChatMode(workspace, actor), ...setup?.record } : source?.scheduleId && input.tools === "workspace" ? planMode : {};
        assertWay(workspace, input.way, { ...input, ...mode }); assertSmallChanges(workspace, actor, input.smallChanges); assertFolderCopy(workspace, input, !!trial || actor.demo);
        // An exact lost-ack retry returns its signed admission even if current attachment policy changed. Only genuinely new work is re-admitted.
        requireWeb(workspace, actor, input);
        preparedInput = prepareNativeTaskInput(input, input.provider);
        assertQueuedInputWithinCap(preparedInput, queuedInputCap());
        const needed = assertNativeTaskValidationPin(validationConfig, input.validation);
        // An exact retry above keeps its original signed descriptor. Only new admissions pin
        // the names behind an ordinary workspace request, under the digest the caller saw.
        let admittedNames: string[] | undefined;
        if (input.tools === "workspace" || input.validation) {
          const tools = loadVerifiedToolsConfigSnapshot(workspace);
          const available = namesInPlan(workspace, actor.agentId, offeredTools(tools).map(tool => tool.name));
          const pinned = tools.signatureValid && !!input.toolsDigest && (tools.digestSha256 === input.toolsDigest || (!!source?.scheduleId && listFits(workspace, input.toolsDigest, tools)));
          const forChat = namesForNewChat(workspace, actor, available, selectSupportedNativeTools(tools), !!input.detached, !!source?.scheduleId);
          if (input.toolNames && (!pinned || input.toolNames.some(name => !available.includes(name) && !forChat.includes(name))))
            throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Choose them again.");
          if (input.validation && (actor.demo || input.tools !== "workspace" || !pinned
            || !needed?.every(name => (!input.toolNames || input.toolNames.includes(name)) && available.includes(name))))
            throw new NativeTaskServiceError("VALIDATION_SCOPE_REQUIRED", 403, "Public checks need signed permission for each requested tool and an authenticated operator. Selecting a check creates no grant.");
          if (!pinned) throw new NativeTaskServiceError("SCOPE_CHANGED", 409, "The tools have changed. Check them again before you start this chat.");
          if (!available.length || (!input.toolNames && !forChat.length)) throw new NativeTaskServiceError("TOOLS_NOT_READY", 409, noTools(workspace, actor.agentId));
          admittedNames = namesInCopy(input.folderCopy, input.toolNames ? [...new Set([...input.toolNames.filter(name => trial || shownInChat({ name })), ...(input.mcp ? ["tool_search"] : [])])] : forChat); // without the search the AI could not find a tool of a program
        }
        if (input.mcp) assertNoPlan(workspace, actor.agentId); const mcp = input.mcp && serversForChat(workspace, input.mcp, amcHome);
        assertNativeStorageAdmission(workspace); capacity(1, true);
        const tasks = descriptors.list();
        if (trial?.binding.approvedPlan && tasks.some(task => task.pendingTurn && !task.closed &&
          task.trial?.approvedPlan && task.trial.projectId === trial.binding.projectId))
          throw new NativeTaskServiceError("APPROVED_EXAMPLE_BUSY", 409, "This project is already running an example. Wait for it to finish.");
        descriptors.assertRoom(1, tasks.length);
        const slow = input.fast ? whyNotFast(input.provider, input.model ?? "", workspace, actor.agentId) : null;
        if (slow !== null) throw new NativeTaskServiceError("FAST_UNAVAILABLE", 409, slow);
        const ai = { provider: input.provider, model: input.model ?? null, tools: input.tools, background: input.detached === true, agentId: actor.agentId };
        const chosen = actor.pageChat ? checkedPrivate(workspace, actor.principalId, ai, settingsForChat(actor.principalId, chatAi(ai, { trial, toolNames: input.toolNames, detached: input.detached }), input.settings)) : {};
        const now = Date.now();
        const descriptor: NativeTaskDescriptor = { kind: "amc/studio-native-task/v1", taskId, principalId: actor.principalId, agentId: actor.agentId,
          demo: actor.demo, sessionId: null, provider: input.provider, model: input.model ?? null, tools: input.tools, toolsDigest: input.toolsDigest ?? null,
          ...mode, ...setup?.record,
          ...(admittedNames ? { toolNames: admittedNames } : {}), ...(input.folderCopy ? { folderCopy: input.folderCopy } : {}), ...(mcp ? { mcp } : {}),
          ...chosen, ...(input.fast ? { fast: true as const } : {}),
          ...(trial?.dispatchSession ? { dispatchSession: { ...trial.dispatchSession } } : {}),
          ...(trial ? { trial: { ...trial.binding } } : {}), ...(input.detached ? { detached: true } : {}), ...(input.way ? { way: input.way } : {}), ...(input.way === "plan" && input.wayBefore ? { wayBefore: input.wayBefore } : {}),
          ...(parsed.data.validation ? { validation: { configSha256: parsed.data.validation.configSha256, checkIds: [...parsed.data.validation.checkIds] } } : {}),
          maxSteps: input.maxSteps ?? chosenSteps(chosen.settings) ?? (actor.pageChat ? LIMITS.steps : CAREFUL_STEPS), maxTokens: input.provider === "ondevice" ? 1024 : input.maxTokens ?? chatMaxTokens(input.provider, input.model ?? null, { effort: chosen.settings?.["chat.effort"], length: chosen.settings?.["chat.max-tokens"], workspace, agentId: actor.agentId }),
          createdAt: now, updatedAt: now, revision: 1, pendingTurn: true, closed: false,
          submissions: [{ clientRequestId: input.clientRequestId, bodyHash, revision: 1 }] };
        if (input.detached) supervisor.accept(actor.principalId, input, source);
        descriptors.write(descriptor);
        if (input.detached) supervisor.published(taskId);
        admitted = true; return descriptor;
      });
      const entry = remember(d);
      if (!admitted || d.detached) return view(entry);
      try { await startProgram(entry, () => prepare(actor, entry, "new", preparedInput!, trial));
        if (shuttingDown || entry.finishing || entry.startupCancelled) throw new Error("Studio is stopping"); if (input.smallChanges) await letSmallChangesRun(workspace, actor, entry.descriptor); await dispatch(entry, preparedInput!, trial?.assertCurrent); }
      catch (error) {
        if (entry.startupCancelled) { await entry.finishing; return view(entry); }
        entry.error = error instanceof NativeTaskServiceError ? error.message : "AMC could not start this chat. Check your settings and try again.";
        entry.admissionRefused = error instanceof NativeTaskServiceError && !entry.descriptor.sessionId; await stop(entry); entry.state = "failed";
        // Dispatch handles uncertain submissions separately. Here startup stopped before a turn was submitted.
        if (entry.descriptor.trial?.approvedPlan && entry.processCleanupConfirmed && entry.descriptor.pendingTurn)
          persist(entry, { pendingTurn: false });
      }
      return view(entry);
    },
    poll(actor, taskId, cursor = 0) {
      // A cursor is a position reference only. Re-authenticate the descriptor's owner for every page/reconnect.
      const entry = owned(actor, taskId);
      if (typeof cursor === "object" && cursor !== null && !Array.isArray(cursor)) {
        if (cursor.before !== undefined) {
          const task = view(entry), at = cursor.before;
          if (!Number.isSafeInteger(at) || at < 1 || at > task.nextCursor + 1) throw new NativeTaskServiceError("CURSOR_INVALID", 400, "Load the page again to see the earlier answers.");
          const parts = task.history.status === "authenticated" ? earlier(entry, at) : [];
          return { task, events: parts, truncated: (parts[0]?.cursor ?? 1) > 1 };
        }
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
              if (attempt >= PAGE_READ_ATTEMPTS) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "The task's history kept changing while it was read. No partial event page was returned; read it again.");
            }
          }
          const { updates, ...page } = read;
          if (task.history.status !== "authenticated") throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, entry.changedSince !== undefined
            ? "The task's history kept changing while it was read. No partial event page was returned; read it again."
            : "Committed task state could not be authenticated. No partial event page was returned.");
          // A message can come in between the two reads. Its number is then read once more.
          if (updates.some(item => item.update.sessionUpdate === "user_message_chunk" && !entry.projection?.messages.has(item.eventId))) { entry.projectionAt = 0; refresh(entry); }
          const events = updates.flatMap(item => { const event = projectNativeTaskUpdate(item.update, item.seq, entry.projection?.messages.get(item.eventId), task.history.backend === "sqlite" ? item.eventId : undefined, entry.projection?.web?.get(item.eventId), entry.projection?.writers.get(item.eventId), entry.projection?.answers?.get(item.eventId), entry.projection?.skills?.get(item.eventId), workspace); return event ? [event] : []; });
          const response = { task, events, truncated: false, page };
          if (Buffer.byteLength(JSON.stringify({ ok: true, data: response }), "utf8") > LIMITS.maxEventBytes) {
            throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "Native task state exceeds the page response bound. No partial event page or shortened task state was returned.");
          }
          return response;
        } catch (error) {
          if (error instanceof NativeTaskServiceError) throw error;
          if (error instanceof SessionHistoryRefused && error.code === "INVALID_INPUT") throw new NativeTaskServiceError("CURSOR_INVALID", 400,
            "The native history page selection is invalid. Refresh from the original task before reconnecting.");
          throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "Committed task evidence or its cursor could not be authenticated. No partial event page was returned.");
        } finally { if (!entry.client) { entry.projection = undefined; entry.projectionAt = 0; } }
      }
      if (!Number.isSafeInteger(cursor) || (cursor as number) < 0) throw new NativeTaskServiceError("CURSOR_INVALID", 400, "Choose a nonnegative event cursor.");
      const task = view(entry, true);
      if (task.history.status !== "unavailable" && (cursor as number) > task.nextCursor) throw new NativeTaskServiceError("CURSOR_AHEAD", 409, "The event cursor is ahead of authenticated history. Refresh from cursor zero.");
      const events = entry.projection?.events.filter(e => e.cursor > (cursor as number)) ?? [];
      if (!entry.client) { entry.projection = undefined; entry.projectionAt = 0; }
      return { task, events, truncated: task.history.status === "unavailable" || task.droppedEvents > 0 || (cursor as number) + 1 < task.firstCursor };
    },
    live(actor, taskId, reader) { return openLive(actor, owned(actor, taskId), reader); },
    title(actor, taskId, input) { const entry = owned(actor, taskId); names.give(entry, input); return view(entry); },
    async turn(actor, taskId, input) {
      const entry = owned(actor, taskId);
      assertContinuable(entry.descriptor);
      assertPersonal(actor, entry.descriptor);
      requireWeb(workspace, actor, entry.descriptor);
      assertNativeTaskData(input, NATIVE_MESSAGE_BYTES);
      const parsed = nativeTaskTurnSchema.safeParse(input);
      if (!parsed.success) throw wordsRefusal(parsed.error) ?? new NativeTaskServiceError("INPUT_INVALID", 400, "AMC did not understand this message. Load the page again.");
      input = parsed.data;
      const bodyHash = taskBodyHash(input);
      const sent = (d: NativeTaskDescriptor) => d.submissions.find(s => s.clientRequestId === input.clientRequestId);
      if (!sent(entry.descriptor)) assertNotPaused(entry.descriptor, input.byItself);
      if (entry.descriptor.provider === "chatgpt" && (!await actor.plan?.signedIn() || entry.client && Date.now() >= runtimeEnd(entry))) // a program that starts now gets a pass of its own
        throw new NativeTaskServiceError("CHATGPT_SIGN_IN", 409, "Open this chat again to check your ChatGPT sign-in.");
      let preparedInput: PreparedNativeTaskInput | undefined;
      let admitted = false, message: number | null = null;
      if (!sent(entry.descriptor)) { // An exact retry of an admitted message starts nothing.
        assertNextMessage(entry, entry.descriptor, input.expectedRevision, input.byItself); assertWay(workspace, input.way, entry.descriptor); assertFolderCopy(workspace, entry.descriptor);
        assertUniqueSubmission(actor, taskId, input.clientRequestId);
        assertToolPin(entry.descriptor);
        preparedInput = prepareNativeTaskInput(input, entry.descriptor.provider);
        assertQueuedInputWithinCap(preparedInput, queuedInputCap());
        refresh(entry); assertNoStop(entry.descriptor, entry.projection?.stopCause); message = entry.projection ? 1 + Math.max(0, ...[...entry.projection.messages.values()].map(Number)) : null;
        assertChatMonth(workspace, entry.descriptor);
        // The program holds the price that it began with. The month may have more now.
        if (entry.client && entry.projection?.stopCause?.condition === "max-cost-usd") await stop(entry);
        const signal = await wake(actor, entry, input.way, input.byItself);
        checkStart(entry, signal);
      }
      descriptors.lock(() => {
        const d = descriptors.read(taskId)!;
        assertUniqueSubmission(actor, taskId, input.clientRequestId);
        const prior = sent(d);
        if (prior) { if (prior.bodyHash !== bodyHash) throw new NativeTaskServiceError("REQUEST_CONFLICT", 409, "AMC already received a different message. Open the chat again."); return; }
        assertNextMessage(entry, d, input.expectedRevision, input.byItself); // other work can have come first while the chat was starting
        if (shuttingDown || !entry.client || !entry.session || entry.turn || entry.finishing || entry.state !== "idle" || entry.wayRunning !== (input.way ?? "usual"))
          throw new NativeTaskServiceError("NOT_ACTIVE", 409, "This chat was stopped before your message was sent. Send it again.");
        assertToolPin(d);
        assertNativeTaskInputCapability(entry.client.capabilities, preparedInput!);
        if (input.byItself) recordWentByItself(workspace, d, message, input.clientRequestId);
        entry.descriptor = { ...withWay(withByItself(withPause(d, false), message, input.byItself === true), input.way, input.wayBefore), revision: d.revision + 1, pendingTurn: true, updatedAt: Date.now(),
          submissions: withSubmission(d.submissions, { clientRequestId: input.clientRequestId, bodyHash, revision: d.revision + 1 }) };
        descriptors.write(entry.descriptor); admitted = true;
      });
      if (admitted) await dispatch(entry, preparedInput!);
      return view(entry);
    },
    async steer(actor, taskId, { expectedRevision, text }) {
      const entry = control(actor, taskId, expectedRevision); assertPersonal(actor, entry.descriptor);
      assertContinuable(entry.descriptor);
      if (entry.state !== "running" || !entry.turn) return { status: "not-consumed", turn: null, reason: "The AI has stopped writing. Send a new message." };
      const answer = entry.turn.steer(text).catch((error: unknown) => {
        if (error instanceof AMCNativeRefusedError) throw new NativeTaskServiceError("STEERING_REFUSED", 409, "The AI could not take this instruction. Send it as a new message.");
        throw error;
      });
      return answerSteerWithin(answer);
    },
    async background(actor, taskId, stop) {
      const { client, session, state, descriptor, background } = owned(actor, taskId); assertPersonal(actor, descriptor);
      return client && session && (state === "idle" || state === "running") ? chatBackground(client, session.sessionId, stop) : background ? { ...background, stopped: false } : null;
    },
    async stopHelper(actor, taskId, expectedRevision, helperId) {
      const { client, session, turn, descriptor } = control(actor, taskId, expectedRevision); assertPersonal(actor, descriptor);
      return client && session && turn ? stopChatHelper(client, session.sessionId, helperId) : "finished";
    },
    cancel(actor, taskId, expectedRevision) { const entry = control(actor, taskId, expectedRevision);
      const d = entry.descriptor;
      if (pendingExampleStart(d)) {
        persist(entry, { pendingTurn: false }); // Also checks that no session was attached since control().
        entry.error = restingError(entry.descriptor, workspace);
      }
      if (entry.preparation || entry.state === "starting" || (entry.state === "running" && !entry.turn)) { entry.startupCancelled = true; void stop(entry); }
      else if (entry.turn) { entry.state = "cancel-requested"; if (entry.descriptor.trial?.checksDigest) entry.startupAbort.abort(); entry.turn.cancel(); }
      return view(entry); },
    async release(actor, taskId, expectedRevision, intent) { const entry = control(actor, taskId, expectedRevision);
      assertContinuable(entry.descriptor);
      if (intent === "end-permission" && !pendingRetirement(entry))
        throw new NativeTaskServiceError("TASK_CHANGED", 409, "This task changed. Refresh before ending a permission. This request did not stop a session.");
      if (entry.state === "verifying") throw new NativeTaskServiceError("OPERATION_BUSY", 409, "Wait for native verification to finish.");
      if (pendingRetirement(entry)) {
        endProvisionalLease(entry, () => persist(entry, { retiringLeaseIds: [] }));
        entry.error = restingError(entry.descriptor, workspace);
        return view(entry);
      }
      try { if (intent === "pause") markPause(descriptors, entry, true); } finally { await stop(entry); } return view(entry); },
    async goPast(actor, taskId, { expectedRevision, how }) {
      const entry = control(actor, taskId, expectedRevision);
      assertPersonal(actor, entry.descriptor); assertContinuable(entry.descriptor);
      if (entry.turn || entry.work || entry.preparation || entry.finishing || entry.state === "verifying") throw new NativeTaskServiceError("TURN_BUSY", 409, "The AI is still writing. Wait, or stop it first.");
      if (!await settledRefresh(entry) || !entry.projection) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not check the record of this chat, so it did not change the limit. Try again in a moment.");
      const next = goPast(entry.descriptor, entry.projection.stopCause, how);
      if (entry.client) await stop(entry); // the program of the chat holds the number that it began with
      persist(entry, next); entry.error = restingError(entry.descriptor, workspace);
      return view(entry);
    },
    async shorten(actor, taskId, { expectedRevision, message }) {
      const entry = control(actor, taskId, expectedRevision), stillWriting = () => { throw new NativeTaskServiceError("TURN_BUSY", 409, "The AI is still writing. Wait, or stop it first."); };
      assertPersonal(actor, entry.descriptor); assertContinuable(entry.descriptor);
      if (entry.turn || entry.work || entry.preparation || entry.finishing || entry.state === "verifying") stillWriting();
      if (!entry.descriptor.sessionId || entry.descriptor.closed) throw new NativeTaskServiceError("NOT_RESUMABLE", 409, "This chat is closed, so it cannot be shortened. Start a new chat to go on.");
      if (!await settledRefresh(entry) || !entry.projection) throw new NativeTaskServiceError("EVIDENCE_UNAVAILABLE", 409, "AMC could not check the record of this chat, so it did not shorten it. Try again in a moment.");
      if (assertShortForm(entry.projection, message)) return view(entry);
      if (entry.turn || entry.work || entry.preparation) stillWriting();
      if (entry.client) await stop(entry);
      if (entry.descriptor.revision !== expectedRevision || inUse(entry) || entry.finishing) throw new NativeTaskServiceError("CHAT_WENT_ON", 409, "The chat went on. Shorten it again.");
      placeShortForm(workspace, entry.descriptor.sessionId, entry.projection, message, operatorTrust());
      entry.projectionAt = 0;
      return view(entry);
    },
    async resume(actor, taskId, expectedRevision, byItself) {
      const entry = control(actor, taskId, expectedRevision); assertPersonal(actor, entry.descriptor);
      assertContinuable(entry.descriptor); assertNotPaused(entry.descriptor, byItself);
      requireWeb(workspace, actor, entry.descriptor);
      if (entry.preparation || entry.state !== "idle" || !entry.client) await startAgain(actor, entry);
      if (byItself) assertNotPaused(control(actor, taskId, expectedRevision).descriptor, true);
      endPause(descriptors, entry, byItself); return view(entry);
    },
    /**
     * fork (P2-13): a new owned task whose session's signed open row names this task's verified session. It keeps the
     * parent's pinned tools digest, checks and limits (equal grants, re-checked at start), with its own runtime lease and
     * limits, and starts with nothing or with the words so far (nativeTaskFork.ts). A parent that does not verify is refused.
     */
    ...nativeTaskFork({ workspace, maxSteps: LIMITS.steps, descriptors, control, assertOwner, assertUniqueSubmission, assertOffered, assertToolPin, toolsNow, chatAi, capacity, remember, prepare, stop, endFor, carryName: names.carry, view }),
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
        revokeForArchive(entry);
        if (d.archivedAt === undefined) {
          const now = Date.now();
          const { retiringLeaseIds: _retired, ...rest } = d;
          const archived = { ...rest, closed: true, archivedAt: now, updatedAt: now };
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
      const active = [...entries.values()].filter(e => e.client || e.preparation || e.work || e.state === "starting");
      shutdown = Promise.allSettled([...active.map(entry => stop(entry)), endProgramChats(workspace)]).then(results => {
        // A crashed session stays visibly failed; successful process shutdown
        // must not pretend a signed release occurred. Conversely, an observed
        // closed child must not make Studio impossible to restart for recovery.
        if (results.some(result => result.status === "rejected") || active.some(entry => !entry.processCleanupConfirmed))
          throw new Error("Native task shutdown could not cleanly release every owned writer; inspect its signed session before recovery.");
      }).finally(() => { for (const entry of entries.values()) entry.live.close(); });
      return shutdown;
    }
  };
  const supervisor = superviseNativeTasks({ workspace, validationConfig, operatorTrust, service, descriptors, environment, assertToolPin, capacity, stop,
    active: id => entries.get(id), start: async (actor, d, input) => {
      const entry = remember(d), prompt = prepareNativeTaskInput(input, d.provider);
      assertQueuedInputWithinCap(prompt, queuedInputCap());
      entry.state = "starting";
      try {
        entry.preparation = prepare(actor, entry, d.sessionId ? "resume" : "new", prompt);
        await entry.preparation;
        await dispatch(entry, prompt);
      } catch (error) {
        await stop(entry); entry.state = "failed"; throw error;
      } finally { entry.preparation = undefined; }
    } });
  return supervisor.publicService;
}
