import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { realpathSync } from "node:fs";
import type { AgentPromptResult, AgentSession } from "../agent/agentSession.js";
import { evidenceWithOpenedMetadata } from "../ledger/encryption/ledgerCipher.js";
import { beginSignatureChecks } from "../ledger/signaturesAhead.js";
import { SessionResumeRefused } from "../session/sessionResume.js";
import { assertSecondSessionWriter, SessionStoreSingleWriterError } from "../persistence/openSessionEventStore.js";
import { amcVersion } from "../version.js";
import { createAcpConnection, type AcpConnection, type AcpSink } from "./acpConnection.js";
import { readAcpId, type AcpId } from "./acpEnvelope.js";
import { clientServerNames, clientServersSentence } from "./acpClientServers.js";
import { BUSY_AT_START, busyWords, RECORDS_BUSY } from "../ledger/recordsBusy.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { acpProtocolVersion, checkAcpShape, checkInitializedAcpShape } from "./acpSchema.js";
import { ACP_STOP_REASONS, acpStopReasonFor, stopReasonIsLossy } from "./acpStopReason.js";
import { ACP_PERMISSION_CONTRACT, type AcpApprovalRaised } from "./acpPermission.js";
import { chargeUpdateBudget, projectCommittedTail } from "./acpCommittedStream.js";
import { projectNativeValidation } from "../agent/nativeValidationProjection.js";
import { acpSupportsImageInput, assertAcpRouteContent, flattenPrompt, orderedPrompt, requiresOrderedPrompt, type AcpPromptBlock, type AcpPromptRoute } from "./acpPromptInput.js";
import { NATIVE_ORDERED_INPUT_FORMAT } from "../attachments/nativeOrderedInput.js";
import { NATIVE_AUDIO_INPUT_FORMAT } from "../attachments/nativeAudioInput.js";
import { acpSupportsAudioInput, audioPrompt } from "./acpAudioInput.js";
import { ACP_AVAILABLE_COMMANDS_CONTRACT, ACP_RUNTIME_META_KEY, ACP_THOUGHT_UPDATES_CONTRACT, acpPromptInputFormat, acpPromptClientRequestId, assertAcpPromptFields, nativeAcpCapabilities, type AcpAgentSession, type AcpApprovalRaisedHook, type AcpAvailableCommand, type AcpForkSessionFactory } from "./acpRuntimeContracts.js";
import { acpForkWords, acpWithoutHistory, prepareAcpHistory, assertAcpForkLineage } from "./acpHistoryContinuity.js";
import { readAcpSessionUpdatePage } from "./acpSessionUpdatePage.js";
import { SessionHistoryRefused } from "../session/sessionHistoryReader.js";
import { projectAcpTurnState, type AcpCommittedTurn } from "./acpSessionPageState.js";
import { executionStatusFor } from "../execution/executionStatus.js";
import { projectNativeMcpStatus } from "../mcp/nativeMcpStatus.js";
import type { TurnEndReason } from "../session/sessionTypes.js";
import { backgroundCommands } from "./acpBackground.js";
import { stopHelper } from "./acpHelperStop.js";
import type { SteeringOwner, SteeringResult } from "../agent/steering.js";
import { negotiatedPersonWaitBeatMs, personWaitBeacon } from "./acpPersonWait.js";
import { LIVE_TEXT_FORMAT } from "./acpLiveText.js";
import { putAside, type KeptChats } from "./acpSessionList.js";

/**
 * An ACP agent, over one connection (plan P7.1a).
 *
 * THE SLICE, AND WHY IT ENDS WHERE IT DOES. `initialize`, `authenticate`,
 * `session/new`, verified `session/load`, capability-gated `session/fork` and
 * `_amc/session/fork` (lineage only, P2-13), `_amc/session/release`, `session/prompt`, `session/cancel`, and outbound
 * `session/update`. Nothing else is implemented, and nothing else is STUBBED:
 * an unimplemented method answers `-32601`, which the protocol treats as a
 * legitimate answer. A stub that returned success would be the lie.
 *
 * WHAT `initialize` MUST NOT CLAIM. In ACP an absent capability is normatively
 * unsupported, so declaring less is conformant and declaring falsely is not.
 * `loadSession` is advertised only when a verified resume factory is supplied.
 * Explicit `_amc/session/release` leaves a signed ownership handoff; ordinary
 * process shutdown seals sessions, or puts them aside with `--keep-chats`
 * (./acpSessionList.ts). A sealed session cannot be resumed.
 *
 * THE ONE KNOWING NON-CONFORMANCE. Stdio MCP is the single baseline an ACP agent
 * cannot decline by omission -- `McpCapabilities` gates only `http` and `sse`.
 * Client-supplied server commands cannot replace the process-bound reviewed MCP
 * configuration. Editors send their servers with every chat, so a chat starts
 * without them and says so in three places: the signed record, `_meta` of the
 * answer, and one sentence in the chat (src/acp/acpClientServers.ts).
 *
 * AUTHORITY IS BOUND AT SPAWN, NOT PER MESSAGE. `src/wire/` requires a lease on
 * every message on the principle that a connection is not a credential. A real
 * ACP client is an editor speaking stdio and will never send one. That check is
 * therefore traded for process-spawn binding: the workspace and agent id come
 * from the launch, and a session may only be opened under that workspace. This
 * is a genuine reduction in authority checking and is recorded here rather than
 * dropped quietly -- whoever can spawn this process already has the workspace.
 */

export type { AcpApprovalRaisedHook } from "./acpRuntimeContracts.js";

function startNotices({ orphanSessions }: AgentSession, leftOut: readonly string[]) {
  const notices = { ...(orphanSessions === undefined ? {} : { orphanSessions }), ...(leftOut.length === 0 ? {} : { serversLeftOut: leftOut }) };
  return Object.keys(notices).length === 0 ? {} : { _meta: { [ACP_RUNTIME_META_KEY]: notices } };
}

