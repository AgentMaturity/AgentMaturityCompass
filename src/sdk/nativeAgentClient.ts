import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { TextDecoder } from "node:util";
import type { AgentRunVerification } from "../agent/runReport.js";
import type { NativeValidationResult } from "../agent/nativeValidation.js";
import { reasoningParamsFor } from "../llm/reasoningParams.js";
import { materializeAcpImages, nativeImagesToAcp, nativePartsToAcp, type AcpPromptBlock } from "../acp/acpPromptInput.js";
import { NATIVE_ORDERED_INPUT_FORMAT, type NativeInputPart } from "../attachments/nativeOrderedInput.js";
import type { NativeImageInput } from "../attachments/nativeImageInput.js";
import { NATIVE_AUDIO_INPUT_FORMAT, type NativeAudioPart } from "../attachments/nativeAudioInput.js";
import { advertisesNativeAudio, materializeAcpAudio, nativeAudioPartsToAcp } from "../acp/acpAudioInput.js";
import { inputFrameBytes, MAX_WIRE_LINE_BYTES } from "../wire/ndjsonFraming.js";
import { forwardNativeShellWarnings } from "./nativeShellWarnings.js";
import { toolNamesSchema } from "../agent/nativeToolSelection.js";
import { validClientRequestId } from "../session/loopEventMeta.js";
import { letStudioAsk, nativeSdkLaunch, studioCapabilities, studioForkWords, studioPersonWaitCheck, studioTurn, takeLiveText, type StudioTurn } from "./nativeSdkLaunch.js";
import { personWaitCeilingMs } from "../acp/acpPersonWait.js";
import { EXECUTION_API_VERSION, type ExecutionStatus } from "../execution/executionContract.js";
import { admitVerifierReport, approveThroughCli, pendingApprovals, reportedExecution, runPinnedCli, type AMCNativeApproval,
  type AMCNativePendingApproval, type PinnedCli } from "./nativeCli.js";
export type { AMCNativeApproval, AMCNativePendingApproval } from "./nativeCli.js";
export { EXECUTION_API_VERSION, EXECUTION_PHASES, EXECUTION_VERBS, PHASE_STATES, type ExecutionStatus, type ExecutionPhase, type ExecutionVerb,
  type PhaseState } from "../execution/executionContract.js";
export * as llm from "../llm/index.js";
/** Native in-process and capability-negotiated subprocess image input. */
export { openAgentSession, resumeAgentSession, type AgentSession, type OrderedAgentSession, type AgentSessionInit, type AgentPromptOptions } from "../agent/agentSession.js";
export { NATIVE_ORDERED_INPUT_FORMAT, snapshotNativeInputParts, type NativeInputPart } from "../attachments/nativeOrderedInput.js";
export { snapshotNativeImages, type NativeImageInput, type NativeImageMediaType } from "../attachments/nativeImageInput.js";
export { NATIVE_AUDIO_INPUT_FORMAT, snapshotNativeAudioParts, type NativeAudioInput, type NativeAudioPart, type NativeAudioMediaType } from "../attachments/nativeAudioInput.js";
export { loadNativeAudioManifest, NATIVE_AUDIO_FILE_MANIFEST_FORMAT } from "../attachments/nativeAudioFiles.js";
export { loadSessionEventHistory, SessionHistoryRefused, type SessionHistoryRefusal, type SessionEventHistory, type SessionEventHistoryOptions } from "../session/sessionEventHistory.js";
export { loadSessionEventPage, type SessionEventPage, type SessionEventPageOptions } from "../session/sessionEventPage.js";
export { inspectJsonlSessionRecovery, type JsonlSessionRecoveryReadiness } from "../session/jsonlContinuation.js";
export type { NativeValidationResult, NativeValidationCheckResult, NativeValidationStatus } from "../agent/nativeValidation.js";
export { previewNativePrompt, type AMCNativePromptPreview, type AMCNativePromptPreviewInput } from "./nativeRequestPreview.js";
export type { AgentShutdownResult } from "../agent/agentDriver.js";
export type { AgentSessionShutdownResult } from "../agent/agentSession.js";
import { asError, assertSignal, eventLimits, freezeJson, MAX_FRAME_BYTES, MAX_WRITE_QUEUE_BYTES, MAX_WRITE_QUEUE_FRAMES,
  object, UPDATE_KINDS, validPlanUpdate, readSessionOrphanNotice, type AMCNativeEventBufferOptions, type JsonObject, type SessionResumeNotice } from "./nativeWire.js";
export { AMC_NATIVE_EVENT_LIMITS, type AMCNativeEventBufferOptions, type SessionResumeNotice } from "./nativeWire.js";
import { admitSessionUpdatePage, assertRecoveryPage, COMMITTED_TURN_FORMAT, committedTurnFromResult, iterateSessionPages, remainingTurnBudget, SESSION_PAGE_FORMAT, sessionPageParams, type AMCNativeReadPageOptions, type AMCNativeSessionPage } from "./nativeSessionPages.js";
export type { AMCNativeReadPageOptions, AMCNativeSessionPage } from "./nativeSessionPages.js";
import { AMCNativeTurn } from "./nativeAgentTurn.js";
export { AMCNativeTurn } from "./nativeAgentTurn.js";
export type { SteeringResult as AMCNativeSteeringResult } from "../agent/steering.js";
import { AMCNativeCancelledError, AMCNativeInputError, AMCNativeLimitError, AMCNativeProcessError, AMCNativeProtocolError, AMCNativeRefusedError, asStartupRefusal } from "./nativeAgentErrors.js";
export { AMCNativeCancelledError, AMCNativeInputError, AMCNativeLimitError, AMCNativeProcessError, AMCNativeProtocolError, AMCNativeRefusedError, AMCNativeResyncRequiredError,
  AMCNativeStartupRefusedError, AMCNativeUnresponsiveError } from "./nativeAgentErrors.js";
import { admitPersonWait, NativeTurnClock, PERSON_WAIT_FORMAT, PERSON_WAIT_METHOD, personWaitHeartbeatMs } from "./nativeTurnClock.js";
import type { PersonWait } from "../acp/acpRuntimeContracts.js";
import { admitNativeMcpStatus, NATIVE_MCP_STATUS_FORMAT, type NativeMcpStatus } from "../mcp/nativeMcpStatus.js";
/** Per-server status of a session's reviewed MCP mounts, the `/mcp` projection: no env, header, token or config content. @public */
export type AMCNativeMcpStatus = NativeMcpStatus;

