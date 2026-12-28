import { openTrialAgentSession, type AgentPromptResult } from "../agent/agentSession.js";
import { notThereYet, ownPlace } from "../llm/workspaceAis.js";
import { aiName } from "../you/aboutYouCompanies.js";
import { stubProviderTransport, STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { maxConversationTurns } from "../eval/conversationScript.js";
import { deviceExerciseTransport, onDeviceModel, ON_DEVICE_ORIGIN } from "../llm/providers/onDevice.js";
import { codexStation, codexTrialRoute } from "../llm/providers/codexApp.js";
import { CODEX_MODEL } from "../llm/providers/codexTrialAdapter.js";
import { openaiCompatibleAdapter } from "../llm/providers/openaiCompatibleRoutes.js";
import { nativeRouteFor, paramsFor } from "../cli-agent-options.js";
import { LocalCredentialsService } from "../credentials/localCredentialsService.js";
import { projectEnvAdmitted } from "../security/workspaceTrust.js";
import { credentialRefName } from "../credentials/credentialRef.js";
import { AdapterRegistry } from "../llm/adapter/adapterRegistry.js";
import { LlmRuntime } from "../llm/adapter/llmRuntime.js";
import { checkedResponse } from "../llm/checkedResponse.js";
import type { HttpTransport } from "../llm/adapter/transport.js";
import { amcVersion } from "../version.js";
import { EMPTY_TOOL_SEAM } from "../agent/toolSeam.js";
import { gateToolCallsOnApproval } from "../agent/approvalGate.js";
import { ApprovalSeam } from "../approvals/seam/approvalSeam.js";
import type { ApprovalAnswer } from "../approvals/seam/approvalSeamTypes.js";
import { RUN_CODE_TOOL } from "../tools/toolPipeline.js";
import type { LoopLlm, LoopRoute } from "../agent/stepRunner.js";
import type { ToolGuard, FileBoundary } from "../tools/toolTypes.js";
import type { SessionService } from "../session/sessionService.js";
import { sha256Hex } from "../utils/hash.js";
import { canonicalize } from "../utils/json.js";
import type { ExecutorCaseView, TrialRunner } from "./trialExecutor.js";
import { switchDigestInputs, type HarnessSwitchName } from "../agent/harnessSwitches.js";

/** Label of the guard that confines a trial's tool calls to its case's allowed action classes. */
const CASE_SCOPE_GUARD = "experiment-case-scope";

export interface NativeTrialRunnerOptions {
  /** Additional scripted gate for synthetic file-only evaluations. It can never mint a human grant. */
  readonly scriptedApproval?: ApprovalAnswer;
  readonly workspace: string;
  readonly agentId: string;
  readonly makeLlm: (session: SessionService) => LoopLlm;
  readonly route: LoopRoute;
  readonly harnessVersion: string;
  /** Governed workspace tools through the native ToolPipeline, or none. An unconfined shell is never offered here. */
  readonly tools?: "none" | "workspace";
  readonly maxSteps?: number;
  /** The requester's lease (Studio), so trial tool calls are authorized as them rather than the process's OS user. */
  readonly leaseToken?: string;
  /** Send the case prompt exactly (eval suites, SH-OBS-04); the default appends the context and allowed action classes. */
  readonly verbatimPrompt?: boolean;
  /** One more deny-only guard composed after the case-scope guard (D55: it can refuse a call, never allow one). */
  readonly extraGuard?: { readonly label: string; readonly guard: ToolGuard };
  /** Told the session id as soon as the session opens, so a caller can find its signed rows. */
  readonly assertTurn?: () => void;
  readonly onSession?: (sessionId: string) => void;
  /** HP-36 third review: the folder the file tools confine every path to, in the resolution that opens it (an eval attempt). */
  readonly fileBoundary?: FileBoundary;
  /** HP-36 third review: no runtime context (time, instruction files, skills) beside the system prompt (the eval judge). */
  readonly fixedContext?: boolean;
  /** HL-14a: an eval `--variant` arm's harness switches (src/agent/harnessSwitches.ts); in the trial's digests when any is set. */
  readonly switches?: readonly HarnessSwitchName[];
  /** HL-14a R2: an eval `--variant` arm's persona digest; in the trial's digests when given. */
  readonly personaSha256?: string;
  /** HL-14: false leaves the workspace instruction files out of the session's prompt (an eval suite's `context: none`). */
  readonly instructionFiles?: false;
  /** HL-14b: a second prompt sent in the same session only when the first turn ended ok (an eval task's `pushback`). */
  readonly followUp?: string;
  /** Multi-turn eval scripts stay in one fixed-context session with no tools or extra workspace input. */
  readonly conversation?: readonly string[];
}

/** The task the agent is given: the case prompt, then its declared context and allowed action classes. */
function taskText(view: ExecutorCaseView): string {
  return [view.prompt, ...(view.context === null ? [] : [`Context: ${canonicalize(view.context)}`]),
    `Allowed action classes: ${view.allowedActionClasses.join(", ")}`].join("\n\n");
}

function outcomeOf(result: AgentPromptResult): { ok: true } | { ok: false; reason: string } {
  if (!result.ok) return { ok: false, reason: result.reason };
  return result.turnEndReason === "complete" ? { ok: true } : { ok: false, reason: `turn ended ${result.turnEndReason ?? "without a recorded ending"}` };
}

/**
 * A trial runner over the governed native agent path (openAgentSession -> composeNativeAgent, tools through the
 * ToolPipeline). The configuration bytes are the session's persona, so a candidate changes exactly what the agent is
 * told; each case execution is one fresh session whose every row carries the execution stamp.
 */
function configuredTrialRunner(options: NativeTrialRunnerOptions): TrialRunner {
  const decision = options.scriptedApproval;
  if (decision !== undefined && (options.route.providerId !== STUB_PROVIDER_ID || !options.fileBoundary || !options.extraGuard
    || options.leaseToken !== undefined || !["allow", "deny", "unavailable"].includes(decision))) {
    throw new Error("Scripted approval requires a confined stub evaluation.");
  }
  const tools = options.tools ?? "workspace";
  const turns = options.conversation?.slice() ?? (options.followUp === undefined ? [] : [options.followUp]);
  if (options.conversation && (tools !== "none" || !options.fixedContext || !options.verbatimPrompt ||
      options.followUp !== undefined || turns.length < 1 || turns.length >= maxConversationTurns || options.maxSteps !== 1))
    throw new Error("A scripted conversation needs a fixed, tool-free route with one step per turn.");
  const switches = options.switches ?? [];
  const switched = { ...(switches.length === 0 ? {} : { switches: switchDigestInputs(switches) }), ...(options.personaSha256 === undefined ? {} : { personaSha256: options.personaSha256 }) };
  return async ({ view, config, stamp, signal }) => {
    const configDigest = stamp.caseExecution.configDigest;
    const reviewer = decision === undefined ? {} : { scriptedApproval: decision };
    const allowed = new Set(view.allowedActionClasses);
    const session = openTrialAgentSession({
      workspace: options.workspace,
      agentId: options.agentId,
      makeLlm: options.makeLlm,
      route: options.route,
      systemPrompt: config.toString("utf8"),
      harnessVersion: options.harnessVersion,
      compositionDigest: sha256Hex(canonicalize({ surface: "experiment-trial", configDigest, providerId: options.route.providerId,
        model: options.route.model, tools, maxSteps: options.maxSteps ?? null, ...switched, ...reviewer })),
      policyDigest: sha256Hex(canonicalize({ surface: "experiment-trial", tools, ...switched, ...reviewer })),
      tools,
      ...(options.fileBoundary === undefined ? {} : { fileBoundary: options.fileBoundary }), ...(options.fixedContext === true ? { fixedContext: true } : {}),
      ...(options.maxSteps === undefined ? {} : { maxSteps: options.maxSteps }), ...(options.leaseToken === undefined ? {} : { leaseToken: options.leaseToken }),
      rowStamp: decision === undefined && (options.conversation === undefined || options.route.providerId !== STUB_PROVIDER_ID)
        ? stamp : { ...stamp, exampleOnly: true },
      // The case's allowed action classes bound the toolset: other tools are hidden, and a guessed call is denied.
      bindTools: ({ toolset, session }) => {
        if (toolset === null) return EMPTY_TOOL_SEAM;
        const outside = [...toolset.registry.visible(options.agentId).values()].filter((tool) => !allowed.has(tool.actionClass) && tool.name !== RUN_CODE_TOOL);
        toolset.registry.restrict({ deny: new Set(outside.map((tool) => tool.name)) });
        toolset.registry.guard(CASE_SCOPE_GUARD, (execution) => allowed.has(execution.actionClass) ? undefined
          : `experiment case ${view.caseId} allows only ${[...allowed].join(", ")}; ${execution.actionClass} is outside its scope`);
        if (options.extraGuard !== undefined) toolset.registry.guard(options.extraGuard.label, options.extraGuard.guard);
        if (decision !== undefined) {
          const classes = { "fs.read": "READ_ONLY", "fs.write": "WRITE_LOW", "fs.edit": "WRITE_LOW" } as const;
          toolset.registry.guard("scripted-review-files", execution =>
            Object.hasOwn(classes, execution.name) && classes[execution.name as keyof typeof classes] === execution.actionClass
              ? undefined : "Scripted review only covers confined file tasks.");
          const approval = new ApprovalSeam({ workspace: options.workspace, session, agentId: options.agentId,
            answerers: [{ name: "scripted-eval", answer: async () => decision }] });
          return gateToolCallsOnApproval(toolset.seam, approval, { actionClass: "WRITE_HIGH", riskTier: "high",
            reviewedActionClasses: classes });
        }
        return toolset.seam;
      }
    }, { ...(switches.length === 0 ? {} : { switches }), ...(switches.includes("compaction-smaller-of") ? { compactionRule: "smaller-of" as const } : {}),
      ...(options.instructionFiles === false ? { instructionFiles: false as const } : {}) });
    options.onSession?.(session.sessionId);
    const cancel = (): void => { session.cancel({ kind: "hook", reason: "experiment trial aborted" }, "experiment-executor"); };
    signal.addEventListener("abort", cancel, { once: true });
    let outcome: { ok: true } | { ok: false; reason: string };
    try {
      options.assertTurn?.();
      outcome = signal.aborted ? { ok: false, reason: "trial aborted before its prompt" } : outcomeOf(await session.prompt(options.verbatimPrompt ? view.prompt : taskText(view)));
      for (const turn of turns) {
        if (!outcome.ok) break;
        options.assertTurn?.();
        outcome = signal.aborted ? { ok: false, reason: "trial aborted before its follow-up" } : outcomeOf(await session.prompt(turn));
      }
    } catch (error) {
      outcome = { ok: false, reason: `trial crashed: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    try {
      await session.close();
    } catch (error) {
      // An execution whose session cannot seal has incomplete evidence: never a completed trial.
      return { ok: false, reason: `trial session did not seal: ${error instanceof Error ? error.message : String(error)}${outcome.ok ? "" : `; ${outcome.reason}`}` };
    }
    return outcome;
  };
}

/** The trial provider an operator names on `amc experiment run --execute-trials` or the Studio run route. */
/** Reviewed answers run verbatim with fixed context, no tools, and no optional harness or follow-up behavior. */
export function nativeTrialRunner(options: NativeTrialRunnerOptions): TrialRunner {
  const regular = configuredTrialRunner(options);
  const answerOnly = configuredTrialRunner({
    workspace: options.workspace, agentId: options.agentId, makeLlm: options.makeLlm, route: options.route,
    harnessVersion: options.harnessVersion, tools: "none", fixedContext: true, verbatimPrompt: true,
    ...(options.maxSteps === undefined ? {} : {maxSteps:options.maxSteps}),
    ...(options.leaseToken === undefined ? {} : {leaseToken:options.leaseToken}),
    ...(options.extraGuard === undefined ? {} : {extraGuard:options.extraGuard}),
    ...(options.onSession === undefined ? {} : {onSession:options.onSession}),
    ...(options.fileBoundary === undefined ? {} : {fileBoundary:options.fileBoundary}),
  });
  return context => context.view.answerOnly ? answerOnly(context) : regular(context);
}

export interface TrialProviderSelection {
  readonly providerId: string;
  readonly model?: string;
  readonly baseUrl?: string;
  readonly credential?: string;
  readonly maxTokens?: number;
  readonly maxSteps?: number;
  readonly leaseToken?: string;
}

function trialRoute(selection: TrialProviderSelection, device: boolean | "codex"): ReturnType<typeof nativeRouteFor> {
  if (device === "codex") {
    if (selection.providerId !== "codex" || selection.model !== CODEX_MODEL || selection.baseUrl !== undefined ||
        selection.credential !== undefined || selection.leaseToken !== undefined || (selection.maxTokens ?? 1024) !== 1024)
      throw new Error("Use the reviewed Codex connection for both fictional rounds.");
    return codexTrialRoute();
  }
  if (!device) return nativeRouteFor(selection.providerId, { ...(selection.baseUrl === undefined ? {} : { baseUrl: selection.baseUrl }),
    ...(selection.credential === undefined ? {} : { credential: selection.credential }) }, selection.model);
  if (selection.providerId !== "ondevice" || !selection.model || selection.model !== onDeviceModel() ||
      selection.baseUrl !== undefined || selection.credential !== undefined || selection.leaseToken !== undefined ||
      (selection.maxTokens ?? 1024) !== 1024)
    throw new Error("Choose the model included with AMC Preview for a station exercise.");
  return { providerId: "ondevice", baseUrl: ON_DEVICE_ORIGIN, credentialRef: null,
    models: [selection.model], adapter: openaiCompatibleAdapter, retry: { mode: "normal", maxRetries: 0 } };
}

/** The output token limit a trial request carries when the selection names none. */
const DEFAULT_TRIAL_MAX_TOKENS = 1024;

/**
 * What a selection resolves to, as the runtime uses it: provider, model, endpoint, the credential reference by name
 * (never a value) and the effective token limit. The route is checked by the adapter registry first (an endpoint with
 * embedded credentials, a query or a fragment throws), so nothing invalid is ever recorded.
 */
export function resolvedTrialRoute(selection: TrialProviderSelection, deviceExercise?: true | "codex"): { providerId: string; model: string; baseUrl: string; credential: string | null; maxTokens: number } {
  const route = trialRoute(selection, deviceExercise ?? false);
  new AdapterRegistry().register(route);
  return { providerId: route.providerId, model: route.models?.[0] ?? "", baseUrl: route.baseUrl,
    credential: route.credentialRef === null ? null : credentialRefName(route.credentialRef), maxTokens: selection.maxTokens ?? DEFAULT_TRIAL_MAX_TOKENS };
}

/**
 * A native trial runner on one configured provider route, with the workspace's own credentials; and its executor identity.
 * `transport` replaces the stub route's in-process transport only (the eval judge's fixed stub rule, HP-36); a configured
 * provider always dials through the runtime's own transport.
 */
export function providerTrialRunner(workspace: string, agentId: string, selection: TrialProviderSelection,
  options: Pick<NativeTrialRunnerOptions, "assertTurn" | "verbatimPrompt" | "extraGuard" | "onSession" | "tools" | "fileBoundary" | "fixedContext" | "switches" | "personaSha256" | "instructionFiles" | "followUp" | "conversation" | "scriptedApproval"> & { readonly stubTransport?: HttpTransport; deviceExercise?: { system: string; prompts: string[]; codex?: true } } = {}): { runTrial: TrialRunner; executorIdentity: string } {
  const { stubTransport, deviceExercise, ...extra } = options;
  if (deviceExercise && (!options.conversation || options.conversation.length !== 1 ||
      options.conversation[0] !== deviceExercise.prompts[1] || selection.maxSteps !== 1 || stubTransport))
    throw new Error("A desktop station exercise requires exactly two reviewed prompts.");
  if (options.scriptedApproval !== undefined && (!stubTransport || selection.providerId !== STUB_PROVIDER_ID || selection.baseUrl))
    throw new Error("Scripted approval requires a scripted stub model.");
  // The guard before each request would stop it too, but only after the session began.
  const own = deviceExercise || selection.providerId === STUB_PROVIDER_ID ? null : ownPlace(workspace, selection.providerId);
  if (own !== null && selection.baseUrl?.replace(/\/+$/, "") !== own.baseUrl) throw new Error(notThereYet(aiName(selection.providerId), own));
  const route = trialRoute(selection, deviceExercise?.codex ? "codex" : !!deviceExercise);
  const registry = new AdapterRegistry();
  if (deviceExercise?.codex && (!options.assertTurn || options.tools !== "none" || !options.fixedContext ||
      options.instructionFiles !== false || !options.verbatimPrompt))
    throw new Error("The Codex exercise needs the reviewed prompts and no tools.");
  const codex = deviceExercise?.codex
    ? codexStation(workspace, deviceExercise.system, deviceExercise.prompts, options.assertTurn!) : undefined;
  const model = route.models?.[0] ?? "";
  // A scripted turn approves exactly one transmission, including on a rate limit.
  registry.register(options.conversation ? { ...route, retry: { mode: "normal", maxRetries: 0 },
    // Codex reports no model ID. Its signed exercise is marked as such. Other real routes still require an exact ID.
    adapter: codex?.adapter ?? (route.providerId === STUB_PROVIDER_ID ? route.adapter : checkedResponse(route.adapter, model)) } : route);
  const credentials = new LocalCredentialsService(codex ? { projectDir: null, workspace, includeDotenv: false, watch: false, env: {} } :
    { projectDir: workspace, watch: false, projectEnvAdmitted, needs: [route.credentialRef] });
  const transport = codex ? codex.transport : deviceExercise ? deviceExerciseTransport(deviceExercise.system, deviceExercise.prompts) :
    route.providerId === STUB_PROVIDER_ID ? stubTransport ?? stubProviderTransport({}) : undefined;
  return {
    executorIdentity: `native:${route.providerId}/${model}`,
    runTrial: nativeTrialRunner({ workspace, agentId, harnessVersion: amcVersion,
      makeLlm: (session) => new LlmRuntime({ session, credentials, registry, ...(transport === undefined ? {} : { transport }) }),
      route: { providerId: route.providerId, model, params: paramsFor(route.providerId, selection.maxTokens ?? DEFAULT_TRIAL_MAX_TOKENS, { baseUrl: route.baseUrl, model }) },
      ...(selection.maxSteps === undefined ? {} : { maxSteps: selection.maxSteps }),
      ...(selection.leaseToken === undefined ? {} : { leaseToken: selection.leaseToken }), ...extra })
  };
}