/** What the launcher fixes, and a client cannot change. */
export interface AcpAgentInit {
  readonly workspace: string;
  readonly agentId: string;
  readonly write: AcpSink;
  /** Composes the model seam for each session. Supplied by the launcher. */
  readonly sessionFactory: (params: {
    readonly sessionId: string;
    readonly workspace: string;
    readonly agentId: string;
    readonly signal: AbortSignal;
    /** Wire this as the approval gate's `onRaised`; the server turns it into `session/request_permission` when negotiated. */
    readonly approvalRaised: AcpApprovalRaisedHook;
  }) => AgentSession | Promise<AgentSession>;
  /** The launcher's permission protocol (src/acp/acpPermission.ts); absent means approvals only wait in the inbox. */
  readonly onApprovalRaised?: (event: AcpApprovalRaised) => void;
  /** The slash commands a client may offer (skills only); announced after session/new, load and fork when negotiated. */
  readonly availableCommands?: () => readonly AcpAvailableCommand[];
  readonly resumeSessionFactory?: AcpAgentInit["sessionFactory"];
  /** `--keep-chats`: chats end put aside, and `session/list` names them. Absent, they end sealed. */
  readonly keptChats?: KeptChats;
  /** Must inherit authenticated context; a lineage-only factory is not a fork. */
  readonly forkSessionFactory?: AcpForkSessionFactory;
  /** `_amc/session/fork` (P2-13): a child whose signed open row names the verified parent; no inherited model context. */
  readonly lineageForkFactory?: AcpForkSessionFactory;
  /** The actual fixed native route, never a client-supplied capability claim. */
  readonly promptRoute?: AcpPromptRoute;
  /** Launcher attests that its native session factories implement promptParts. */
  readonly orderedImageInput?: boolean;
  /** Native factory attestation, in addition to exact selected route support. */
  readonly audioInput?: boolean;
  readonly nativeExecution?: { readonly tools: "none" | "workspace"; readonly signedApprovalGate: boolean; readonly reviewedMcpConfigured: boolean; readonly taskValidation?: boolean };
  /** Bound by the stdio launcher. RPC requests cannot provide either value. */
  readonly steeringOwner?: SteeringOwner;
  readonly steeringSessionAllowed?: (sessionId: string) => boolean;
  readonly trialGuard?: import("./acpTrial.js").TrialGuard;
  readonly onUnusable?: () => void;
  readonly log?: (message: string) => void;
  readonly inputBytes?: number;
}

interface PromptSlot {
  readonly requestId: AcpId;
  started: boolean;
  cancelled: boolean;
  cancelFailed: boolean;
  /** Aborted when this prompt settles, so a permission dialog raised under it never outlives it. */
  readonly ended: AbortController;
}

interface Registered {
  readonly session: AcpAgentSession;
  /** Rows emitted or deliberately withheld, never output owned by a later prompt. */
  projected: number;
  projectedHash: string | null;
  /** Only newly authenticated seal rows can update this completion reference. */
  committedTurn?: AcpCommittedTurn | null;
  updateBytes: number;
  /** A failed projection cannot be retried under a later prompt's identity. */
  projectionFailed: boolean;
  running: boolean;
  releasing: boolean;
  forking?: boolean;
  /** Identity captured before validation; an old cancel cannot target a later prompt. */
  active?: PromptSlot;
}

export interface AcpAgent {
  readonly connection: AcpConnection;
  /** Whether the client asked for the words of an answer while it is written (src/acp/acpLiveText.ts). */
  readonly liveText: boolean;
  close(): Promise<void>;
}