/** @public */ export interface AMCNativeClientOptions {
  readonly workspace: string;
  /** Explicit selection: stub is a local demonstration, never a live-provider fallback. */
  readonly provider: string;
  readonly model?: string;
  readonly credential?: string;
  readonly baseUrl?: string;
  readonly agentId?: string;
  readonly tools?: "none" | "workspace" | "web";
  /** Passes --unsafe-unconfined-shell: macOS without Seatbelt only, an UNCONFINED shell with full user rights; refused on Windows. */
  readonly allowUnconfinedShell?: boolean;
  /** SH-SANDBOX-07: trust this workspace's signed configuration on this machine (consent recorded in the AMC home). */
  readonly trustWorkspace?: boolean;
  /** Pin the signed workspace tool policy for every native tool dispatch. */
  readonly expectedToolsDigest?: string;
  readonly toolNames?: readonly string[];
  /** Operator-owned file and explicit check IDs; ACP prompts cannot supply commands. */
  readonly validationConfig?: string;
  readonly validationConfigSha256?: string;
  readonly validationRepair?: string;
  readonly validate?: readonly string[];
  readonly approvalMode?: import("../approvals/approvalModes.js").ApprovalMode;
  readonly approveTools?: string;
  readonly approveRisk?: "low" | "medium" | "high" | "critical";
  /** One reviewed MCP config per server; the runtime reviews every one and mounts each grant with its signed action class. */
  readonly mcpConfig?: string | readonly string[];
  /** Exact reviewed bytes, one per mcpConfig in the same order. */
  readonly mcpConfigSha256?: string | readonly string[];
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
  /** Exclude project and user dotenv fallback in operator-owned server integrations. */
  readonly credentialsMode?: "layered" | "operator-only";
  readonly maxTokens?: number;
  /** Reasoning controls, provider-honest (src/llm/reasoningParams.ts): refused for a provider that has no decoded reasoning wire. */
  readonly thinking?: "enabled" | "disabled";
  readonly reasoningEffort?: string; readonly thinkingBudget?: number; /** When the older part of a long chat gets a short form: see the same options of `amc acp`. */ readonly contextWindow?: number; readonly compactThreshold?: number; readonly keepRecentSteps?: number; readonly autoCompact?: boolean;
  /** The longest time of one command, 1 to 10, and how much of its output the agent sees: 16, 32 or 64 (src/agent/commandLimits.ts). */
  readonly commandMinutes?: number; readonly commandOutputKb?: number;
  readonly cacheRetention?: "short" | "long";
  readonly maxRetries?: number; readonly retryMaxDelayMs?: number;
  /** Ceiling on a provider-requested wait. Defaults to the local ceiling here (not the CLI's 60 s): this client's prompt deadline is `timeoutMs`, and the child cannot see it. */ readonly retryMaxProviderDelayMs?: number;
  readonly maxSteps?: number; /** Room for one line to the agent, 262144 (the default) to 12582912. */ readonly inputBytes?: number; /** Limits over the whole session, as `amc acp --stop` takes them: `max-cost-usd:5`, `max-tokens:100000`. */ readonly stop?: readonly string[];
  /** Defaults to the CLI shipped in this same installed package. Never resolves another AMC from PATH. */
  readonly command?: readonly [string, ...string[]];
  /**
   * The child's environment beside a minimal base: PATH, HOME, user, locale and temp variables, the parent's non-secret
   * `AMC_*` settings (a monitor pin, AMC_HOME) and the vault passphrase and credential-file path the runtime needs.
   * Nothing else (AMC_TOKEN, a parent lease, a provider key) is inherited unless `inheritEnv` is true.
   */
  readonly env?: NodeJS.ProcessEnv;
  /** A lease minted for this runtime alone (Studio native tasks): handed to the child over an inherited pipe, never its environment. */ readonly leaseToken?: string;
  /** Opt in to merging the whole parent environment under `env` (the pre-WP36 default). */
  readonly inheritEnv?: boolean;
  readonly timeoutMs?: number;
  /** Cancel process initialization before it has returned a usable client. */
  readonly startupSignal?: AbortSignal;
  /** Bounded, lossless retained updates. Overflow fails the connection, never pauses replies behind a slow iterator. */
  readonly eventBuffer?: AMCNativeEventBufferOptions;
  /** Opt in to committed-page text recovery when live retention overflows. Requires the negotiated paged reader. */
  readonly resyncOnOverflow?: boolean;
}

export type { AMCNativeReceipt, AMCNativeRunResult, AMCNativeUpdate } from "./nativeClientResults.js";
import type { AMCNativeReceipt, AMCNativeUpdate } from "./nativeClientResults.js";

