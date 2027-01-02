import type { CommandLimits } from "../agent/commandLimits.js";
import { codexTrialRoute, codexTrialTransport } from "../llm/providers/codexApp.js";
import { CODEX_MODEL } from "../llm/providers/codexTrialAdapter.js";
import { chatgptAdapter } from "../llm/providers/chatgptAdapter.js";
import { closedToolsRow } from "../skills/skillEvidence.js";
import { withSummary } from "../llm/thinkingSummary.js";
import { withFine } from "../llm/fineValues.js";
import { whyNotFast } from "../llm/fastRules.js";
import { withFast } from "../llm/providers/fastWays.js";
import { waitsFor } from "../llm/patience.js";
import { chatAnswers, personTask, personTransport, webAsking } from "./acpPersonChat.js";
import { keyForAgent, notThereYet, ownPlace } from "../llm/workspaceAis.js";
import type { WebRules } from "../llm/web/webLimits.js";
import { webAtOwnAddress } from "../studio/nativeWeb.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { helpersOfProgram } from "../studio/helpersOfChat.js";
import { chatgptTrialAdapter, CHATGPT_ACCESS_REF } from "../llm/providers/chatgptTrialAdapter.js";
import { checkedResponse } from "../llm/checkedResponse.js";
import { isPersonOnlyProvider, STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";
import { aiWords } from "../llm/aiFailures.js";
import { onDeviceChatEncoder } from "../llm/request/onDeviceChatEncoder.js";
import { onDeviceModel, ON_DEVICE_ORIGIN, onDeviceTransport } from "../llm/providers/onDevice.js";
import { openaiCompatibleAdapter } from "../llm/providers/openaiCompatibleRoutes.js";
import { fetchTransport, type HttpTransport } from "../llm/adapter/transport.js";
import { credentialRef } from "../credentials/credentialRef.js";
import { composeApprovalMode } from "../approvals/approvalModes.js";
import { cliInitiator } from "../approvals/approvalEngine.js";
import { effortFlags, type Effort } from "../llm/reasoningParams.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { LocalCredentialsService, type LocalCredentialsOptions } from "../credentials/localCredentialsService.js";
import { projectEnvAdmitted } from "../security/workspaceTrust.js";
import { AdapterRegistry, type LlmRouteConfig } from "../llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../llm/adapter/llmRuntime.js";
import { DEFAULT_MAX_DELAY_MS } from "../llm/retryPolicy.js";
import { stubProviderTransport, STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { parseRunLimits } from "../agent/runLimits.js";
import { loadSessionEventHistory } from "../session/sessionEventHistory.js";
import { priorUse } from "../budgets/aboutUsage.js";
import type { AgentSessionInit } from "../agent/agentSession.js";
import { USUAL_STEPS } from "../agent/answerSteps.js";
import { recordedSteps } from "../agent/recordedSteps.js";
import { resolveCompactionConfig } from "../agent/compaction/promptPressure.js";
import type { CompactionConfig } from "../agent/loopTypes.js";
import { isActionClass } from "../governor/actionCatalog.js";
import { checkToolsetReadiness, matchesToolSelection } from "../agent/agentToolset.js";
import { toolNamesSchema } from "../agent/nativeToolSelection.js";
import { NativeMcpConfigError, reviewNativeMcpConfigurations } from "../setup/nativeMcpConfig.js";
import { McpKeptOff, mergeScopedMcpSelection } from "../mcp/mcpScopes.js";
import { listFits } from "../toolhub/listFits.js";
import { loadVerifiedToolsConfigSnapshot } from "../toolhub/toolhubValidators.js";
import { sha256Hex } from "../utils/hash.js";
import type { ToolApprovalGateOptions } from "../agent/approvalGate.js";
import { prepareAcpNativeSession } from "./acpNativeSession.js";
import { ACP_ERROR, AcpFailure } from "./acpErrors.js";
import { LeasePrincipalRefused } from "../leases/leasePrincipal.js";
import { runLease } from "../leases/runLease.js";
import { resolveNativeValidationSelection } from "../setup/nativeValidationConfig.js";
import { amcVersion } from "../version.js";
import { createAcpAgent, type AcpAgent, type AcpApprovalRaisedHook } from "./acpAgentServer.js";
import { liveTextNotifier } from "./acpLiveText.js";
import { createAcpPermissionHandler } from "./acpPermission.js";
import type { EditorName } from "../approvals/editorYes.js";
import { readNativeApprovalActor } from "../setup/nativeApprovalIdentity.js";
import { governedSkillCatalog } from "../skills/skillTiers.js";
import { workspaceSkillRoots } from "../skills/skillTurn.js";
import type { AcpForkSessionFactory, AcpForkSessionParams, NativeTaskWay } from "./acpRuntimeContracts.js";
import { forkSession } from "../session/sessionResume.js";
import { nativeStartNotice } from "../session/nativeSessionService.js";
import { redactingSessionFor } from "../dataflow/redactingSession.js";
import { ACP_MAX_TURN_UPDATE_BYTES } from "./acpCommittedUpdates.js";
import { MAX_CHAT_LINE_BYTES, MAX_WIRE_LINE_BYTES } from "../wire/ndjsonFraming.js";
import type { AcpSink } from "./acpConnection.js";
import { acpAskUserAnswerer } from "./acpAskUser.js";
import { keptChats } from "./acpSessionList.js";
import { searxngSearchProvider } from "../tools/builtin/webSearchProviders.js";
import { companySearch } from "../tools/companySearch.js";
import { bindAcpSteering } from "./acpSteering.js";
import { browserAboutYou, type AboutYouInChat } from "../you/aboutYouChat.js";

/**
 * Running the ACP agent on stdio (plan P7.1a).
 *
 * STDOUT IS THE PROTOCOL. Nothing may write to it but frames -- one stray
 * `console.log` corrupts the stream for the client, and a JSON-RPC peer has no
 * way to resynchronise. Every diagnostic goes to stderr, which is also why the
 * ACP SDK's own reader was rejected in favour of AMC's framer: it reports parse
 * failures with `console.error`, which on a stdio transport writes into the
 * stream the peer is reading.
 *
 * STDIN IS NEVER PAUSED. `../wire/wireListener.ts` pauses its socket on a full
 * write buffer, which is right there and wrong here: the one message that must
 * always get through is `session/cancel`, and it arrives precisely when a prompt
 * is producing output. Pausing the read side to relieve the write side would
 * make a busy turn the hardest one to stop.
 *
 * THERE IS NO IDLE TIMEOUT. An editor may leave a session open for hours with
 * nothing to say. Closing it because it went quiet would discard a conversation
 * the user still has on screen.
 *
 * KERNEL-FREE COMPOSITION. The routes, credentials and runtime are assembled
 * here rather than through `src/kernel/services/llmServices.ts`, which does the
 * same three lines but imports `@amc/cordis` -- a workspace package absent from
 * the published tarball. An editor spawning `amc acp` from an installed package
 * must not touch the kernel, so this composes the same kernel-free pieces
 * directly.
 */

/**
 * The three stdin methods this file uses.
 *
 * Declared structurally because `process.stdin` and `NodeJS.ReadableStream`
 * have overload sets TypeScript cannot union, and because naming the surface
 * actually used keeps a test free to pass any emitter rather than a real tty.
 */
interface AcpInputStream {
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  once(event: "end", listener: () => void): unknown;
  off(event: "data", listener: (chunk: Buffer) => void): unknown;
  off(event: "end", listener: () => void): unknown;
}

export interface AcpOutputStream {
  write(chunk: Buffer): boolean;
  readonly writableLength?: number;
  readonly destroyed?: boolean;
  readonly writableEnded?: boolean;
  on?(event: "error", listener: (error: Error) => void): unknown;
  off?(event: "error", listener: (error: Error) => void): unknown;
}

/** Bound the process output queue without pausing the cancellation read path.
 * Node's write(false) means buffered, not failed; asynchronous errors are handled
 * separately by startAcpStdio. A custom sink that cannot expose backlog must fail
 * explicitly when backpressured rather than silently retaining unbounded bytes.
 */
export function createAcpStdioSink(stdout: AcpOutputStream): AcpSink {
  return frame => {
    const queued = stdout.writableLength ?? 0;
    if (stdout.destroyed || stdout.writableEnded || !Number.isSafeInteger(queued) || queued < 0
        || queued + frame.byteLength > ACP_MAX_TURN_UPDATE_BYTES) throw new Error("ACP stdout is closed or exceeds its bounded output queue.");
    const writable = stdout.write(frame);
    if (!writable && stdout.writableLength === undefined) throw new Error("ACP stdout is backpressured without a measurable output queue.");
  };
}

export interface AcpStdioInit {
  readonly workspace: string;
  readonly agentId: string;
  readonly providerId: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly credential?: string;
  readonly systemPrompt: string;
  /** `--input-bytes`: the longest line the client may send. Studio asks for more room, for long messages and pictures. */
  readonly inputBytes?: number;
  /** Review digest for the one-turn Studio example. Only the two reviewed messages may be model-visible. */
  readonly trialReview?: string;
  readonly detachedTask?: string;
  /** The chat is private: no lines about the person go along. */
  readonly privateChat?: boolean;
  /** `--editor`: the editor that started this. Its yes counts only while a person allows that (approvals/editorYes.ts). */
  readonly editor?: EditorName;
  /** `--reviewer-session-token-file`: offer `allow_once` on `session/request_permission`, decided under this tracked login (SH-UI-04). */
  readonly reviewerSessionTokenFile?: string;
  /** `--reviewer-reason`: the decision reason when the client's response carries none. */
  readonly reviewerReason?: string;
  /** The CLI entry this process runs (for `amc approvals approve`); defaults to `process.argv[1]`. */
  readonly cliEntry?: string;
  readonly tools?: "none" | "workspace" | "web";
  /** `--unsafe-unconfined-shell`: macOS only, see `AgentToolsetOptions.unconfinedShell`. */
  readonly unconfinedShell?: boolean;
  readonly commandLimits?: CommandLimits;
  /** `--trust-workspace` (SH-SANDBOX-07): consent for this workspace's signed configuration, recorded in the AMC home. */
  readonly trustWorkspace?: boolean;
  /** `--ask-user`: ask_user goes to the client as `_amc/ask_user`, answers signed host-side (WP40). Workspace tools only. */
  readonly askUser?: boolean;
  /** How the answers of this program work. In no digest: the next program of the same session may work as usual. */
  readonly way?: NativeTaskWay;
  /** The copy of the folder that the chat works in. It is part of the identity of the chat, so no other program goes on with it. */
  readonly folderCopy?: string;
  /** `--web-search-searxng`: the opt-in web_search provider origin (WP40). Workspace tools only. */
  readonly webSearchSearxng?: string;
  readonly expectedToolsDigest?: string;
  readonly toolNames?: readonly string[];
  /** A lease the spawning composer minted for this process (P1-67, Studio native tasks); see `AgentToolsetOptions.leaseToken`. */
  readonly leaseToken?: string;
  /** Who started this runtime (P1-78): Studio's task principal; absent, the OS user running it, self-reported. */
  readonly initiator?: string;
  /** Trusted launcher bindings for the private ACP connection. */
  readonly steeringTaskId?: string;
  /** `--keep-chats`: put chats aside at the end and list them, so that an editor can go on with them. */
  readonly keepChats?: boolean;
  readonly sdkSteering?: "sdk" | "denied";
  readonly validationConfig?: string;
  readonly validationConfigSha256?: string;
  readonly validationRepair?: string;
  readonly validate?: readonly string[];
  readonly approvalMode?: string;
  readonly approveTools?: string;
  readonly approveRisk?: string;
  readonly mcpConfig?: string | readonly string[];
  readonly mcpConfigSha256?: string | readonly string[];
  /** Scoped server ids (SH-EXT-02), resolved to paths and pins before the review. */
  readonly mcp?: readonly string[];
  readonly credentialsHome?: string;
  readonly credentialsFile?: string;
  readonly credentialsMode?: "layered" | "operator-only";
  readonly maxTokens?: number;
  readonly thinking?: string;
  readonly reasoningEffort?: string;
  /** SH-PROVIDERS-02/04/06: the same route and reasoning flags `agent-loop run` takes, as typed. */
  readonly thinkingBudget?: string;
  readonly cacheRetention?: string;
  readonly maxRetries?: string;
  readonly retryMaxDelay?: string;
  readonly retryMaxProviderDelay?: string;
  readonly maxSteps?: number;
  /** `--stop`: limits of the run, in no digest (src/agent/runLimits.ts). A chat that goes on counts what it used before. */
  readonly stop?: readonly string[];
  /** Operator-declared automatic compaction, fixed at startup like the step bound. */
  readonly compaction?: Partial<CompactionConfig>;
  /** The size that Ollama gets when AMC shortens nothing. Otherwise it stands in `compaction`. */
  readonly contextWindow?: string;
  /** Operator composition only: must implement authenticated inherited model context. */
  readonly forkSessionFactory?: AcpForkSessionFactory;
  /** Defaults to the real streams; injected by tests. */
  readonly stdin?: AcpInputStream;
  readonly stdout?: AcpOutputStream;
  readonly stderr?: { write(chunk: string): boolean };
}

export interface AcpStdioHandle {
  readonly agent: AcpAgent;
  close(): Promise<void>;
}

/**
 * The route this agent serves, or an error naming what is missing.
 *
 * Decided ONCE at startup rather than per session. A client cannot choose a
 * provider or a model -- there is no ACP capability for it in this slice, and
 * letting `session/new` pick would mean a peer selecting which credentials this
 * process spends.
 *
 * A provider-requested wait is bounded by the local backoff ceiling unless the
 * client raises it with `--retry-max-provider-delay`: every ACP client has a
 * prompt deadline this process cannot see (the TypeScript and Python SDKs give up
 * after 120 s, Studio after ten minutes), and 5 retries of the CLI's 60 s ceiling
 * outlive the SDKs'.
 */
export function acpRouteFor(init: AcpStdioInit): (LlmRouteConfig & { readonly webRules?: WebRules }) | { readonly error: string } {
  if (init.tools === "web" && !personTask(init)) return { error: "Choose The web in a signed Studio chat with an API key." };
  const route = providerRoute(init);
  if ("error" in route || !init.steeringTaskId || init.trialReview) return route;
  const { patience: minutes = null, effort, retries } = chatAnswers(init) ?? {};
  const local = init.providerId === "ondevice" || STUDIO_LOCAL_PROVIDERS.some(id => id === init.providerId), waits = waitsFor({ minutes, effort, local });
  if (init.detachedTask) return { ...route, ...waits };
  if (init.tools === "web") {
    let asking: ReturnType<typeof webAsking>;
    try { asking = webAsking(init); } catch (error) { return { error: error instanceof Error ? error.message : "AMC could not read the rules for the web." }; }
    const { rules: webRules, ...versions } = asking;
    return { ...route, adapter: { ...route.adapter, ...versions }, ...(webRules === null ? {} : { webRules }), ...(minutes === null ? { connectTimeoutMs: 120_000, firstByteTimeoutMs: 180_000 } : waits) };
  }
  // The mark asks a silent AI once more. A person who chose "never" gets one question. Where AMC itself decides, the mark stays.
  return { ...route, ...(retries === 0 && !isPersonOnlyProvider(init.providerId) ? {} : { studioChat: true }), ...waits };
}

function providerRoute(init: AcpStdioInit): LlmRouteConfig | { readonly error: string } {
  if (init.providerId === "ondevice") {
    if (!init.trialReview && personTask(init) && init.model === onDeviceModel() && init.credential === undefined && init.maxTokens === 1024) {
      const adapter = checkedResponse(openaiCompatibleAdapter, init.model);
      return { providerId: init.providerId, baseUrl: ON_DEVICE_ORIGIN, models: [init.model], credentialRef: null, retry: { mode: "normal", maxRetries: 0 },
        adapter: { ...adapter, encoderId: onDeviceChatEncoder.id, encoderVersion: onDeviceChatEncoder.version,
          describeFailure: failure => failure.status === 400 || failure.status === 413
            ? { code: "INVALID_REQUEST", message: aiWords({ code: "DEVICE_LENGTH" }, false) } : adapter.describeFailure?.(failure) ?? {} } };
    }
    if (!init.trialReview || !init.model || init.model !== onDeviceModel() || init.baseUrl !== undefined ||
        init.credentialsMode !== "operator-only" || init.credential !== undefined || init.maxRetries !== "0" ||
        init.cacheRetention !== undefined || init.maxSteps !== 1 || init.tools !== "none" || init.maxTokens !== 1024)
      return { error: "Use the built-in model for a reviewed one-time A4 trial in AMC Preview." };
    return { providerId: init.providerId, adapter: checkedResponse(openaiCompatibleAdapter, init.model), baseUrl: ON_DEVICE_ORIGIN,
      credentialRef: null, models: [init.model], retry: { mode: "normal", maxRetries: 0 } };
  }
  if (init.providerId === "codex") {
    if (!init.trialReview || init.model !== CODEX_MODEL || init.baseUrl !== undefined || init.credential !== undefined ||
        init.credentialsMode !== "operator-only" || init.maxRetries !== "0" || init.cacheRetention !== undefined ||
        init.maxSteps !== 1 || init.tools !== "none" || init.maxTokens !== 1024)
      return { error: "Use the signed-in Codex app for one reviewed desktop example." };
    return codexTrialRoute();
  }
  if (init.providerId === "chatgpt") {
    if (!init.trialReview && personTask(init) && (!init.credential || init.credential === CHATGPT_ACCESS_REF))
      return { providerId: "chatgpt", adapter: chatgptAdapter, baseUrl: "https://api.openai.com", credentialRef: credentialRef(CHATGPT_ACCESS_REF),
        models: [init.model!], retry: { mode: "normal", maxRetries: 0 } };
    if (!init.trialReview || !init.model || init.baseUrl !== undefined || init.credentialsMode !== "operator-only" ||
        (init.credential !== undefined && init.credential !== CHATGPT_ACCESS_REF) || init.maxRetries !== "0" ||
        init.cacheRetention !== undefined || init.maxSteps !== 1 || init.tools !== "none")
      return { error: "Use ChatGPT in a personal Studio chat or a reviewed example." };
    return { providerId: "chatgpt", adapter: chatgptTrialAdapter, baseUrl: "https://api.openai.com",
      credentialRef: credentialRef(CHATGPT_ACCESS_REF), models: [init.model], retry: { mode: "normal", maxRetries: 0 } };
  }
  const retryMaxProviderDelay = init.retryMaxProviderDelay ?? init.retryMaxDelay ?? String(DEFAULT_MAX_DELAY_MS);
  try {
    const route = nativeRouteFor(init.providerId, { ...init, retryMaxProviderDelay }, init.model, init.workspace);
    const own = init.providerId === "stub" ? null : ownPlace(init.workspace, init.providerId);
    if (own !== null && init.trialReview) return { error: notThereYet(aiName(init.providerId), own) };
    if (own !== null && init.tools === "web") return { error: webAtOwnAddress(init.providerId) };
    if (init.trialReview && STUDIO_LOCAL_PROVIDERS.some(id => id === init.providerId)) {
      if (!init.model) return { error: "A local trial requires the exact model name." };
      return { ...route, adapter: checkedResponse(route.adapter, init.model) };
    }
    return route;
  }
  catch (error) {
    return { error: error instanceof Error ? error.message : "Native provider selection failed." };
  }
}

function recoveryOnly(session: AgentSessionInit & { sessionId: string }): AgentSessionInit & { sessionId: string } {
  const { expectedToolsDigest: _pin, toolNames: _tools, validation: _validation, ...base } = session;
  return { ...base, tools: "none", maxSteps: 1, fixedContext: true };
}

export function startAcpStdio(init: AcpStdioInit): AcpStdioHandle {
  // Capture the operator's bytes once. Wire prompts cannot select commands or widen this plan.
  const validation = resolveNativeValidationSelection(init);
  if (init.credentialsMode !== undefined && init.credentialsMode !== "layered" && init.credentialsMode !== "operator-only") throw new Error("ACP credentials mode must be layered or operator-only.");
  const asked = acpRouteFor(init);
  if ("error" in asked) throw new Error(asked.error);
  const { webRules, ...route } = asked;
  const tools = init.tools === "web" ? "none" : init.tools ?? "none";
  if (tools !== "none" && tools !== "workspace") throw new Error("ACP --tools must be none or workspace.");
  if (init.expectedToolsDigest !== undefined && (tools !== "workspace" || !/^[a-f0-9]{64}$/.test(init.expectedToolsDigest))) throw new Error("A tool policy pin requires workspace tools and an exact SHA-256 digest.");
  const toolNames = init.toolNames === undefined ? undefined : toolNamesSchema.parse(init.toolNames);
  if (init.folderCopy !== undefined && init.expectedToolsDigest === undefined) throw new Error("A chat in a copy of the folder requires the signed workspace policy.");
  if (toolNames && !init.expectedToolsDigest) throw new Error("Choose the signed workspace policy before selecting individual tools.");
  // Include the exact reviewed names in both identities. Omitting them preserves existing session digests.
  const toolScope = init.expectedToolsDigest === undefined ? {} :
    { expectedToolsDigest: init.expectedToolsDigest, ...(toolNames ? { toolNames } : {}), ...(init.folderCopy === undefined ? {} : { folderCopy: init.folderCopy }) };
  const maxTokens = init.maxTokens ?? 512;
  const maxSteps = init.maxSteps ?? (init.providerId === STUB_PROVIDER_ID ? 2 : USUAL_STEPS);
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 1_000_000 || !Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 1024) throw new Error("ACP token/step limits are outside the supported positive integer bounds.");
  const stop = parseRunLimits(init.stop);
  if (!stop.ok) throw new Error(stop.reason);
  if (stop.conditions.length > 0 && (init.trialReview !== undefined || init.detachedTask !== undefined)) throw new Error("--stop needs an interactive chat.");
  if (init.inputBytes !== undefined && (!Number.isSafeInteger(init.inputBytes) || init.inputBytes < MAX_WIRE_LINE_BYTES || init.inputBytes > MAX_CHAT_LINE_BYTES))
    throw new Error(`--input-bytes must be a whole number from ${MAX_WIRE_LINE_BYTES} to ${MAX_CHAT_LINE_BYTES}.`);
  if (init.trialReview !== undefined && (!/^[0-9a-f]{64}$/.test(init.trialReview) || !init.steeringTaskId ||
    !init.initiator?.startsWith("LOCAL_USER:") || init.credentialsMode !== "operator-only" || tools !== "none" ||
    maxSteps !== 1 || maxTokens !== 1024 || init.maxRetries !== "0" || init.compaction || init.askUser || init.webSearchSearxng ||
    init.baseUrl !== undefined || init.mcp?.length || init.mcpConfig || init.unconfinedShell)) {
    throw new Error("A reviewed Studio example requires an isolated one-turn connection.");
  }
  if (init.detachedTask !== undefined && (!/^[0-9a-f]{64}$/.test(init.detachedTask) || init.detachedTask !== init.steeringTaskId ||
    !init.initiator?.startsWith("LOCAL_USER:") || init.credentialsMode !== "operator-only" || init.maxRetries !== "0" || init.trialReview ||
    init.compaction || init.unconfinedShell || init.askUser || init.webSearchSearxng || init.mcpConfig || init.mcp?.length)) {
    throw new Error("Detached execution needs a confined Studio task under its original owner.");
  }
  const answers = chatAnswers(init), model = route.models?.[0];
  /** What each request asks for, with the choices of the chat. `level`: a helper that thinks more or less than the chat. */
  const asksFor = (level?: Effort): Record<string, unknown> => {
    const { thinking: _on, reasoningEffort: _level, thinkingBudget: _budget, ...others } = init;
    const plainParams = paramsFor(route.providerId, maxTokens, { ...(level === undefined ? init : { ...others, ...effortFlags(route.providerId, level) }), model,
      workspace: answers === null ? init.workspace : undefined }); // the runtime lowers the recorded level of a chat of Studio
    // A temperature that fits an AI without thinking does not fit it with thinking, so it stays with the chat.
    const fine = level === undefined || (level === "off") === (answers?.effort === "off") ? answers?.fine : {};
    const chatParams = answers === null || model === undefined ? plainParams : withFine(route.providerId, model, withSummary(route.providerId, model, plainParams, answers.summary), fine ?? {});
    // The limit in dollars and the owner's rule can be newer than the chat. Then it goes on at the usual speed.
    const spedParams = answers?.fast && whyNotFast(route.providerId, model ?? "", init.workspace, init.agentId) === null ? withFast(route.providerId, chatParams) : chatParams;
    return webRules === undefined ? spedParams : { ...spedParams, webRules };
  };
  const requestParams = asksFor();
  if (init.compaction !== undefined) resolveCompactionConfig(init.compaction);
  const compaction = init.compaction;
  const mode = init.approvalMode === undefined ? undefined : composeApprovalMode(init);
  if (mode && (tools !== "workspace" || (init.detachedTask && mode.mode !== "refuse") || init.trialReview)) // nobody sits beside work in the background
    throw new Error("--approval-mode needs an interactive chat with workspace tools.");
  const actionClass = init.approveTools?.trim().toUpperCase();
  const riskTier = (init.approveRisk ?? "high").trim().toLowerCase();
  if ((actionClass !== undefined && !isActionClass(actionClass)) || !["low", "medium", "high", "critical"].includes(riskTier) || (init.approveRisk !== undefined && actionClass === undefined)) throw new Error("ACP approval settings require a valid action class and risk tier.");
  if (actionClass !== undefined && tools !== "workspace") throw new Error("ACP tool approvals require explicit --tools workspace.");
  const approval: ToolApprovalGateOptions | undefined = actionClass === undefined ? mode?.gate : {
    actionClass: actionClass as ToolApprovalGateOptions["actionClass"], riskTier: riskTier as ToolApprovalGateOptions["riskTier"] };
  // JSON.stringify loses Set members. Preserve the exact pre-mode encoding for earlier sessions.
  // Helpers count too, and only where a person switched them on.
  const chosenHelpers = helpersOfProgram(init), helpers = chosenHelpers?.effort === undefined ? chosenHelpers : { ...chosenHelpers, params: asksFor(chosenHelpers.effort) };
  const modeIdentity = { ...(mode ? { approvalMode: mode.mode, gatesClasses: mode.gate ? [...mode.gate.gatesClasses].sort() : null } : {}),
    ...(helpers ? { helpers: { atOnce: helpers.atOnce, minutes: helpers.minutes, ...(helpers.may === "chat" ? { may: helpers.may } : {}), ...(helpers.effort === undefined ? {} : { effort: helpers.effort }) } } : {}) };
  // This way asks before reading too. Its answers have the gate of `untrusted`, and both identities below keep the mode of the chat.
  const askAll = init.way === "ask-all" && mode?.gate !== undefined && !mode.gate.refuses, composed = askAll ? composeApprovalMode({ approvalMode: "untrusted" }) : mode;
  // Without a mode the gate stands before every call already. Where nothing asks, nothing starts.
  if (init.way === "ask-all" && !askAll && actionClass === undefined) throw new Error("This chat cannot ask before every step, so AMC did not start it.");
  init = mergeScopedMcpSelection(init, init.workspace);
  if (init.mcpConfigSha256 !== undefined && init.mcpConfig === undefined) throw new NativeMcpConfigError("ACP MCP digest pin requires an explicit config path.", "mcp-config-unpaired");
  if (init.mcpConfig !== undefined && (tools !== "workspace" || !approval)) throw new Error("ACP MCP requires --tools workspace and a signed approval gate.");
  const mcpPaths = init.mcpConfig === undefined ? [] : typeof init.mcpConfig === "string" ? [init.mcpConfig] : init.mcpConfig;
  const mcpPins = init.mcpConfigSha256 === undefined ? undefined : typeof init.mcpConfigSha256 === "string" ? [init.mcpConfigSha256] : init.mcpConfigSha256;
  const mcp = approval ? reviewNativeMcpConfigurations(mcpPaths, mcpPins, init.workspace, approval.actionClass) : [];
  // Preserve existing one-server session identities while binding every server in a composed run.
  const mcpIdentity = mcp.length === 0 ? null : mcp.length === 1 ? mcp[0]!.config.sha256 : mcp.map(entry => entry.config.sha256);
  const shellOptIn = init.unconfinedShell === true ? { unconfinedShell: "cli-flag" as const } : {};
  const trustOptIn = init.trustWorkspace === true ? { trustWorkspace: "acp-flag" as const } : {};
  if ((init.askUser === true || init.webSearchSearxng !== undefined) && tools !== "workspace") throw new Error("--ask-user and --web-search-searxng configure workspace tools; add --tools workspace.");
  const webSearchProvider = init.webSearchSearxng === undefined ? undefined : searxngSearchProvider(init.webSearchSearxng);
  let shellRefusal: string | null = null;
  if (tools === "workspace") {
    const snapshot = loadVerifiedToolsConfigSnapshot(init.workspace);
    if (toolNames && !matchesToolSelection(init.workspace, snapshot, init.expectedToolsDigest, toolNames))
      throw new Error("A selected tool is no longer available under the signed policy.");
    const additionalCapabilities = mcp.flatMap(entry => entry.review.capabilities);
    const readiness = checkToolsetReadiness(init.workspace, { snapshot, additionalCapabilities, ...shellOptIn });
    shellRefusal = readiness.shell.offered ? null : readiness.shell.reason;
    if (!readiness.ready) throw new Error("ACP workspace tools require a supported signed tool subset and the existing firewall policy; run the native guide and configure them explicitly.");
    if (init.expectedToolsDigest !== undefined && !listFits(init.workspace, init.expectedToolsDigest, snapshot)) throw new Error("The signed workspace tool policy changed before native startup.");
  }

  const stdin: AcpInputStream = init.stdin ?? process.stdin;
  const stdout = init.stdout ?? process.stdout;
  const stderr = init.stderr ?? process.stderr;
  // stderr only: stdout is the protocol stream. Each opted-in session also warns as it composes.
  if (shellRefusal !== null) stderr.write(`amc acp: ${shellRefusal}\n`);

  // One registry and one credentials service for the process. A session gets its
  // own runtime over them, because `LlmRuntime` captures its session at
  // construction -- sharing one would write every session's request rows into
  // whichever session built it.
  const registry = new AdapterRegistry();
  registry.register(route);
  const openKeys = (how: Pick<LocalCredentialsOptions, "needs" | "allowLocked">): LocalCredentialsService => new LocalCredentialsService({ projectDir: init.workspace, watch: false, ...how,
    includeDotenv: init.credentialsMode !== "operator-only", projectEnvAdmitted,
    ...(init.credentialsHome === undefined ? {} : { homeDir: init.credentialsHome }),
    ...(init.credentialsFile === undefined ? {} : { path: init.credentialsFile }) });
  const key = keyForAgent(init.workspace, init.agentId, route);
  const credentials = openKeys({ needs: [key === null ? null : credentialRef(key)] });
  // Claude or OpenAI searches with the key that is saved here (src/tools/companySearch.ts). It is no part of a chat's identity, so a chat goes on when an owner changes it.
  const searches = webSearchProvider ?? (tools === "workspace" && init.trialReview === undefined ? companySearch(init.workspace, init.agentId, () => openKeys({ allowLocked: true })) : undefined);

  // The stub route answers in-process and has no server behind its base URL, so
  // it needs its own transport. Without one the default fetch transport tries to
  // reach a fake host, every request fails, and a turn "succeeds" having said
  // nothing -- which is how this was first shipped and what an end-to-end test
  // caught: the conversation completed and the agent produced no text at all.
  const transport = route.providerId === STUB_PROVIDER_ID ? stubProviderTransport({ studioSample: init.trialReview !== undefined, reader: "page" })
    : route.providerId === "codex" ? codexTrialTransport(init.workspace)
    : route.providerId === "ondevice" ? onDeviceTransport : undefined;

  // P1-79: each session's lease, minted at session/new, load or fork before the session opens; PRINCIPAL_UNRESOLVED is coded.
  const sessionLease = (): ReturnType<typeof runLease> => {
    try { return runLease({ workspace: init.workspace, agentId: init.agentId, model: route.models?.[0] ?? route.providerId, tools, ...(init.leaseToken === undefined ? {} : { leaseToken: init.leaseToken }) }); }
    catch (error) { throw error instanceof LeasePrincipalRefused ? new AcpFailure(ACP_ERROR.invalidParams, error.message, { reason: error.code }) : error; }
  };
  // The Studio launcher uses the SDK even when steering is denied. A review always requires its private task pipe.
  // bindAcpSteering returns just the guard for a trial, with no steering authority in either SDK mode.
  const steering = init.sdkSteering === "denied" && !init.trialReview ? {} : bindAcpSteering({
    workspace: init.workspace, agentId: init.agentId, ...(init.sdkSteering === "sdk" ? { sdk: true } : {}),
    ...(init.trialReview ? { review: { digest: init.trialReview, provider: route.providerId, model: init.model ?? null,
      initiator: init.initiator!, systemPrompt: init.systemPrompt } } : {}),
    ...(init.steeringTaskId === undefined ? {} : { taskId: init.steeringTaskId }) });
  const compositionWith = (steps: number): string => sha256Hex(JSON.stringify({ surface: "acp-native", provider: route.providerId, model: route.models?.[0], tools: init.tools ?? tools, maxTokens, maxSteps: steps, approval, ...modeIdentity, mcp: mcpIdentity,
    ...(init.trialReview === undefined ? {} : { trialReview: init.trialReview }),
    ...(init.detachedTask === undefined ? {} : { detachedTask: init.detachedTask, recovery: "text-only", journal: "all", literalTask: true,
      approvalFloor: "surface-and-tool", failedCall: "halt", system: sha256Hex(init.systemPrompt) }),
    ...(init.askUser === true ? { askUser: "acp-client" } : {}), ...(webSearchProvider === undefined ? {} : { webSearch: webSearchProvider.origin }),
    ...(route.providerId === "deepseek" ? { params: requestParams } : {}),
    ...(validation === undefined ? {} : { validation }), ...(compaction === undefined ? {} : { compaction }),
    ...toolScope }));
  // A chat that began before AMC had the larger number goes on with its own. A number that somebody named stands as it is.
  const stepsOf = (sessionId: string): number => init.maxSteps !== undefined || route.providerId === STUB_PROVIDER_ID ? maxSteps
    : recordedSteps(init.workspace, sessionId, "compositionDigest", compositionWith) ?? maxSteps;
  /** A private chat gets no lines. The check of lines that a chat was given before stays. */
  const personIn = ({ part, stops }: AboutYouInChat): AboutYouInChat => ({ stops, ...(part && !init.privateChat ? { part } : {}) });
  const sessionOptions = (params: { sessionId: string; workspace: string; agentId: string }, lease = sessionLease(), steps = stepsOf(params.sessionId)): AgentSessionInit & { sessionId: string } =>
    ({
      workspace: params.workspace,
      sessionId: params.sessionId,
      agentId: params.agentId,
      ...(steering.steeringOwner === undefined ? {} : { steeringOwner: steering.steeringOwner }),
      makeLlm: (session) => {
        if (init.tools === "web") {
          const row = closedToolsRow(session.sessionId, session.sessionId, ["amc:web-only"]);
          session.recordProjectedEvidence({ eventType: "audit", meta: row, payload: JSON.stringify(row) });
        }
        // HL-24: the store was built before this session's folder-trust check, which can record consent
        // (--trust-workspace), so read the file layers again; a failed reload keeps the last good snapshot.
        try { credentials.reload(); } catch { /* the previous snapshot stays, as on a watcher reload */ }
        const guarded: HttpTransport | undefined = steering.trialGuard
          ? steering.trialGuard.transport(session.sessionId, transport ?? fetchTransport)
          : init.tools === "web" || route.providerId === "chatgpt" || route.providerId === "ondevice" ? personTransport(init, session.sessionId, transport ?? fetchTransport) : transport;
        // Every live piece signs a row, so only this chat's own answers have them, and only for a client that shows them.
        const live = agent.liveText && !init.trialReview && !init.detachedTask && session.sessionId === params.sessionId;
        return new LlmRuntime({ session, credentials, registry, levelFromRecord: answers !== null, ...(guarded ? { transport: guarded } : {}),
          ...(live ? { onLiveText: liveTextNotifier((method, notice) => agent.connection.notify(method, notice)) } : {}) });
      },
      route: {
        providerId: route.providerId,
        model: route.models?.[0] ?? "",
        params: requestParams
      },
      systemPrompt: init.systemPrompt,
      ...(init.trialReview || init.detachedTask ? { fixedContext: true, ...(init.detachedTask ? { organisationText: true as const } : {}) }
        : { aboutYou: personIn(browserAboutYou({ ...params, principal: init.initiator, ais: [route], amcHome: init.credentialsHome })) }),
      ...(init.trialReview ? { rowStamp: { reviewedExample: true } } : {}),
      ...(init.detachedTask === undefined ? {} : { journalAllCalls: true }),
      harnessVersion: amcVersion,
      compositionDigest: compositionWith(steps),
      // The list that the chat began under. A newer one that fits it (listFits, above) counts for the calls, so the same chat starts again under it.
      policyDigest: sha256Hex(JSON.stringify({ tools: init.tools ?? tools, signedTools: tools === "workspace" ? init.expectedToolsDigest ?? loadVerifiedToolsConfigSnapshot(params.workspace).digestSha256 : null, approval, ...modeIdentity, mcp: mcpIdentity,
        ...(validation === undefined ? {} : { validation }),
        ...toolScope })),
      ...(composed ? { composedApproval: composed } : {}), ...(init.way === "plan" ? { planMode: true as const } : init.way === "read" ? { planMode: "read" as const } : {}),
      ...(init.steeringTaskId !== undefined && init.askUser !== true && init.toolNames?.includes("ask_user") ? { questionsEndAnswer: true as const } : {}),
      tools, maxSteps: steps, ...shellOptIn, commandLimits: init.commandLimits, ...trustOptIn, ...(compaction === undefined ? {} : { compaction }), ...toolScope,
      // A chat with tool programs and without the folder changes no file here, so the checks of the folder stay out.
      ...(mcp.length > 0 && toolNames?.length === 1 && toolNames[0] === "tool_search" ? { verifyOnStop: false as const } : {}),
      ...(validation === undefined ? {} : { validation }), ...lease,
      // `agent` exists by the time any session is composed; its connection carries the client request.
      ...(init.askUser === true ? { askUser: acpAskUserAnswerer({ workspace: params.workspace, request: (method, body, signal) => agent.connection.request(method, body, signal) }) } : {}),
      ...(searches === undefined ? {} : { webSearchProvider: searches })
    });

  if (init.reviewerSessionTokenFile !== undefined && !approval) throw new Error("--reviewer-session-token-file requires a signed approval gate.");
  if (init.reviewerReason !== undefined && init.reviewerSessionTokenFile === undefined) throw new Error("--reviewer-reason requires --reviewer-session-token-file.");
  if (init.reviewerSessionTokenFile !== undefined) readNativeApprovalActor(init.workspace, init.reviewerSessionTokenFile); // Refuse a dead login at launch, not at the first approval.
  const permission = approval === undefined ? undefined : createAcpPermissionHandler({ workspace: init.workspace, agentId: init.agentId,
    cli: { execPath: process.execPath, execArgv: process.execArgv, entry: init.cliEntry ?? process.argv[1] ?? "" },
    ...(init.editor === undefined ? {} : { editor: init.editor }),
    ...(init.reviewerSessionTokenFile === undefined ? {} : { reviewer: { tokenFile: init.reviewerSessionTokenFile, ...(init.reviewerReason === undefined ? {} : { reason: init.reviewerReason }) } }),
    log: message => stderr.write(`amc acp: ${message}\n`) });
  const claimant = { pid: process.pid, hostId: hostname(), bootId: randomUUID(), startedAt: Date.now() };
  const nativeSession = (session: AgentSessionInit & { sessionId: string }, signal: AbortSignal, resumed: boolean, approvalRaised?: AcpApprovalRaisedHook) => {
    if (stop.conditions.length > 0) session = { ...session, runLimits: { limits: stop.limits, ...(resumed && stop.limits.maxTotalTokens !== undefined
      ? priorUse(session.workspace, stop.limits, loadSessionEventHistory({ workspace: session.workspace, sessionId: session.sessionId, agentId: session.agentId }).events) : {}) } };
    return prepareAcpNativeSession({
    // The original signed identity pins this recovery rule. A replacement writer can only summarize prior work.
    session: resumed && init.detachedTask ? recoveryOnly(session) : session, signal, ...(resumed ? { claimant } : {}),
    ...(approval && !(resumed && init.detachedTask) ? { approval: askAll ? composed!.gate! : approval } : {}), ...(helpers ? { helpers } : {}), ...(mcp.length ? { mcp: mcp.map(entry => entry.config) } : {}),
    ...(init.credentialsHome === undefined ? {} : { credentialsHome: init.credentialsHome }),
    ...(init.credentialsFile === undefined ? {} : { credentialsFile: init.credentialsFile }),
    initiator: init.initiator ?? cliInitiator(),
    onApprovalRaised: event => {
      if (approvalRaised) approvalRaised(session.sessionId, event);
      else stderr.write(`amc acp: signed approval pending: ${event.approvalRequestId}\n`);
    } })
    // The person keeps one of this session's tool programs off (src/mcp/mcpUse.ts). The editor gets the sentence and the code of the list.
    .catch((error: unknown) => { throw error instanceof McpKeptOff ? new AcpFailure(ACP_ERROR.startupRefused, error.message, { reason: error.code }) : error; });
  };
  /**
   * Both fork operations acquire the lease before opening a child. Standard fork
   * inherits supported verified context; the explicit legacy operation records
   * lineage only, or copies the words as plain text. Release the child, then use the same resume and native
   * composition gates as session/load.
   */
  const forkNative = (params: AcpForkSessionParams, inheritConversation: boolean): ReturnType<typeof nativeSession> => {
    const lease = sessionLease();
    const identity = sessionOptions({ ...params, sessionId: params.parentSessionId }, lease);
    const { service } = forkSession({ workspace: params.workspace, parentSessionId: params.parentSessionId, claimant, agentId: params.agentId, inheritConversation,
      ...(params.words === undefined ? {} : { words: params.words }),
      ai: { provider: route.providerId, model: route.models?.[0] ?? "" }, leaseToken: lease.leaseToken,
      harnessVersion: identity.harnessVersion, compositionDigest: identity.compositionDigest, policyDigest: identity.policyDigest });
    const forked = redactingSessionFor(service);
    const { orphanSessions } = nativeStartNotice(service);
    try { forked.releaseWithoutClosing(); } catch (error) { forked.disposeWithoutClosing(); throw error; }
    const resumed = nativeSession(sessionOptions({ ...params, sessionId: service.sessionId }, lease), params.signal, true, params.approvalRaised);
    return orphanSessions === undefined ? resumed : resumed.then(session => ({ ...session, orphanSessions: session.orphanSessions ?? orphanSessions }));
  };

  const agent = createAcpAgent({
    ...steering,
    workspace: init.workspace,
    agentId: init.agentId,
    nativeExecution: { tools, signedApprovalGate: approval !== undefined, reviewedMcpConfigured: mcp.length > 0, taskValidation: true },
    promptRoute: registry.pin({ providerId: route.providerId, model: route.models?.[0] ?? "" }),
    orderedImageInput: true,
    audioInput: true,
    ...(init.inputBytes === undefined ? {} : { inputBytes: init.inputBytes }),
    forkSessionFactory: params => init.forkSessionFactory === undefined
      ? forkNative(params, true) : init.forkSessionFactory({ ...params, ...sessionLease() }),
    lineageForkFactory: params => forkNative(params, params.words !== undefined),
    write: createAcpStdioSink(stdout),
    sessionFactory: params => nativeSession(sessionOptions(params), params.signal, false, params.approvalRaised),
    ...(init.keepChats === true ? { keptChats: keptChats({ workspace: init.workspace, agentId: init.agentId,
      // Only the two fingerprints are read, and no chat is opened, so no lease is made.
      controls: () => sessionOptions({ sessionId: "", workspace: init.workspace, agentId: init.agentId }, { leaseToken: "" }) }) } : {}),
    resumeSessionFactory: params => nativeSession(sessionOptions(params), params.signal, true, params.approvalRaised),
    ...(permission === undefined ? {} : { onApprovalRaised: event => permission.handle(event) }),
    // Skills only: `amc acp` loads no native extensions, so nothing else is runnable here. The same roots an ACP prompt
    // resolves (`prepareSkillTurn` in agentSession: AMC's home and this folder), so a command offered here is one it can run.
    availableCommands: () => governedSkillCatalog(workspaceSkillRoots(init.workspace)).skills
      .map(skill => ({ name: skill.name, description: skill.description, input: { hint: "text after the command name" } })),
    onUnusable: () => { void close().catch(reportShutdownFailure); },
    // stderr, never stdout. See the module note.
    log: (message) => { stderr.write(`amc acp: ${message}\n`); }
  });

  const onData = (chunk: Buffer): void => agent.connection.ingest(chunk);
  // A client that closes its side has ended the conversation; there is nothing
  // further to read and nothing more worth saying.
  const reportShutdownFailure = (): void => {
    stderr.write("amc acp: shutdown could not cleanly settle every owned session\n");
    process.exitCode = 1;
  };
  const onEnd = (): void => {
    agent.connection.end();
    void close().catch(reportShutdownFailure);
  };
  const onOutputError = (): void => {
    // An async EPIPE must abort in-flight work even if write previously accepted
    // its bytes. There is no safe success response on this failed transport.
    process.exitCode = 1;
    try { stderr.write("amc acp: output transport failed; active requests were aborted\n"); } catch { /* preserve cancellation when both streams fail */ }
    agent.connection.close();
    void close().catch(reportShutdownFailure);
  };
  let closePromise: Promise<void> | undefined;

  function close(): Promise<void> {
    if (closePromise) return closePromise;
    stdin.off("data", onData);
    stdin.off("end", onEnd);
    closePromise = (async () => {
      try { await agent.close(); }
      finally {
        stdout.off?.("error", onOutputError);
        await credentials.close();
      }
    })();
    return closePromise;
  }

  stdout.on?.("error", onOutputError);
  stdin.on("data", onData);
  stdin.once("end", onEnd);

  return {
    agent,
    close
  };
}