export function createAcpAgent(init: AcpAgentInit): AcpAgent {
  const log = (message: string): void => {
    try { init.log?.(message.replace(/[\r\n\u2028\u2029]/g, " ")); } catch { /* diagnostics cannot interrupt a cancellation */ }
  };
  const imageInput = acpSupportsImageInput(init.promptRoute);
  const orderedImageInput = imageInput && init.orderedImageInput === true;
  const audioInput = acpSupportsAudioInput(init.promptRoute) && init.audioInput === true;
  const sessions = new Map<string, Registered>();
  const cleanupPending = new Set<AgentSession>();
  let initialized = false, currentPlanUpdates = false;
  let steeringPromptIds = false, liveText = false;
  /** The client's person-wait heartbeat (amc-person-wait-v1), or null when it did not opt in: then no notice is sent. */
  let personWaitBeatMs: number | null = null;
  // Generic ACP clients get the standard set; a client that identifies itself as an AMC SDK/Studio gets each only when it opted in.
  let thoughtUpdates = false, availableCommands = false, permissionRequests = false;
  let initializing = false, closing = false;
  let closePromise: Promise<void> | undefined;
  const tasks = new Set<Promise<unknown>>();
  const shutdown = new AbortController();
  const loading = new Set<string>();

  const connection = createAcpConnection({
    write: init.write, log, ...(init.inputBytes === undefined ? {} : { inputBytes: init.inputBytes }),
    onUnusable: () => {
      if (init.onUnusable) init.onUnusable();
      else void close().catch(() => log("ACP shutdown could not seal all sessions"));
    },
    handlers: {
      request: (method, params, signal, id) => {
        const task = handleRequest(method, params, signal, id);
        tasks.add(task);
        void task.then(() => tasks.delete(task), () => tasks.delete(task));
        return task;
      },
      notification: (method, params) => handleNotification(method, params)
    }
  });

  const signatures = init.nativeExecution && beginSignatureChecks(init.workspace, true);
  return {
    connection,
    get liveText() { return liveText; },
    close
  };

  function close(): Promise<void> {
    if (closePromise) return closePromise;
    closing = true;
    shutdown.abort();
    closePromise = (async () => {
      const errors: unknown[] = [];
      for (const entry of sessions.values()) {
        if (entry.active) {
          entry.active.cancelled = true;
          if (entry.active.started) {
            try { entry.session.cancel({ kind: "disposed" }, "acp-shutdown"); } catch (error) { errors.push(error); }
          }
        }
      }
      if (tasks.size) await Promise.allSettled([...tasks]);
      for (const session of new Set([...sessions.values()].map(entry => entry.session).concat([...cleanupPending]))) {
        try { await (init.keptChats ? putAside(session) : session.close()); } catch (error) { errors.push(error); }
      }
      sessions.clear();
      cleanupPending.clear();
      connection.close();
      if (errors.length) throw new Error("ACP shutdown could not cleanly seal every owned session; inspect its evidence before resuming.");
    })();
    return closePromise;
  }

  async function handleRequest(method: string, params: unknown, signal: AbortSignal, id: AcpId): Promise<unknown> {
    if (closing) throw new AcpFailure(ACP_ERROR.internal, "the agent is shutting down");
    if (method === "initialize") return initialize(params);

    // Report the missing handshake separately from an unknown method.
    if (!initialized) {
      throw new AcpFailure(ACP_ERROR.notInitialized, `${method} was called before initialize`);
    }

    if (init.trialGuard && ["session/load", "session/fork", "_amc/session/fork", "_amc/session/steer"].includes(method)) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Review a new example to start another session.");
    }
    switch (method) {
      case "authenticate": return authenticate(params);
      case "session/new": return newSession(params, signal);
      case "session/load": return loadSession(params, signal);
      case "session/fork": return forkSession(params, signal);
      case "_amc/session/fork": return forkSession(params, signal, true);
      case "_amc/session/release": return releaseSession(params);
      case "session/list": if (init.keptChats) { await require_("ListSessionsRequest", params); return init.keptChats(params as Parameters<KeptChats>[0]); } break;
      case "session/close": if (init.keptChats) return releaseSession(params, putAside); break;
      case "_amc/session/events": return sessionEvents(params);
      case "_amc/session/withdraw": return withdrawSubmission(params);
      case "_amc/session/steer": return steerTurn(params);
      case "_amc/session/background": return backgroundCommands(params, entryFor(params), init);
      case "_amc/session/stop-helper": return stopHelper(params, entryFor(params), init);
      case "_amc/session/mcp": return mcpStatus(params);
      case "session/prompt": return prompt(params, signal, id);
    }
    throw new AcpFailure(ACP_ERROR.methodNotFound, `${method} is not implemented by this agent`);
  }

  function sessionEvents(params: unknown): unknown {
    if (!params || typeof params !== "object" || Array.isArray(params)
      || Object.keys(params).some(key => !["sessionId", "cursor", "limit"].includes(key))) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Session pages require sessionId and optional cursor/limit only.");
    }
    const request = params as { sessionId: string; cursor?: string; limit?: number };
    try {
      // Process-spawn authority remains workspace/agent-bound on EVERY read.
      // Reading persisted history never invokes a native session factory.
      return readAcpSessionUpdatePage({ workspace: init.workspace, agentId: init.agentId,
        consumerId: init.agentId, sessionId: request.sessionId, cursor: request.cursor, limit: request.limit });
    } catch (error) {
      if (error instanceof SessionHistoryRefused) {
        throw new AcpFailure(error.code === "INVALID_INPUT" || error.code === "IDENTITY_MISMATCH" ? ACP_ERROR.invalidParams : ACP_ERROR.internal,
          "Verified session page was refused; inspect the original session evidence.", { reason: error.code });
      }
      throw error;
    }
  }

  function withdrawSubmission(params: unknown): unknown {
    if (!params || typeof params !== "object" || Array.isArray(params)
      || Object.keys(params).some(key => key !== "sessionId" && key !== "messageId")) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Withdrawal requires sessionId and messageId only.");
    }
    const request = params as { sessionId?: unknown; messageId?: unknown };
    if (typeof request.sessionId !== "string" || typeof request.messageId !== "string" || !request.messageId
      || request.messageId.length > 128 || /[\x00-\x20\x7f]/.test(request.messageId)) throw new AcpFailure(ACP_ERROR.invalidParams, "Withdrawal requires exact session and message identities.");
    const entry = entryFor(params);
    if (!entry || entry.releasing || entry.forking || entry.projectionFailed || !entry.session.withdraw) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Submission withdrawal requires an owned usable native session.");
    }
    return { withdrawn: entry.session.withdraw(request.messageId) };
  }

  async function steerTurn(params: unknown): Promise<SteeringResult> {
    if (!init.steeringOwner) throw new AcpFailure(ACP_ERROR.methodNotFound, "This ACP launch does not offer steering.");
    if (!params || typeof params !== "object" || Array.isArray(params)
      || Object.keys(params).some(key => key !== "sessionId" && key !== "text" && key !== "promptId")) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Steering accepts sessionId, text and promptId only.");
    }
    const { text, promptId } = params as { text?: unknown; promptId?: unknown };
    if (typeof text !== "string") throw new AcpFailure(ACP_ERROR.invalidParams, "Steering accepts plain text only.");
    if ((steeringPromptIds || promptId !== undefined) && readAcpId(promptId) === null) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Steering promptId must be the original request's string or integer id.");
    }
    const entry = entryFor(params), slot = entry?.active;
    if (!entry || entry.releasing || entry.forking || entry.projectionFailed || !entry.session.steer) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "Steering requires an owned usable native session.");
    }
    if (!slot?.started || slot.cancelled) {
      // The connection still owns its writer. Let it record the refusal without any submitted text.
      const refusal = await entry.session.steer("", init.steeringOwner, () => false);
      const reason = refusal.status === "refused" && refusal.turn === null ? refusal.reason : "No active prompt can receive steering.";
      return { status: "not-consumed", turn: null, reason };
    }
    if (promptId !== undefined && promptId !== slot.requestId) {
      return { status: "refused", turn: null, reason: "Steering targets a stale ACP prompt." };
    }
    return entry.session.steer(text, init.steeringOwner, () => entry.active === slot && !slot.cancelled
      && (!init.steeringSessionAllowed || init.steeringSessionAllowed(entry.session.sessionId)));
  }

  /** Read-only: the bound per-mount status through the `/mcp` projection; never probes, admits or closes a server. */
  function mcpStatus(params: unknown): unknown {
    if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).some(key => key !== "sessionId")) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "MCP status requires sessionId only.");
    }
    const entry = entryFor(params);
    if (!entry || entry.releasing || !entry.session.resourceStatus) throw new AcpFailure(ACP_ERROR.invalidParams, "MCP status requires an owned native session.");
    return projectNativeMcpStatus(entry.session.resourceStatus().mcp);
  }

  function handleNotification(method: string, params: unknown): void {
    // Notifications have no response ID. Report unsupported ones diagnostically,
    // without manufacturing a response that another request might consume.
    if (method === "session/cancel") cancelNotification(params);
    else log("ignored an unsupported ACP notification");
  }

  async function initialize(params: unknown): Promise<unknown> {
    if (initialized || initializing) throw new AcpFailure(ACP_ERROR.invalidRequest, "initialize may be called only once per connection");
    initializing = true;
    let protocolVersion: number;
    try {
      await require_("InitializeRequest", params);
      const extension = (params as { clientCapabilities?: { _meta?: Record<string, unknown> } }).clientCapabilities?._meta?.[ACP_RUNTIME_META_KEY];
      const amcClient = extension !== null && typeof extension === "object" && !Array.isArray(extension) ? extension as Record<string, unknown> : null;
      currentPlanUpdates = amcClient?.currentPlanUpdates === "amc-current-plan-v1";
      steeringPromptIds = amcClient?.steerPromptId === true;
      liveText = amcClient?.liveText === LIVE_TEXT_FORMAT;
      personWaitBeatMs = negotiatedPersonWaitBeatMs(amcClient);
      thoughtUpdates = amcClient === null || amcClient.thoughtUpdates === ACP_THOUGHT_UPDATES_CONTRACT;
      availableCommands = init.availableCommands !== undefined && (amcClient === null || amcClient.availableCommands === ACP_AVAILABLE_COMMANDS_CONTRACT);
      // An AMC-identified client (SDKs, Studio) treats an agent-to-client request as a protocol error unless it opted in.
      permissionRequests = init.onApprovalRaised !== undefined && (amcClient === null || amcClient.permissionRequests === ACP_PERMISSION_CONTRACT);
      protocolVersion = await acpProtocolVersion();
      if (closing) throw new AcpFailure(ACP_ERROR.internal, "the agent is shutting down");
      initialized = true;
    } finally { initializing = false; }
    return {
      protocolVersion,
      agentInfo: { name: "agent-maturity-compass", version: amcVersion },
      // Empty: this agent authenticates nothing, because the workspace was
      // decided by whoever spawned the process.
      authMethods: [],
      agentCapabilities: nativeAcpCapabilities({ route: init.promptRoute, ...(init.inputBytes === undefined ? {} : { inputBytes: init.inputBytes }), orderedImageInput, audioInput,
        loadSession: init.resumeSessionFactory !== undefined, forkSession: init.forkSessionFactory !== undefined, keptChats: init.keptChats !== undefined,
        lineageFork: init.lineageForkFactory !== undefined, nativeExecution: init.nativeExecution,
        steerTurn: init.steeringOwner !== undefined, personWaits: init.nativeExecution !== undefined,
        availableCommands: init.availableCommands !== undefined, permissionRequests: init.onApprovalRaised !== undefined })
    };
  }

  async function authenticate(params: unknown): Promise<unknown> {
    await require_("AuthenticateRequest", params);
    // A no-op, honestly. With `authMethods: []` there is nothing to authenticate
    // against, and the protocol still requires the method to exist.
    return {};
  }

  async function newSession(params: unknown, signal: AbortSignal): Promise<unknown> {
    await require_("NewSessionRequest", params);
    const request = params as { cwd: string; mcpServers: readonly unknown[]; additionalDirectories?: readonly string[] };
    assertSessionScope(request);
    if (closing || signal.aborted) throw new AcpFailure(ACP_ERROR.internal, "session creation was cancelled or the agent is shutting down");
    admitAnotherWriter("A second ACP session");
    const sessionId = randomUUID();
    init.trialGuard?.open(sessionId);
    const session = await init.sessionFactory({ sessionId, workspace: init.workspace, agentId: init.agentId, signal: AbortSignal.any([signal, shutdown.signal]), approvalRaised });
    if (closing || signal.aborted || session.sessionId !== sessionId || sessionIdentityReserved(sessionId)) {
      if (!sessionIdentityReserved(session.sessionId)) {
        try { await session.close(); } catch { cleanupPending.add(session); }
      }
      throw new AcpFailure(ACP_ERROR.internal, "session creation was cancelled or returned an incompatible identity");
    }
    sessions.set(sessionId, { session, projected: 0, projectedHash: null, updateBytes: 0, projectionFailed: false, running: false, releasing: false });
    return { sessionId, ...startNotices(session, announce(sessionId, request.mcpServers)) };
  }

  /** Up front, before any factory runs: JSONL admits one session writer per workspace (P0-58). */
  function admitAnotherWriter(needs: string): void {
    if (sessions.size + loading.size + cleanupPending.size === 0) return;
    try { assertSecondSessionWriter(init.workspace, needs); } catch (error) {
      if (error instanceof SessionStoreSingleWriterError) throw new AcpFailure(ACP_ERROR.invalidParams, error.message, { reason: error.code });
      throw error;
    }
  }

  function assertSessionScope(request: { cwd: string; mcpServers?: readonly unknown[]; additionalDirectories?: readonly string[] }): void {
    let sameWorkspace = false;
    try { sameWorkspace = realpathSync(resolve(request.cwd)) === realpathSync(resolve(init.workspace)); } catch { /* nonexistent roots are refused */ }
    if (!sameWorkspace || (request.additionalDirectories?.length ?? 0) > 0) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "the workspace is fixed when the agent process is started; additional roots are unsupported");
    }
  }

  async function loadSession(params: unknown, signal: AbortSignal): Promise<unknown> {
    if (!init.resumeSessionFactory) throw new AcpFailure(ACP_ERROR.methodNotFound, "verified session loading is unavailable");
    await require_("LoadSessionRequest", params);
    const request = params as { sessionId: string; cwd: string; mcpServers: readonly unknown[]; additionalDirectories?: readonly string[] };
    assertSessionScope(request);
    if ([...cleanupPending].some(session => session.sessionId === request.sessionId)) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "session cleanup remains unresolved; close the connection and inspect its ownership before loading again");
    }
    if (closing || signal.aborted || sessions.has(request.sessionId) || loading.has(request.sessionId)) throw new AcpFailure(ACP_ERROR.invalidParams, "session is already loaded, cancelled or the agent is shutting down");
    admitAnotherWriter("Loading another ACP session");
    loading.add(request.sessionId);
    let session: AgentSession;
    try {
      session = await init.resumeSessionFactory({ sessionId: request.sessionId, workspace: init.workspace, agentId: init.agentId, signal: AbortSignal.any([signal, shutdown.signal]), approvalRaised });
    } catch (error) {
      loading.delete(request.sessionId);
      if (error instanceof SessionResumeRefused) throw new AcpFailure(ACP_ERROR.invalidParams, "verified session resume was refused", { reason: error.code });
      throw error;
    }
    let loadedEntry: Registered | undefined;
    try {
      if (closing || signal.aborted || session.sessionId !== request.sessionId || !session.release
          || sessions.has(request.sessionId)
          || [...sessions.values()].some(entry => entry.session === session)) throw new Error("resume factory returned an incompatible or cancelled session");
      const rows = session.readStoredEvents?.() ?? session.readEvents();
      const history = prepareAcpHistory({ workspace: init.workspace, session, rows, route: init.promptRoute, orderedImageInput, audioInput, withoutHistory: acpWithoutHistory(params) });
      const entry: Registered = { session, projected: rows.length, projectedHash: history.head, updateBytes: 0, projectionFailed: false, running: false, releasing: false };
      loadedEntry = entry;
      sessions.set(request.sessionId, entry);
      // ACP loading replays historical updates before its response. These are
      // history, not output attributed to a newly submitted prompt.
      for (const update of history.updates) sendUpdate(entry, request.sessionId, update);
      return startNotices(session, announce(request.sessionId, request.mcpServers));
    } catch (error) {
      if (loadedEntry && sessions.get(request.sessionId) === loadedEntry) sessions.delete(request.sessionId);
      try {
        if (sessions.has(session.sessionId) || [...cleanupPending].some(pending => pending.sessionId === session.sessionId)
            || (session.sessionId !== request.sessionId && loading.has(session.sessionId))) throw new Error("resume factory returned an already owned session");
        if (!session.release) throw new Error("resume factory has no release operation");
        await session.release();
      } catch {
        // Retain ownership for shutdown rather than losing the only cleanup handle.
        if (!sessions.has(session.sessionId) && ![...cleanupPending].some(pending => pending.sessionId === session.sessionId)
            && (session.sessionId === request.sessionId || !loading.has(session.sessionId))) cleanupPending.add(session);
        log("ACP replay failed and its session could not be released; retained for shutdown");
      }
      throw error;
    } finally { loading.delete(request.sessionId); }
  }

  async function releaseSession(params: unknown, leave = async (session: AgentSession): Promise<void> => { await session.release?.(); }): Promise<unknown> {
    const entry = entryFor(params);
    if (!entry || entry.running || entry.releasing || entry.forking || entry.projectionFailed || !entry.session.release) throw new AcpFailure(ACP_ERROR.invalidParams, "only an idle, owned, releasable session can be handed off");
    // Claim the idle slot while asynchronous MCP cleanup and release settle.
    entry.releasing = true;
    try { await require_("CancelNotification", params); }
    catch (error) { entry.releasing = false; throw error; }
    try { await leave(entry.session); }
    catch (error) { entry.projectionFailed = true; throw error; }
    sessions.delete(entry.session.sessionId);
    return {};
  }

  async function forkSession(params: unknown, signal: AbortSignal, lineageOnly = false): Promise<unknown> {
    const factory = lineageOnly ? init.lineageForkFactory : init.forkSessionFactory;
    if (!factory) throw new AcpFailure(ACP_ERROR.methodNotFound, lineageOnly ? "lineage forking is unavailable in this runtime"
      : "authenticated context forking is unavailable; a lineage-only copy is not a fork");
    const parent = entryFor(params);
    if (parent && (parent.running || parent.releasing || parent.forking || parent.projectionFailed)) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "only an idle, usable session can be forked on this connection");
    }
    if (parent) parent.forking = true;
    let child: AgentSession | undefined;
    try {
      await require_("ForkSessionRequest", params);
      const request = params as { sessionId: string; cwd: string; mcpServers?: readonly unknown[]; additionalDirectories?: readonly string[] };
      assertSessionScope(request);
      if (closing || signal.aborted || loading.has(request.sessionId)
          || [...cleanupPending].some(session => session.sessionId === request.sessionId)) throw new AcpFailure(ACP_ERROR.invalidParams, "fork was cancelled or its source is still loading or awaiting cleanup");
      admitAnotherWriter("An ACP session fork");
      const words = lineageOnly ? acpForkWords(params) : undefined;
      child = await factory({ parentSessionId: request.sessionId, workspace: init.workspace, ...(words === undefined ? {} : { words }),
        agentId: init.agentId, signal: AbortSignal.any([signal, shutdown.signal]), approvalRaised });
      if (closing || signal.aborted || child.sessionId === request.sessionId || sessionIdentityReserved(child.sessionId)) {
        throw new AcpFailure(ACP_ERROR.internal, "fork returned an incompatible, already owned or cancelled session");
      }
      const rows = child.readStoredEvents?.() ?? child.readEvents();
      const lineage = assertAcpForkLineage(init.workspace, request.sessionId, child, rows, init.agentId);
      // Both the inherited source and the child's own rows must be representable
      // by this route. This does not substitute a rendered transcript for context.
      if (!lineageOnly) prepareAcpHistory({ workspace: init.workspace, session: { sessionId: request.sessionId,
        promptParts: child.promptParts, promptAudioParts: child.promptAudioParts }, rows: lineage.rows,
        route: init.promptRoute, orderedImageInput, audioInput, withoutHistory: true });
      const history = prepareAcpHistory({ workspace: init.workspace, session: child, rows,
        route: init.promptRoute, orderedImageInput, audioInput, withoutHistory: true });
      sessions.set(child.sessionId, { session: child, projected: rows.length, projectedHash: history.head,
        updateBytes: 0, projectionFailed: false, running: false, releasing: false });
      return { sessionId: child.sessionId, _meta: { [ACP_RUNTIME_META_KEY]: { parentSession: lineage.parent,
        ...startNotices(child, announce(child.sessionId, request.mcpServers))._meta?.[ACP_RUNTIME_META_KEY],
        ...(lineageOnly ? { forkContext: words === undefined ? "lineage-only" : "words" } : {}) } } };
    } catch (error) {
      // Never close a parent or another registered writer returned by a bad factory.
      if (child && !sessionIdentityReserved(child.sessionId) && child.sessionId !== (params as { sessionId?: unknown } | null)?.sessionId) {
        try { await child.close(); }
        catch {
          // A conflicting identity must not overwrite somebody else's cleanup handle.
          cleanupPending.add(child);
          log("ACP fork cleanup failed; inspect the child evidence before reuse");
        }
      }
      if (error instanceof SessionResumeRefused) throw new AcpFailure(ACP_ERROR.invalidParams, "verified session fork was refused", { reason: error.code });
      throw error;
    } finally { if (parent) parent.forking = false; }
  }

  async function prompt(params: unknown, signal: AbortSignal, requestId: AcpId): Promise<unknown> {
    const entry = entryFor(params);
    if (!entry) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "no session with that id");
    }
    if (entry.running || entry.releasing || entry.forking) {
      throw new AcpFailure(ACP_ERROR.invalidParams, "a prompt is already running on this session");
    }
    if (entry.projectionFailed) {
      throw new AcpFailure(ACP_ERROR.internal, "this session's committed updates are unusable; close the client and inspect the session evidence before continuing");
    }
    // Reserve protocol ownership BEFORE any await, but commit no native inbox
    // work until the whole prompt is validated. Same-read cancellation can now
    // target this slot without ever cancelling the next prompt on this session.
    const slot: PromptSlot = { requestId, started: false, cancelled: signal.aborted, cancelFailed: false, ended: new AbortController() };
    entry.active = slot;
    entry.running = true;
    const onAbort = (): void => requestCancel(entry, slot, "acp-request-abort");
    signal.addEventListener("abort", onAbort, { once: true });
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      await require_("PromptRequest", params);
      const request = params as { sessionId: string; prompt: readonly AcpPromptBlock[]; _meta?: Record<string, unknown> };
      assertAcpPromptFields(request.prompt);
      assertAcpRouteContent(init.promptRoute, request.prompt);
      const inputFormat = acpPromptInputFormat(request._meta);
      const clientRequestId = acpPromptClientRequestId(request._meta);
      if (clientRequestId !== undefined && !entry.session.submissionReceipt) {
        throw new AcpFailure(ACP_ERROR.invalidParams, "This session factory does not implement durable client request identities; no prompt was admitted.");
      }
      const submissionOptions = clientRequestId === undefined ? undefined : { clientRequestId };
      const audio = inputFormat === NATIVE_AUDIO_INPUT_FORMAT || request.prompt.some(block => block.type === "audio");
      if (audio && (inputFormat === NATIVE_ORDERED_INPUT_FORMAT || !audioInput || !entry.session.promptAudioParts)) {
        throw new AcpFailure(ACP_ERROR.invalidParams, "Original audio requires negotiated amc-audio-input@1 and the native audio factory; no image-contract downgrade was used.");
      }
      const audioParts = audio ? audioPrompt(request.prompt, init.promptRoute) : undefined;
      const ordered = !audio && (inputFormat === NATIVE_ORDERED_INPUT_FORMAT || requiresOrderedPrompt(request.prompt));
      if (ordered && (!orderedImageInput || !entry.session.promptParts)) {
        throw new AcpFailure(ACP_ERROR.invalidParams, "This native session does not support the ordered image contract; select a runtime advertising amc-image-input@2. No reordering was performed.");
      }
      const parts = ordered ? orderedPrompt(request.prompt, imageInput) : undefined;
      const legacy = parts === undefined && audioParts === undefined ? flattenPrompt(request.prompt, imageInput) : undefined;

      if (closing || signal.aborted || slot.cancelled) return { stopReason: "cancelled" };
      if (init.trialGuard) {
        if (!legacy || legacy.images.length || request.prompt.length !== 1 || request.prompt[0]?.type !== "text") {
          throw new AcpFailure(ACP_ERROR.invalidParams, "Only one reviewed text example is allowed.");
        }
        init.trialGuard.prompt(request.sessionId, legacy.text);
      }
      // Retire pre-prompt history under an authenticated baseline; it cannot become this prompt's completion pin.
      flush(entry, request.sessionId, false);
      const promptFrom = entry.projected;
      entry.updateBytes = 0;
      let streamFailed = false;
      // A turn waiting on a person says so on every tick, so the client stops its clock instead of stopping this runtime.
      const personWait = entry.session.personWait?.bind(entry.session);
      const beat = personWaitBeatMs === null || personWait === undefined ? undefined
        : personWaitBeacon((method, params) => connection.notify(method, params), request.sessionId, personWaitBeatMs, personWait);
      const poll = (): void => {
        if (streamFailed) return;
        try { flush(entry, request.sessionId); beat?.(); }
        catch {
          streamFailed = true;
          try { entry.session.cancel({ kind: "disposed" }, "acp-committed-update-failure"); } catch { /* prompt failure remains authoritative */ }
        }
      };
      timer = setInterval(poll, 100);
      timer.unref();
      let outcome: AgentPromptResult | undefined;
      let rejected: unknown;
      slot.started = true;
      try {
        outcome = await (audioParts !== undefined ? (submissionOptions ? entry.session.promptAudioParts!(audioParts, submissionOptions) : entry.session.promptAudioParts!(audioParts))
          : parts !== undefined ? (submissionOptions ? entry.session.promptParts!(parts, submissionOptions) : entry.session.promptParts!(parts))
          : submissionOptions !== undefined ? entry.session.prompt(legacy!.text, legacy!.images.length ? legacy!.images : undefined, submissionOptions)
            : legacy!.images.length ? entry.session.prompt(legacy!.text, legacy!.images) : entry.session.prompt(legacy!.text));
      } catch (error) {
        rejected = error;
      }
      if (slot.cancelFailed) throw new AcpFailure(ACP_ERROR.internal, "native cancellation failed; this session is unusable until inspected");
      if (streamFailed) throw new AcpFailure(ACP_ERROR.internal, "committed update authentication or output bounds failed; inspect the session evidence");

      // Cancellation outranks the provider rejection it caused, but never an
      // authentication, missing-payload or output-bound failure. Those must still
      // refuse and poison the session rather than laundering an invalid tail.
      if (slot.cancelled || signal.aborted) {
        flush(entry, request.sessionId);
        const execution = executionOf(request.sessionId, "cancelled");
        const committedTurn = entry.committedTurn && entry.committedTurn.seq >= promptFrom ? entry.committedTurn : null;
        return { stopReason: "cancelled", ...(init.nativeExecution?.taskValidation || execution || committedTurn ? {
          _meta: { "dev.agentmaturity.amc": { ...(init.nativeExecution?.taskValidation ? { validation: projectNativeValidation(init.workspace, entry.session.readStoredEvents?.() ?? entry.session.readEvents()) } : {}),
            ...(committedTurn ? { committedTurn } : {}), ...execution } }
        } : {}) };
      }

      if (outcome === undefined) {
        flush(entry, request.sessionId, false);
        throw rejected;
      }

      // A failed turn emits no further tail. Authenticate and retire those rows
      // now, or the next prompt's flush would misattribute them as fresh output.
      // Already delivered updates remain distinct from the failed turn result.
      if (!outcome.ok) {
        flush(entry, request.sessionId, false);
        const code = outcome.failureCodes?.at(-1);
        throw new AcpFailure(ACP_ERROR.internal, code === BUSY_AT_START || code === RECORDS_BUSY ? busyWords(code) : "the turn did not complete", { reason: outcome.reason,
          ...(outcome.failureCodes?.length ? { failureCodes: [...outcome.failureCodes] } : {}),
          ...(outcome.dataFlow ? { dataFlow: outcome.dataFlow } : {}),
          ...(outcome.residency ? { residency: { code: "AMC_RESIDENCY_EGRESS_BLOCKED", ...outcome.residency } } : {}),
          ...(outcome.submission ? { submission: outcome.submission } : {}), ...executionOf(request.sessionId, "error") });
      }

      // `PromptResponse` has no content field, so anything not sent as a
      // notification is simply lost.
      let reason: Parameters<typeof acpStopReasonFor>[0];
      try { reason = outcome.turnEndReason ?? turnEndOf(outcome.status); }
      catch (error) { flush(entry, request.sessionId, false); throw error; }
      const stopReason = acpStopReasonFor(reason);
      if (!ACP_STOP_REASONS.includes(stopReason)) {
        flush(entry, request.sessionId, false);
        throw new AcpFailure(ACP_ERROR.internal, "the native turn returned an unsupported ending");
      }
      flush(entry, request.sessionId);
      const execution = executionOf(request.sessionId, reason);
      const committedTurn = entry.committedTurn && entry.committedTurn.seq >= promptFrom ? entry.committedTurn : null;
      return {
        stopReason,
        // Turn completion, selected public checks and the execution phases are independent outcomes.
        ...(stopReasonIsLossy(reason) || init.nativeExecution?.taskValidation || execution || committedTurn ? { _meta: { "dev.agentmaturity.amc": {
          ...(stopReasonIsLossy(reason) ? { turnEndReason: reason } : {}),
          ...(init.nativeExecution?.taskValidation ? { validation: outcome.validation } : {}),
          ...(committedTurn ? { committedTurn } : {}), ...execution
        } } } : {})
      };
    } finally {
      if (timer !== undefined) clearInterval(timer);
      signal.removeEventListener("abort", onAbort);
      entry.running = false;
      entry.active = undefined;
      slot.ended.abort();
    }
  }

  /** The execution phases (P2-13) after a settled prompt; the native runtime only. Evidence verification stays pending here. */
  function executionOf(sessionId: string, turn: TurnEndReason): { execution: ReturnType<typeof executionStatusFor> } | undefined {
    return init.nativeExecution ? { execution: executionStatusFor(init.workspace, { sessionId, admission: "admitted", turn, verified: null }) } : undefined;
  }

  /**
   * The launcher's gate hook, resolved per raised request against the live negotiation and the prompt slot that is
   * active NOW: a late or stale answer cancels that prompt or nothing, never whichever prompt is active when it
   * arrives. The committed tail is flushed first, so the `tool_call` the permission names reaches the client before
   * the request that asks about it. When that flush fails the session is unusable and its prompt's poll disposes the
   * turn; no request naming a tool call the client never received is sent.
   */
  function approvalRaised(sessionId: string, event: { readonly approvalId: string; readonly approvalRequestId: string; readonly toolCallId: string }): void {
    if (init.onApprovalRaised === undefined) return;
    const entry = sessions.get(sessionId), slot = entry?.active;
    if (entry && permissionRequests) {
      try { flush(entry, sessionId); }
      catch (error) { log(`no permission request sent for ${event.approvalRequestId}: committed updates could not be flushed (${error instanceof Error ? error.message : String(error)})`); return; }
    }
    init.onApprovalRaised({ sessionId, ...event, negotiated: permissionRequests,
      // Withdrawn (prompt ended, approval expired or decided elsewhere): the client is told with `$/cancel_request`.
      request: (method, params, signal) => connection.request(method, params, signal, { announceCancel: true }),
      turnEnded: slot?.ended.signal ?? AbortSignal.abort(),
      cancelTurn: by => { if (entry && slot) requestCancel(entry, slot, by); } });
  }

  /**
   * `available_commands_update` after the reply that registered the session has been written, never before it (a
   * client cannot own an update for a session it has not been told about). A failure poisons the session like any
   * other undeliverable committed update.
   */
  function announce(sessionId: string, servers: readonly unknown[] | undefined): readonly string[] {
    const leftOut = clientServerNames(servers);
    if (leftOut.length > 0) sessions.get(sessionId)?.session.noteServersLeftOut?.(leftOut);
    if (availableCommands || leftOut.length > 0) setImmediate(() => {
      const entry = sessions.get(sessionId);
      if (closing || !entry || entry.projectionFailed) return;
      try {
        if (availableCommands) sendUpdate(entry, sessionId, { sessionUpdate: "available_commands_update", availableCommands: init.availableCommands!() });
        if (leftOut.length > 0) sendUpdate(entry, sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `${clientServersSentence(leftOut, servers?.length)}\n\n` } });
      } catch (error) { entry.projectionFailed = true; log(`the start of the chat could not be announced: ${error instanceof Error ? error.message : String(error)}`); }
    });
    return leftOut;
  }

  function entryFor(params: unknown): Registered | undefined {
    const id = params !== null && typeof params === "object" && !Array.isArray(params)
      ? (params as { sessionId?: unknown }).sessionId : undefined;
    return typeof id === "string" ? sessions.get(id) : undefined;
  }

  function sessionIdentityReserved(sessionId: string): boolean {
    return sessions.has(sessionId) || loading.has(sessionId) || [...cleanupPending].some(session => session.sessionId === sessionId);
  }

  function cancelNotification(params: unknown): void {
    const entry = entryFor(params), slot = entry?.active;
    if (!initialized) { log("ignored session/cancel before initialize"); return; }
    const check = checkInitializedAcpShape("CancelNotification", params);
    if (!check.ok) { log(`ignored a malformed session/cancel: ${check.reason}`); return; }
    // Capture AND validate in the read turn; an idle cancel stays idle and an
    // accepted cancel is visible before any prompt settlement microtask runs.
    if (entry && slot && entry.active === slot) requestCancel(entry, slot, "acp-client");
  }

  function requestCancel(entry: Registered, slot: PromptSlot, by: string): void {
    if (entry.active !== slot || slot.cancelled) return;
    slot.cancelled = true;
    if (!slot.started) return;
    try { entry.session.cancel({ kind: "user" }, by); }
    catch {
      slot.cancelFailed = true;
      entry.projectionFailed = true;
      log("native ACP cancellation failed; the session is no longer reusable");
    }
  }

  /** Advance only over authenticated rows; failed-prompt tails are not emitted. */
  function flush(entry: Registered, sessionId: string, emit = true): void {
    if (entry.projectionFailed) throw new Error("ACP committed projection is unusable.");
    try {
      const events = entry.session.readStoredEvents?.() ?? entry.session.readEvents();
      // Withheld output never reaches a client, so it needs no payload rendering.
      // Its row signatures, ownership and sequence still must authenticate.
      const tail = projectCommittedTail({ workspace: init.workspace, sessionId, events, emit,
        cursor: { projected: entry.projected, projectedHash: entry.projectedHash },
        includeCurrentPlans: currentPlanUpdates, includeThoughts: thoughtUpdates });
      const turn = projectAcpTurnState(events.map(row => evidenceWithOpenedMetadata(init.workspace, row)));
      if (turn.lastSeal === null) entry.committedTurn = null;
      else if (turn.lastSeal.seq >= entry.projected) entry.committedTurn = turn.lastSeal;
      entry.projected = tail.cursor.projected;
      entry.projectedHash = tail.cursor.projectedHash;
      for (const { update } of tail.updates) sendUpdate(entry, sessionId, update);
    } catch (error) {
      // In particular, an output-limit failure must not reset with updateBytes
      // on a new prompt, nor can a bad tail be silently skipped before spending.
      entry.projectionFailed = true;
      throw error;
    }
  }

  function sendUpdate(entry: Registered, sessionId: string, update: unknown): void {
    const params = { sessionId, update };
    const budget = { bytes: entry.updateBytes };
    chargeUpdateBudget(budget, params);
    entry.updateBytes = budget.bytes;
    connection.notify("session/update", params);
  }

  async function require_(shape: Parameters<typeof checkAcpShape>[0], params: unknown): Promise<void> {
    const check = await checkAcpShape(shape, params);
    if (!check.ok) throw new AcpFailure(ACP_ERROR.invalidParams, check.reason);
    // Reuse the existing wait after reserving a fork's parent, before synchronous history reads. Initialize stays immediate.
    if (signatures && ["NewSessionRequest", "LoadSessionRequest", "ForkSessionRequest", "ListSessionsRequest"].includes(shape)) await signatures;
  }
}

/** AMC's driver status, as the turn ending the stop-reason table expects. */
function turnEndOf(status: string): Parameters<typeof acpStopReasonFor>[0] {
  switch (status) {
    case "idle": return "complete";
    case "cancelled": return "cancelled";
    case "blocked": return "blocked";
    case "failed": return "error";
    default: throw new AcpFailure(ACP_ERROR.internal, "the native turn returned an unsupported driver status");
  }
}