/** @public */ export class AMCNativeSession {
  readonly state = "accepted" as const;
  private released = false;
  private releasePromise: Promise<void> | undefined;
  /** @internal */ constructor(private readonly client: AMCNativeClient, readonly sessionId: string,
    readonly history: readonly AMCNativeUpdate[] = [], readonly orphanSessions?: SessionResumeNotice) {}
  /** Local handle lifecycle only, not a signed writer or evidence verdict. */
  get lifecycle(): "accepted" | "releasing" | "released" | "closed" {
    return this.released ? "released" : this.client.processClosed ? "closed" : this.releasePromise ? "releasing" : "accepted";
  }
  private assertUsable(): void {
    if (this.released) throw new AMCNativeInputError("This session handle has been released; use the handle returned by resumeSession");
    if (this.releasePromise) throw new AMCNativeInputError("Wait for writer release before starting another operation");
  }
  prompt(text: string, options: { readonly signal?: AbortSignal; readonly clientRequestId?: string; readonly images?: readonly NativeImageInput[] } = {}): AMCNativeTurn {
    this.assertUsable(); return this.client.promptSession(this.sessionId, text, options.signal, options.images, options.clientRequestId);
  }
  /** @experimental Ordered text and image parts (amc-image-input@2). */ promptParts(parts: readonly NativeInputPart[], options: { readonly signal?: AbortSignal; readonly clientRequestId?: string } = {}): AMCNativeTurn {
    this.assertUsable(); return this.client.promptSessionParts(this.sessionId, parts, options.signal, options.clientRequestId);
  }
  /** @experimental Ordered audio parts (amc-audio-input@1). */ promptAudioParts(parts: readonly NativeAudioPart[], options: { readonly signal?: AbortSignal; readonly clientRequestId?: string } = {}): AMCNativeTurn {
    this.assertUsable(); return this.client.promptSessionAudioParts(this.sessionId, parts, options.signal, options.clientRequestId);
  }
  /** Withdraw one pending message without cancelling the active turn or clearing a queue. */
  withdraw(messageId: string): Promise<boolean> { this.assertUsable(); return this.client.withdrawSubmission(this.sessionId, messageId); }
  /** Closing the owned agent seals all its sessions before a fresh verifier reads the ledger. */
  async closeAndVerify(): Promise<AMCNativeReceipt> {
    this.assertUsable();
    await this.client.close();
    return this.client.verifySession(this.sessionId);
  }
  /** Relinquish the signed writer without sealing, for a later verified session load. */
  release(): Promise<void> {
    if (this.released) return Promise.resolve();
    if (this.releasePromise) return this.releasePromise;
    this.releasePromise = this.client.releaseSession(this.sessionId).then(() => { this.released = true; }, error => {
      this.releasePromise = undefined; throw error;
    });
    return this.releasePromise;
  }
}
interface PendingRequest {
  readonly loadingSessionId?: string;
  readonly promptSessionId?: string;
  readonly resolve: (value: JsonObject) => void;
  readonly reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

/** Local operator client. This spawns the governed ACP runtime; it does not turn a bridge lease into execution authority. @public */
export class AMCNativeClient {
  readonly workspace: string;
  readonly protocolVersion = 1;
  agentInfo: Readonly<Record<string, unknown>> = {};
  capabilities: Readonly<Record<string, unknown>> = {};
  private negotiatedCapabilities: Readonly<JsonObject> = Object.freeze({});
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly command: readonly [string, ...string[]];
  private readonly env: NodeJS.ProcessEnv;
  private readonly agentId: string;
  private readonly timeout: number;
  private readonly limits: Required<AMCNativeEventBufferOptions>;
  private readonly resyncOnOverflow: boolean;
  private readonly promptReplies = new Set<string>();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly sessions = new Set<string>();
  private readonly turns = new Map<string, AMCNativeTurn>();
  /** The running turn's clock per session, which a person-wait notice stops and restarts. */
  private readonly clocks = new Map<string, NativeTurnClock>();
  /** Whether the runtime agreed at initialize to send person-wait notices; none is admitted otherwise (review M1-1). */
  private personWaits = false;
  private readonly personWaitCheck: ((sessionId: string, wait: PersonWait) => boolean) | undefined;
  private readonly studio: StudioTurn;
  private readonly loading = new Map<string, { updates: AMCNativeUpdate[]; bytes: number }>();
  private readonly releasing = new Set<string>();
  private nextId = 1;
  private buffer: Buffer = Buffer.alloc(0);
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });
  private readonly outbound: { readonly line: string; readonly bytes: number }[] = [];
  private outboundBytes = 0;
  private writeBlocked = false;
  private fatal: Error | undefined;
  private closing = false;
  private closed = false;
  private exitDetails: Readonly<{ exitCode: number | null; signal: NodeJS.Signals | null }> | undefined;
  private closePromise: Promise<void> | undefined;
  private readonly childClosed: Promise<void>;

  /**
   * True only after Node observed the owned ACP child's actual close event.
   * A timeout, requested cancellation or a broken pipe is not process closure.
   * This says nothing about a signed release, task success, or tool side effects.
   */
  get processClosed(): boolean { return this.closed; }
  get closedProcessId(): number | undefined { return this.closed ? this.child.pid : undefined; }
  /** Actual close-event details, also available when an earlier pipe error caused failure. */
  get processExit(): Readonly<{ exitCode: number | null; signal: NodeJS.Signals | null }> | undefined { return this.exitDetails; }
  get state(): "open" | "closing" | "closed" | "failed" {
    return this.fatal ? "failed" : this.closed ? "closed" : this.closing ? "closing" : "open";
  }

  private constructor(options: AMCNativeClientOptions) {
    if (typeof options.workspace !== "string" || !options.workspace.trim() || options.workspace.includes("\0")) {
      throw new AMCNativeInputError("Choose an explicit native workspace directory");
    }
    if (typeof options.provider !== "string" || !options.provider.trim() || options.provider.includes("\0")
      || (options.model !== undefined && (typeof options.model !== "string" || !options.model.trim() || options.model.includes("\0")))
      || (options.provider !== "stub" && !options.model)) {
      throw new AMCNativeInputError("Choose an explicit provider and an accessible model; stub is a local demonstration.");
    }
    // Refused here, before a child exists, with the same provider-honest rule the child applies (its contract re-validates).
    reasoningParamsFor(options.provider, options, { maxTokens: options.maxTokens ?? 512, ...(options.tools === undefined ? {} : { tools: options.tools }) });
    // The child reports its physical process.cwd(). Pin that same directory,
    // so an authorized symlink alias is not mistaken for a second root.
    this.workspace = realpathSync(resolve(options.workspace));
    this.personWaitCheck = studioPersonWaitCheck(options); this.studio = studioTurn(options); letStudioAsk(this, (method, params) => this.request(method, params));
    this.timeout = options.timeoutMs ?? 120_000;
    if (!Number.isSafeInteger(this.timeout) || this.timeout <= 0 || this.timeout > 2_147_483_647) {
      throw new AMCNativeInputError("timeoutMs must be a positive integer no greater than 2147483647");
    }
    this.limits = eventLimits(options.eventBuffer);
    if (options.resyncOnOverflow !== undefined && typeof options.resyncOnOverflow !== "boolean") throw new AMCNativeInputError("resyncOnOverflow must be a boolean");
    this.resyncOnOverflow = options.resyncOnOverflow === true;
    for (const bound of [options.maxTokens, options.maxSteps]) {
      if (bound !== undefined && (!Number.isSafeInteger(bound) || bound <= 0)) throw new Error("Native token/step bounds must be positive integers");
    }
    const command = options.command ?? [process.execPath, fileURLToPath(new URL("../cli.js", import.meta.url))];
    if (!Array.isArray(command) || command.length === 0 || typeof command[0] !== "string" || !command[0].trim()
      || Array.from(command).some(value => typeof value !== "string" || value.includes("\0"))) {
      throw new AMCNativeInputError("command must contain an executable followed by string arguments, without a shell");
    }
    // The cold verifier must use the very same pinned executable, even if the caller edits its options array.
    this.command = Object.freeze([...command]) as readonly [string, ...string[]];
    const launch = nativeSdkLaunch(options);
    this.env = launch.env;
    this.agentId = options.agentId ?? "default";
    const args = [...this.command.slice(1), "acp", "--provider", options.provider];
    for (const [flag, value] of [["--model", options.model], ["--credential", options.credential],
      ["--base-url", options.baseUrl], ["--agent-id", options.agentId], ["--tools", options.tools],
      ["--expected-tools-digest", options.expectedToolsDigest],
      ["--validation-config", options.validationConfig], ["--validation-config-sha256", options.validationConfigSha256],
      ["--validation-repair", options.validationRepair],
      ["--approval-mode", options.approvalMode],
      ["--approve-tools", options.approveTools], ["--approve-risk", options.approveRisk],
      ["--credentials-home", options.credentialsHome], ["--credentials-file", options.credentialsFile], ["--credentials-mode", options.credentialsMode],
      ["--thinking", options.thinking], ["--reasoning-effort", options.reasoningEffort], ["--thinking-budget", options.thinkingBudget], ["--command-minutes", options.commandMinutes], ["--command-output-kb", options.commandOutputKb],
      ["--cache-retention", options.cacheRetention], ["--max-retries", options.maxRetries], ["--retry-max-delay", options.retryMaxDelayMs], ["--retry-max-provider-delay", options.retryMaxProviderDelayMs ?? options.retryMaxDelayMs ?? 10_000],
      ["--max-tokens", options.maxTokens], ["--max-steps", options.maxSteps], ["--input-bytes", options.inputBytes], ["--context-window", options.contextWindow], ["--compact-threshold", options.compactThreshold], ["--keep-recent-steps", options.keepRecentSteps]] as const) {
      if (value !== undefined) args.push(flag, String(value));
    }
    if (options.toolNames !== undefined) {
      const names = toolNamesSchema.safeParse(options.toolNames);
      if (options.tools !== "workspace" || !options.expectedToolsDigest || !names.success)
        throw new AMCNativeInputError("Select one or more distinct tools from a pinned workspace policy.");
      for (const name of names.data) args.push("--workspace-tool", name);
    }
    args.push(...launch.moreArgs);
    for (const [flag, on] of [["--unsafe-unconfined-shell", options.allowUnconfinedShell], ["--trust-workspace", options.trustWorkspace], ["--no-auto-compact", options.autoCompact === false]] as const) if (on === true) args.push(flag);
    if (options.validate !== undefined) {
      if (!Array.isArray(options.validate) || options.validate.length < 1 || options.validate.length > 8
        || new Set(options.validate).size !== options.validate.length
        || options.validate.some(id => typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(id))) throw new AMCNativeInputError("Select one through eight distinct public validation check IDs.");
      for (const id of options.validate) args.push("--validate", id);
    }
    if ((options.validate !== undefined || options.validationConfigSha256 !== undefined || options.validationRepair !== undefined) && !options.validationConfig) throw new Error("Public validation requires an explicit operator config file.");
    this.child = spawn(this.command[0], args, { cwd: this.workspace, env: this.env, stdio: launch.stdio, shell: false }) as ChildProcessWithoutNullStreams;
    launch.handoff(this.child, error => this.fail(error));
    this.childClosed = new Promise((resolve_) => {
      this.child.once("close", (code, signal) => { this.closed = true; resolve_();
        this.exitDetails = Object.freeze({ exitCode: code, signal });
        if (this.buffer.length) this.fail(new AMCNativeProtocolError("native agent closed with an incomplete protocol frame"));
        else if (!this.closing || this.pending.size > 0 || code !== 0 || signal !== null) {
          this.fail(new AMCNativeProcessError("native agent closed unexpectedly or before all requests completed", code, signal));
        }
      });
    });
    this.child.stdout.on("data", (chunk: Buffer) => this.ingest(chunk));
    this.child.stdout.on("error", () => this.fail(new AMCNativeProtocolError("native agent output failed")));
    this.child.stdout.once("end", () => {
      if (!this.closing && !this.closed) this.fail(new AMCNativeProtocolError("native agent output closed before client shutdown"));
    });
    forwardNativeShellWarnings(this.child.stderr, () => Boolean(this.fatal || this.closed), error => this.fail(error));
    this.child.stderr.on("error", () => { /* Diagnostics are not execution or evidence authority. */ });
    this.child.on("error", () => this.fail(new AMCNativeProtocolError("could not start the installed AMC runtime")));
    this.child.stdin.on("error", () => this.fail(new AMCNativeProtocolError("native agent input closed")));
    this.child.stdin.on("drain", () => { this.writeBlocked = false; this.flushWrites(); });
  }

  static async start(options: AMCNativeClientOptions): Promise<AMCNativeClient> {
    if (!object(options)) throw new AMCNativeInputError("Native client options must be an object");
    const signal = options.startupSignal;
    assertSignal(signal);
    if (signal?.aborted) throw new AMCNativeCancelledError("native client startup was cancelled");
    const client = new AMCNativeClient(options);
    const abort = () => client.fail(new AMCNativeCancelledError("native client startup was cancelled"));
    try {
      signal?.addEventListener("abort", abort, { once: true });
      const result = await client.request("initialize", { protocolVersion: 1,
        clientCapabilities: { _meta: { "dev.agentmaturity.amc": { currentPlanUpdates: "amc-current-plan-v1", steerPromptId: true,
          personWaits: { format: PERSON_WAIT_FORMAT, heartbeatMs: personWaitHeartbeatMs(client.timeout) }, ...studioCapabilities(client.studio) } } } })
        .catch((error: unknown) => { throw asStartupRefusal(error); });
      if (result.protocolVersion !== 1 || !object(result.agentInfo) || result.agentInfo.name !== "agent-maturity-compass"
        || !object(result.agentCapabilities)) throw new AMCNativeProtocolError("unsupported native agent identity or protocol");
      const meta = result.agentCapabilities._meta, extension = object(meta) ? meta["dev.agentmaturity.amc"] : undefined;
      if (!object(extension) || extension.executionApi !== EXECUTION_API_VERSION) {
        throw new AMCNativeProtocolError(`the runtime does not speak execution API v${EXECUTION_API_VERSION}; use the AMC CLI from this same package`);
      }
      if (signal?.aborted) throw new AMCNativeCancelledError("native client startup was cancelled");
      client.assertAvailable();
      if (options.resyncOnOverflow === true && (extension.sessionEventPage !== SESSION_PAGE_FORMAT || extension.committedTurn !== COMMITTED_TURN_FORMAT)) {
        throw new AMCNativeRefusedError(-32601, "Committed overflow recovery requires session pages and committed turn references");
      }
      client.personWaits = extension.personWaits === PERSON_WAIT_FORMAT;
      client.agentInfo = freezeJson(result.agentInfo);
      client.negotiatedCapabilities = freezeJson(result.agentCapabilities);
      client.capabilities = client.negotiatedCapabilities;
      return client;
    } catch (error) { await client.close(); throw error; }
    finally { signal?.removeEventListener("abort", abort); }
  }

  async newSession(): Promise<AMCNativeSession> {
    // Reviewed MCP servers mount at session/new; a refused mount carries the startup refusal code.
    return this.adopt(await this.request("session/new", { cwd: this.workspace, mcpServers: [] }).catch((error: unknown) => { throw asStartupRefusal(error); }));
  }

  /**
   * fork (P2-13), the CLI's --fork-from: a new session whose signed open row names the parent's verified final row. It
   * starts with no inherited model context, or with the `whole` conversation (session/fork). The parent is never written.
   */
  async forkSession(parentSessionId: string, whole = false): Promise<AMCNativeSession> {
    this.assertAvailable();
    if (!whole && this.extension().lineageFork !== "verified-parent-reference") throw new AMCNativeRefusedError(-32601, "This installed runtime does not support lineage forks.");
    if (typeof parentSessionId !== "string" || !parentSessionId.trim()) throw new AMCNativeInputError("Choose the session to fork");
    return this.adopt(await this.request(whole ? "session/fork" : "_amc/session/fork", { sessionId: parentSessionId, cwd: this.workspace, mcpServers: [], ...(whole ? {} : studioForkWords(this.studio, this.extension())) }));
  }

  private extension(): JsonObject {
    const meta = this.negotiatedCapabilities._meta, extension = object(meta) ? meta["dev.agentmaturity.amc"] : undefined;
    return object(extension) ? extension : {};
  }

  private adopt(result: JsonObject): AMCNativeSession {
    this.assertAvailable();
    if (typeof result.sessionId !== "string" || !result.sessionId.trim() || this.sessions.has(result.sessionId)
      || this.loading.has(result.sessionId)) {
      const error = new AMCNativeProtocolError("native agent returned an invalid or repeated session identity");
      this.fail(error); throw error;
    }
    const orphanSessions = readSessionOrphanNotice(result, error => this.fail(error));
    this.sessions.add(result.sessionId);
    return new AMCNativeSession(this, result.sessionId, [], orphanSessions);
  }
  /** A peer must advertise verified loading. Never substitute a new session for a failed resume. `withoutHistory`: checked, and not sent. */
  async resumeSession(sessionId: string, options: { readonly withoutHistory?: boolean } = {}): Promise<AMCNativeSession> {
    this.assertAvailable();
    if (this.negotiatedCapabilities.loadSession !== true) throw new AMCNativeRefusedError(-32601,
      "This installed ACP runtime does not support session loading. Use the native CLI resume workflow.");
    if (typeof sessionId !== "string" || !sessionId.trim() || this.sessions.has(sessionId)) {
      throw new AMCNativeInputError("Choose an existing session not already open in this client");
    }
    if (this.loading.has(sessionId)) throw new Error("Session loading is already in progress");
    const history = { updates: [] as AMCNativeUpdate[], bytes: 0 };
    this.loading.set(sessionId, history);
    try {
      const loaded = await this.request("session/load", { sessionId, cwd: this.workspace, mcpServers: [], ...(options.withoutHistory ? { _meta: { "dev.agentmaturity.amc": { withoutHistory: true } } } : {}) });
      this.assertAvailable();
      const orphanSessions = readSessionOrphanNotice(loaded);
      this.sessions.add(sessionId);
      return new AMCNativeSession(this, sessionId, Object.freeze([...history.updates]), orphanSessions);
    } catch (error) {
      if (error instanceof AMCNativeProtocolError) this.fail(error);
      throw error;
    } finally { this.loading.delete(sessionId); }
  }
  /** Read signed committed history without loading, resuming or claiming its writer. */
  readSessionPage(sessionId: string, options: AMCNativeReadPageOptions = {}): Promise<AMCNativeSessionPage> {
    return this.readPage(sessionId, options);
  }

  private async readPage(sessionId: string, options: AMCNativeReadPageOptions = {}, timeoutMs = this.timeout): Promise<AMCNativeSessionPage> {
    this.assertAvailable();
    const params = sessionPageParams(sessionId, options);
    if (this.extension().sessionEventPage !== SESSION_PAGE_FORMAT) throw new AMCNativeRefusedError(-32601,
      "This installed runtime does not support committed session pages");
    return admitSessionUpdatePage(await this.request("_amc/session/events", params, timeoutMs), sessionId, this.agentId);
  }

  /** Drain one fixed snapshot with bounded retention. Save resumeCursor to read later committed appends. */
  readSessionPages(sessionId: string, options: AMCNativeReadPageOptions = {}): AsyncIterableIterator<AMCNativeSessionPage> {
    return iterateSessionPages(page => this.readPage(sessionId, page), options);
  }

  /** Withdraw exactly one pending message in an owned session. */
  async withdrawSubmission(sessionId: string, messageId: string): Promise<boolean> {
    this.assertAvailable();
    if (!validClientRequestId(messageId)) throw new AMCNativeInputError("messageId must name one exact queued message");
    if (!this.sessions.has(sessionId) || this.releasing.has(sessionId)) throw new AMCNativeInputError("Submission withdrawal requires an owned usable session");
    if (this.extension().withdrawSubmission !== true) throw new AMCNativeRefusedError(-32601, "This runtime does not support individual submission withdrawal");
    const result = await this.request("_amc/session/withdraw", { sessionId, messageId });
    if (typeof result.withdrawn !== "boolean") throw new AMCNativeProtocolError("native withdrawal returned an invalid outcome");
    return result.withdrawn;
  }

  /** Read-only per-mount status of an owned session's reviewed MCP servers; never probes, mounts or closes one. */
  async mcpStatus(sessionId: string): Promise<AMCNativeMcpStatus> {
    this.assertAvailable();
    if (!this.sessions.has(sessionId) || this.releasing.has(sessionId)) throw new AMCNativeInputError("MCP status requires an owned usable session");
    if (this.extension().mcpStatus !== NATIVE_MCP_STATUS_FORMAT) throw new AMCNativeRefusedError(-32601, "This runtime does not report per-mount MCP status");
    const status = admitNativeMcpStatus(await this.request("_amc/session/mcp", { sessionId }));
    if (!status) throw new AMCNativeProtocolError("native MCP status returned an invalid projection");
    return status;
  }

  /** @internal */
  async releaseSession(sessionId: string): Promise<void> {
    this.assertAvailable();
    if (!this.sessions.has(sessionId)) throw new Error("Session is not owned by this client");
    if (this.turns.has(sessionId)) throw new Error("Wait for the active prompt before releasing its writer");
    if (this.releasing.has(sessionId)) throw new Error("Writer release is already in progress");
    if (this.extension().releaseSession !== true) {
      throw new AMCNativeRefusedError(-32601, "This installed runtime does not support resumable writer release");
    }
    this.releasing.add(sessionId);
    try {
      await this.request("_amc/session/release", { sessionId });
      this.sessions.delete(sessionId);
    } finally { this.releasing.delete(sessionId); }
  }

  /** @internal */
  promptSession(sessionId: string, text: string, signal?: AbortSignal, images?: readonly NativeImageInput[], clientRequestId?: string): AMCNativeTurn {
    this.assertPromptSlot(sessionId, signal);
    if (typeof text !== "string" || Buffer.from(text, "utf8").toString("utf8") !== text) {
      throw new AMCNativeInputError("Prompt text must be a losslessly representable UTF-8 string");
    }
    const imageBlocks = nativeImagesToAcp(images);
    if (!text.trim() && !imageBlocks.length) throw new Error("A prompt must contain text or a supported image");
    const capabilities = this.negotiatedCapabilities.promptCapabilities;
    if (imageBlocks.length && (!object(capabilities) || capabilities.image !== true)) {
      throw new AMCNativeRefusedError(-32602, "The selected ACP runtime does not advertise image input; choose a supported route or remove the images. No fallback was used.");
    }
    return this.submitPrompt(sessionId, [{ type: "text", text }, ...imageBlocks], signal, undefined, clientRequestId);
  }

  /** @internal */
  promptSessionParts(sessionId: string, parts: readonly NativeInputPart[], signal?: AbortSignal, clientRequestId?: string): AMCNativeTurn {
    this.assertPromptSlot(sessionId, signal);
    const blocks = nativePartsToAcp(parts); // Synchronous original-byte snapshot.
    const meta = this.negotiatedCapabilities._meta;
    const extension = object(meta) ? meta["dev.agentmaturity.amc"] : undefined;
    const capabilities = this.negotiatedCapabilities.promptCapabilities;
    if (!object(extension) || extension.orderedImageInput !== NATIVE_ORDERED_INPUT_FORMAT
        || !object(capabilities) || capabilities.image !== true) {
      throw new AMCNativeRefusedError(-32602, "The selected ACP runtime does not advertise amc-image-input@2; ordered content was not submitted or flattened.");
    }
    return this.submitPrompt(sessionId, blocks, signal, NATIVE_ORDERED_INPUT_FORMAT, clientRequestId);
  }

  private assertPromptSlot(sessionId: string, signal?: AbortSignal): void {
    this.assertAvailable();
    assertSignal(signal);
    if (!this.sessions.has(sessionId)) throw new Error("Session is not owned by this client");
    if (this.releasing.has(sessionId)) throw new Error("Wait for writer release before starting another operation");
    if (this.turns.has(sessionId)) throw new Error("A prompt is already active in this session");
    if (signal?.aborted) throw new AMCNativeCancelledError("Prompt was cancelled before submission");
  }

  /** @internal Exact version negotiation precedes submission; snapshot precedes async work. */
  promptSessionAudioParts(sessionId: string, parts: readonly NativeAudioPart[], signal?: AbortSignal, clientRequestId?: string): AMCNativeTurn {
    this.assertPromptSlot(sessionId, signal);
    const blocks = nativeAudioPartsToAcp(parts);
    const capabilities = this.negotiatedCapabilities.promptCapabilities;
    if (!advertisesNativeAudio(this.negotiatedCapabilities) || (blocks.some(block => block.type === "image")
        && (!object(capabilities) || capabilities.image !== true))) {
      throw new AMCNativeRefusedError(-32602, "The selected ACP runtime does not advertise the exact amc-audio-input@1 Gemini v2/WAV contract; original content was not submitted, flattened or converted.");
    }
    return this.submitPrompt(sessionId, blocks, signal, NATIVE_AUDIO_INPUT_FORMAT, clientRequestId);
  }

  private submitPrompt(sessionId: string, prompt: readonly AcpPromptBlock[], signal?: AbortSignal, inputFormat?: typeof NATIVE_ORDERED_INPUT_FORMAT | typeof NATIVE_AUDIO_INPUT_FORMAT, clientRequestId?: string): AMCNativeTurn {
    if (signal?.aborted) throw new AMCNativeCancelledError("Prompt was cancelled before submission");
    if (clientRequestId !== undefined) {
      if (!validClientRequestId(clientRequestId)) throw new AMCNativeInputError("clientRequestId must be 1 through 128 visible ASCII characters");
      if (this.extension().clientRequestIds !== true) throw new AMCNativeRefusedError(-32601, "This runtime does not support durable client request identities");
    }
    const extension = { ...(inputFormat === undefined ? {} : { inputFormat }), ...(clientRequestId === undefined ? {} : { clientRequestId }) };
    // The total deadline leaves out time the turn waited on a person (the clock stops for it).
    const turnTimeout = this.studio.turnTimeoutMs ?? this.timeout, deadline = performance.now() + turnTimeout;
    const clock = new NativeTurnClock(personWaitHeartbeatMs(this.timeout), personWaitCeilingMs(this.workspace));
    let promptId: number | undefined, beforeCursor: string | undefined, beforeHead = -1, beforeTurn = 0;
    let cancelBeforeSubmit = false, cancelRecovery = false;
    const turn: AMCNativeTurn = new AMCNativeTurn(sessionId, () => {
      // A reply may already have retired this turn while the caller is waking
      // from its final update. Do not cancel a subsequent turn with the same ID.
      if (this.turns.get(sessionId) !== turn) return;
      if (promptId === undefined) { cancelBeforeSubmit = true; return; }
      if (this.promptReplies.has(sessionId)) { cancelRecovery = true; return; }
      try { this.notify("session/cancel", { sessionId }); }
      catch (error) { this.fail(asError(error)); throw error; }
    }, this.limits, this.resyncOnOverflow, async text => {
      if (promptId === undefined || this.turns.get(sessionId) !== turn || this.promptReplies.has(sessionId)) return null;
      this.assertAvailable();
      const steering = this.extension();
      if (steering.steerTurn !== true) throw new AMCNativeRefusedError(-32601, "This runtime does not support active turn steering.");
      const method = "_amc/session/steer", params = { sessionId, text, ...(steering.steerPromptId === true ? { promptId } : {}) };
      if (Buffer.byteLength(text) > MAX_WIRE_LINE_BYTES || Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: this.nextId, method, params })) > MAX_WIRE_LINE_BYTES) {
        return { status: "refused", turn: null, reason: "Steering text exceeds the ACP transport limit." };
      }
      return this.request(method, params, null); // answered when the turn reads it or ends; the turn's clock covers liveness
    });
    this.turns.set(sessionId, turn);
    const abort = () => turn.cancel();
    try { signal?.addEventListener("abort", abort, { once: true }); }
    catch (error) { this.turns.delete(sessionId); turn.fail(asError(error)); throw error; }
    const settle = () => {
      if (this.turns.get(sessionId) === turn) this.turns.delete(sessionId);
      if (this.clocks.get(sessionId) === clock) this.clocks.delete(sessionId);
      this.promptReplies.delete(sessionId);
      signal?.removeEventListener("abort", abort);
    };
    const budget = (preflight: boolean): number => remainingTurnBudget(deadline + clock.waited(), preflight ? cancelBeforeSubmit : cancelRecovery);
    const pages = (preflight: boolean, cursor?: string) => iterateSessionPages(async options => {
      const page = await this.readPage(sessionId, options, budget(preflight));
      budget(preflight); return page;
    }, cursor === undefined ? {} : { cursor });
    const dispatch = (): Promise<JsonObject> => {
      if (signal?.aborted || turn.state === "cancel-requested") return Promise.reject(new AMCNativeCancelledError("Prompt was cancelled before submission"));
      const timeoutMs = this.resyncOnOverflow ? budget(true) : turnTimeout;
      promptId = this.nextId; this.clocks.set(sessionId, clock);
      return this.request("session/prompt", { sessionId, prompt,
        ...(Object.keys(extension).length === 0 ? {} : { _meta: { "dev.agentmaturity.amc": extension } }) }, timeoutMs, clock);
    };
    const prepare = async (): Promise<JsonObject> => {
      for await (const page of pages(true)) {
        beforeCursor = page.resumeCursor; beforeHead = page.headSeq; beforeTurn = page.state.turn.number ?? 0;
      }
      if (beforeCursor === undefined) throw new AMCNativeProtocolError("Committed recovery could not establish its pre-prompt cursor");
      return dispatch();
    };
    void (this.resyncOnOverflow ? prepare() : dispatch()).then(async result => {
      try {
        if (this.fatal) { turn.fail(this.fatal); return; }
        const reference = this.resyncOnOverflow ? committedTurnFromResult(result, beforeHead, beforeTurn) : undefined;
        let recovered: { text: string; cursor: string } | undefined;
        if (turn.resyncRequired) {
          if (beforeCursor === undefined || reference === undefined) throw new AMCNativeProtocolError("Committed recovery has no pre-prompt cursor or prompt seal");
          let text = "", cursor = beforeCursor, bytes = 0, first = true;
          for await (const page of pages(false, beforeCursor)) {
            assertRecoveryPage(page, reference, beforeHead, first); first = false;
            cursor = page.resumeCursor;
            for (const { seq, update } of page.updates) {
              if (seq > reference.seq) continue;
              if (update.sessionUpdate !== "agent_message_chunk" || !object(update.content) || update.content.type !== "text") continue;
              const chunk = update.content.text as string;
              bytes += Buffer.byteLength(chunk);
              if (bytes > this.limits.maxBytes) throw new AMCNativeLimitError("turn-bytes", this.limits.maxBytes);
              text += chunk;
            }
          }
          if (first || !text.startsWith(turn.retainedTextPrefix)) throw new AMCNativeProtocolError("Committed recovery does not match the retained live text prefix");
          budget(false);
          recovered = { text, cursor };
        }
        turn.finish(result, recovered);
      } catch (error) { const failure = asError(error); turn.fail(failure); if (!(failure instanceof AMCNativeCancelledError)) this.fail(failure); }
      finally { settle(); }
    }, (error: Error) => { settle(); turn.fail(error); });
    return turn;
  }

  private assertAvailable(): void {
    if (this.fatal) throw this.fatal;
    if (this.closing || this.closed) throw new AMCNativeProtocolError("native client is closed");
  }

  private write(frame: JsonObject): void {
    this.assertAvailable();
    const line = JSON.stringify(frame) + "\n";
    const bytes = Buffer.byteLength(line), most = inputFrameBytes(this.extension().limits);
    if (bytes - 1 > most) throw new AMCNativeProtocolError(`native request exceeds the ACP ingress frame limit (${most / 1024} KiB including JSON/base64 overhead)`);
    if (this.outbound.length >= MAX_WRITE_QUEUE_FRAMES) throw new AMCNativeLimitError("write-queue", MAX_WRITE_QUEUE_FRAMES);
    if (this.outboundBytes + this.child.stdin.writableLength + bytes > MAX_WRITE_QUEUE_BYTES) {
      throw new AMCNativeLimitError("write-queue", MAX_WRITE_QUEUE_BYTES);
    }
    this.outbound.push({ line, bytes }); this.outboundBytes += bytes;
    this.flushWrites();
  }

  private flushWrites(): void {
    if (this.fatal || this.closed) return;
    try {
      while (!this.writeBlocked && this.outbound.length) {
        const frame = this.outbound.shift()!; this.outboundBytes -= frame.bytes;
        this.writeBlocked = !this.child.stdin.write(frame.line, (error?: Error | null) => {
          if (error) this.fail(new AMCNativeProtocolError("native agent input write failed"));
        });
        if (this.fatal) return;
      }
      if (this.closing && !this.outbound.length && !this.child.stdin.writableEnded) this.child.stdin.end();
    } catch { this.fail(new AMCNativeProtocolError("native agent input write failed")); }
  }

  /** `timeoutMs` null: no timer of its own; a `clock` (session/prompt) counts work and stops for waits on a person. */
  private request(method: string, params: JsonObject, timeoutMs: number | null = this.timeout, clock?: NativeTurnClock): Promise<JsonObject> {
    if (this.pending.size >= 32) return Promise.reject(new AMCNativeProtocolError("too many native requests are outstanding"));
    const id = this.nextId++;
    return new Promise((resolve_, reject) => {
      const entry: PendingRequest = { resolve: resolve_, reject,
        ...(method === "session/load" && typeof params.sessionId === "string" ? { loadingSessionId: params.sessionId } : {}),
        ...(method === "session/prompt" && typeof params.sessionId === "string" ? { promptSessionId: params.sessionId } : {}) };
      this.pending.set(id, entry);
      if (clock) clock.start(timeoutMs ?? this.timeout, handle => { clearTimeout(entry.timer); entry.timer = handle; },
        error => this.fail(error), this.studio.cancelOnWorkLimit);
      else if (timeoutMs !== null) entry.timer = setTimeout(() => this.fail(new AMCNativeProtocolError(`native request timed out: ${method}`)), timeoutMs);
      try { this.write({ jsonrpc: "2.0", id, method, params }); }
      catch (error) { clearTimeout(entry.timer); this.pending.delete(id); reject(error); }
    });
  }

  private notify(method: string, params: JsonObject): void {
    this.write({ jsonrpc: "2.0", method, params });
  }

  private ingest(chunk: Buffer): void {
    if (this.fatal) return;
    try {
      this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;
      let newline: number;
      while ((newline = this.buffer.indexOf(10)) !== -1) {
        const bytes = this.buffer.subarray(0, newline); this.buffer = this.buffer.subarray(newline + 1);
        if (bytes.length > MAX_FRAME_BYTES) throw new Error("frame limit");
        const line = this.decoder.decode(bytes);
        if (!line.trim()) continue;
        const frame: unknown = JSON.parse(line);
        if (!object(frame) || frame.jsonrpc !== "2.0") throw new Error("invalid frame");
        if (frame.method === "session/update" && frame.id === undefined) {
          if (!object(frame.params) || typeof frame.params.sessionId !== "string" || !object(frame.params.update)
            || typeof frame.params.update.sessionUpdate !== "string") throw new Error("invalid update");
          const turn = this.promptReplies.has(frame.params.sessionId) ? undefined : this.turns.get(frame.params.sessionId);
          const loading = this.loading.get(frame.params.sessionId);
          if (!turn && !loading) throw new Error("unowned update");
          const update = frame.params.update;
          if (!UPDATE_KINDS.has(update.sessionUpdate as string)) throw new Error("unsupported update kind");
          if (update.sessionUpdate === "plan" && this.extension().currentPlanUpdates !== "amc-current-plan-v1") throw new Error("unnegotiated current plan update");
          if (update.sessionUpdate === "plan" && !validPlanUpdate(update)) throw new Error("invalid plan update");
          if (["agent_message_chunk", "user_message_chunk"].includes(update.sessionUpdate as string)) {
            if (!object(update.content)) throw new Error("invalid message update");
            if (loading && update.sessionUpdate === "user_message_chunk" && update.content.type === "image") {
              const capabilities = this.negotiatedCapabilities.promptCapabilities;
              if (!object(capabilities) || capabilities.image !== true) throw new Error("unnegotiated image history");
              materializeAcpImages([update.content as unknown as AcpPromptBlock]);
            } else if (loading && update.sessionUpdate === "user_message_chunk" && update.content.type === "audio") {
              if (!advertisesNativeAudio(this.negotiatedCapabilities)) throw new Error("unnegotiated audio history");
              materializeAcpAudio(update.content as unknown as AcpPromptBlock);
            } else if (update.content.type !== "text" || typeof update.content.text !== "string") throw new Error("invalid text update");
            if (!loading && update.sessionUpdate === "user_message_chunk") throw new Error("unsolicited user update");
          }
          if (["tool_call", "tool_call_update"].includes(update.sessionUpdate as string)
            && (typeof update.toolCallId !== "string" || !update.toolCallId
              || (update.status !== undefined && !["pending", "in_progress", "completed", "failed"].includes(update.status as string)))) {
            throw new Error("invalid tool update");
          }
          const event = { sessionId: frame.params.sessionId, update: update as AMCNativeUpdate["update"] };
          if (loading) {
            if (loading.updates.length >= this.limits.maxEvents) throw new AMCNativeLimitError("history-events", this.limits.maxEvents);
            const bytes = Buffer.byteLength(JSON.stringify(event));
            if (loading.bytes + bytes > this.limits.maxBytes) throw new AMCNativeLimitError("history-bytes", this.limits.maxBytes);
            loading.bytes += bytes;
            loading.updates.push(freezeJson(event));
          } else { turn!.receive(event); }
          continue;
        }
        if (frame.method === PERSON_WAIT_METHOD && frame.id === undefined) {
          // Not negotiated, or for no running turn of this client: ignored, and the work clock keeps running.
          const notice = admitPersonWait(frame.params), clock = notice !== null && this.personWaits ? this.clocks.get(notice.sessionId) : undefined;
          if (clock !== undefined) clock.notice(notice!.wait, notice!.wait === null || notice!.wait === "invalid" || (this.personWaitCheck?.(notice!.sessionId, notice!.wait) ?? true));
          continue;
        }
        if (takeLiveText(this.studio, frame)) continue;
        if (typeof frame.id !== "number" || !Number.isSafeInteger(frame.id) || frame.method !== undefined) throw new Error("unsolicited frame");
        const pending = this.pending.get(frame.id);
        if (!pending || (frame.result === undefined) === (frame.error === undefined)) throw new Error("uncorrelated reply");
        // End the replay window on the reader, not a later promise continuation:
        // a late image in the same pipe chunk must not become accepted history.
        if (pending.loadingSessionId !== undefined) this.loading.delete(pending.loadingSessionId);
        // Likewise retire a prompt on the reader, on success AND refusal. A
        // same-chunk late update must never become output of this or a later turn.
        if (pending.promptSessionId !== undefined) { this.promptReplies.add(pending.promptSessionId); this.clocks.delete(pending.promptSessionId); }
        if (frame.error !== undefined) {
          if (!object(frame.error) || !Number.isInteger(frame.error.code) || typeof frame.error.message !== "string") throw new Error("invalid error");
          clearTimeout(pending.timer); this.pending.delete(frame.id);
          const refusal = new AMCNativeRefusedError(frame.error.code as number, frame.error.message, frame.error.data);
          if (pending.promptSessionId !== undefined) this.turns.get(pending.promptSessionId)?.fail(refusal);
          pending.reject(refusal);
        } else {
          if (!object(frame.result)) throw new Error("invalid result");
          clearTimeout(pending.timer); this.pending.delete(frame.id); pending.resolve(frame.result);
        }
      }
      if (this.buffer.length > MAX_FRAME_BYTES) throw new Error("unterminated frame limit");
    } catch (error) {
      this.fail(error instanceof AMCNativeProtocolError ? error : new AMCNativeProtocolError("native agent emitted an invalid or uncorrelated protocol frame"));
    }
  }

  private fail(error: Error): void {
    if (this.fatal) return;
    this.fatal = error;
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
    for (const turn of this.turns.values()) turn.fail(error);
    this.turns.clear(); this.clocks.clear(); this.promptReplies.clear(); this.loading.clear();
    this.outbound.length = 0; this.outboundBytes = 0; this.buffer = Buffer.alloc(0);
    this.child.stdin.destroy();
    if (!this.closed) this.child.kill("SIGTERM");
    // A broken peer cannot leave an orphan merely because the consumer has not reached finally yet.
    void this.close();
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    // Publish the promise before cancellation callbacks can re-enter close().
    let resolveClose!: () => void, rejectClose!: (error: unknown) => void;
    this.closePromise = new Promise<void>((resolve_, reject) => { resolveClose = resolve_; rejectClose = reject; });
    void this.closeOwnedChild().then(resolveClose, rejectClose);
    return this.closePromise;
  }

  private async closeOwnedChild(): Promise<void> {
    if (this.closed) return;
    for (const turn of this.turns.values()) { try { turn.cancel(); } catch { /* failed pipe is already recorded */ } }
    this.closing = true;
    // Drain only already accepted frames, in order, including cancellation. Never
    // call end() ahead of an application-queued prompt when stdin is backpressured.
    this.flushWrites();
    const terminate = setTimeout(() => this.child.kill("SIGTERM"), 5_000);
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 7_000);
    try { await this.childClosed; }
    finally { clearTimeout(terminate); clearTimeout(kill); }
  }

  private get cli(): PinnedCli { return { command: this.command, cwd: this.workspace, env: this.env, timeoutMs: this.timeout }; }

  /** Runs the same installed CLI after shutdown. A live summary is never promoted to verification. */
  async verifySession(sessionId: string): Promise<AMCNativeReceipt> {
    if (!this.closed) throw new Error("Close the native client before cold verification");
    if (!this.sessions.has(sessionId)) throw new Error("Session is not owned by this client");
    const run = await runPinnedCli(this.cli, ["agent-loop", "verify", sessionId, "--json"], "native verifier");
    if (run.code !== 0) {
      const execution = reportedExecution(run.stdout);
      throw new AMCNativeRefusedError(run.code ?? -1, "Native evidence verification failed", execution && execution.sessionId === sessionId ? { execution } : undefined);
    }
    return { sessionId, state: "verified", ...admitVerifierReport(run.stdout, sessionId) };
  }
  /** Pending signed approval requests for this agent, from the approval engine the CLI reads (approve, P2-13). */
  pendingApprovals(): Promise<readonly AMCNativePendingApproval[]> { return pendingApprovals(this.cli, this.agentId); }

  /**
   * approve (P2-13): a reviewer's decision through `amc approvals approve`, the signed approval engine every surface uses.
   * The engine refuses the run's initiator where the class needs distinct users, a stale or non-pending request, and a
   * changed request when `expectRequestDigest` binds it; the refusal names why. Not the A4 gate decision (P2-37).
   */
  approve(input: AMCNativeApproval): Promise<void> { return approveThroughCli(this.cli, this.agentId, input); }

  /** dispose (P2-13): release every idle owned writer (resumable), then close the process. Active turns are cancelled by close. */
  async dispose(): Promise<void> {
    let released = true;
    if (!this.fatal && !this.closing && !this.closed && this.extension().releaseSession === true) {
      for (const sessionId of [...this.sessions]) {
        if (this.turns.has(sessionId) || this.releasing.has(sessionId)) continue;
        try { await this.releaseSession(sessionId); } catch { released = false; }
      }
    }
    await this.close();
    if (!released) throw new AMCNativeProtocolError("A writer did not release cleanly; inspect its signed session before resuming it.");
  }
}
