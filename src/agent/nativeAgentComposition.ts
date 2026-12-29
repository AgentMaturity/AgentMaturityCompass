/**
 * The one composition every native surface builds an agent through (GAP-WP39).
 *
 * WHY. Three builders used to assemble session + prompt + driver on their own:
 * the kernel's `runComposedTurn` (agent-loop), `composeAgentSession` (ACP stdio,
 * Studio native tasks, which run ACP, and the SDK) and `createDriverRunner`
 * (delegated children). Only the kernel installed the context pre-step, so
 * workspace instruction files, the time context and the governance section
 * reached the model on `amc agent-loop` alone (DXA-06, D51). And every builder
 * sealed a session whose composition threw as `completed` (DXA-13).
 *
 * WHAT IS SHARED HERE. {@link composeNativePrompt} is the prompt half — profile
 * registry, context-plugin host and the pre-step hook that delivers them — and
 * the kernel's `PromptSeamService` is built on it too, so all four surfaces
 * assemble the same sections from the same profile. {@link composeNativeAgent}
 * is the session half the kernel-free builders share: open, tools, prompt row,
 * admission, route check and driver, in that order, settling the session as
 * {@link COMPOSITION_FAILED} when any of it throws. The kernel keeps its Cordis
 * fibers (the loop fiber owns cancellation on dispose) and uses the prompt half
 * and the same failure reason.
 *
 * KERNEL-FREE, like everything else under src/agent/: no `@amc/*` import.
 */
import type { CallerHarnessInputs } from "../harness/harnessEvidence.js";
import type { LoopHooks, NativeContextSession, PreStepDecision, PreStepInput } from "./loopTypes.js";
import { NO_HOOKS } from "./loopTypes.js";
import { AgentDriver, type AgentDriverInit } from "./agentDriver.js";
import type { LoopLlm, LoopRoute } from "./stepRunner.js";
import type { AgentToolSeam } from "./toolSeam.js";
import type { SessionService } from "../session/sessionService.js";
import type { SessionOpenParams } from "../session/sessionApiTypes.js";
import { buildAgentPromptRegistry, type AgentPromptProfile } from "../prompt/agentPromptProfile.js";
import type { PromptAssemblyRegistry } from "../prompt/assembly/promptRegistry.js";
import type { PromptAssembly } from "../prompt/assembly/promptTypes.js";
import { renderPrompt } from "../prompt/assembly/interpolate.js";
import { ContextPluginHost } from "../prompt/context/contextHost.js";
import { createContextPreStep } from "../prompt/context/contextPreStep.js";
import { compositionSource, type CompositionSource } from "../prompt/context/compositionProvenance.js";
import { createSessionTouches, lastRecordedContextSnapshot, prepareCompositionEvidence, recordCompositionSources, recordNativeComposition } from "../prompt/context/nativeCompositionContext.js";
import { withoutRepeats, type AskedAi } from "../prompt/context/unchangedParts.js";
import { createUntrustedContentRecorder } from "../prompt/context/untrustedContentEvidence.js";
import { projectNativeResourceStatus, type NativeResourceStatus } from "../prompt/context/nativeResourceStatus.js";
import { LlmRouteError } from "../llm/adapter/adapterRegistry.js";

/** The `session/close` reason of a session whose composition threw: it never became ready, so it did not complete. */
export const COMPOSITION_FAILED = "composition_failed";

export interface NativePrompt {
  readonly registry: PromptAssemblyRegistry;
  readonly host: ContextPluginHost;
  /** Bind as `LoopHooks.preStep`: refreshes the context plugins and commits their snapshot before each step. */
  readonly preStep: (input: PreStepInput, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>;
  resourceStatus(): NativeResourceStatus;
  /** Removes the context registrations. */
  dispose(): void;
}

/** A profile's registry, plugin host and context pre-step, wired to each other. */
export interface NativePromptOptions {
  readonly sessionId?: string;
  readonly newMessageId?: () => string;
  readonly session?: NativeContextSession;
  readonly resourceStatus?: () => NativeResourceStatus;
  /** The AI that the steps ask, so that a switch to another one sends every part whole again. */
  readonly route?: AskedAi;
}

export function composeNativePrompt(profile: AgentPromptProfile, options: NativePromptOptions = {}): NativePrompt {
  const registry = buildAgentPromptRegistry(profile);
  const host = new ContextPluginHost(profile.contextPlugins);
  const touches = createSessionTouches();
  const recordUntrusted = createUntrustedContentRecorder();
  let disposed = false;
  const seam = createContextPreStep({ registry, host,
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(options.newMessageId === undefined ? {} : { newMessageId: options.newMessageId }),
    touchedPaths: input => {
      const session = input.contextSession ?? options.session;
      return session === undefined ? [] : touches(session).paths;
    },
    touchedFiles: input => {
      const session = input.contextSession ?? options.session;
      return session === undefined ? [] : touches(session).files;
    },
    previousSnapshot: input => {
      const session = input.contextSession ?? options.session;
      return session === undefined ? undefined : lastRecordedContextSnapshot(session);
    },
    withoutRepeats: (input, contexts) => {
      const session = input.contextSession ?? options.session;
      return session === undefined ? contexts : withoutRepeats(session, contexts, options.route);
    },
    onSnapshot: (input, contexts, snapshot) => {
      const session = input.contextSession ?? options.session;
      if (session !== undefined) recordCompositionSources(session, "context", [
        ...contexts.flatMap(context => host.sources(context.name) ?? [compositionSource("context", context.name, context.text)]),
        compositionSource("prompt", "runtime-context-source", snapshot)
      ], input);
      // HP-20: what the scan found in this snapshot's outside text (or withheld), once per source and digest.
      if (session !== undefined) recordUntrusted(session, host.findings());
    }
  });
  return { registry, host, preStep: seam.preStep,
    resourceStatus: () => !disposed && options.resourceStatus !== undefined ? options.resourceStatus() : projectNativeResourceStatus(),
    dispose: () => { disposed = true; seam.dispose(); } };
}

/** Composed from a profile (a root agent), or inherited as already-rendered text and control (a delegated child). */
type NativeAgentPrompt =
  | { readonly profile: AgentPromptProfile; readonly notify?: LoopHooks["notify"] }
  | { readonly text: string; readonly hooks: LoopHooks };

export interface NativeAgentInit {
  /** Constructed by the caller (redaction wrapper, resume or fresh); opened here when `open` is given. */
  readonly session: SessionService;
  /** Absent: the session is already open (resumed). */
  readonly open?: SessionOpenParams;
  readonly prompt: NativeAgentPrompt;
  readonly makeLlm: (session: SessionService) => LoopLlm;
  readonly route: LoopRoute;
  /** Composes the tool surface after the session opens; resources it creates are the caller's to close. */
  readonly tools: (session: SessionService) => AgentToolSeam;
  /** Owned resources must drain while the session writer is still open. */
  readonly cleanup?: () => Promise<boolean>;
  readonly hasOwnedWork?: () => boolean;
  /** Runs after the prompt row and before the driver: admission checks and control rows. A throw fails composition. */
  readonly admit?: (composed: { readonly systemPrompt: string; readonly tools: AgentToolSeam; readonly hooks: LoopHooks; readonly harnessDigest: () => string | null }) => void;
  readonly driver?: Pick<AgentDriverInit, "validation" | "verifyOnStop" | "config" | "compactionRule" | "runLimits">;
  readonly resourceStatus?: () => NativeResourceStatus;
  readonly compositionSources?: readonly CompositionSource[];
  /** HP-35: the caller's harness inputs (credentials home, run extras such as a sub-agent's definition). */
  readonly harness?: CallerHarnessInputs;
  readonly approvalSettings?: Pick<import("../harness/harnessSettings.js").RunSettingInputs, "approvalMode" | "approvalGate" | "planMode">;
  /** Stands around the step hook of the prompt, built once the tools are there. */
  readonly aroundPreStep?: (inner: LoopHooks["preStep"]) => LoopHooks["preStep"];
}

export interface NativeAgent {
  readonly driver: AgentDriver;
  readonly session: SessionService;
  readonly systemPromptEventId: string;
  /** The section names of the system prompt as assembled (not as registered). */
  readonly promptSections: readonly string[];
  resourceStatus(): NativeResourceStatus;
  /** Close admission and await bounded driver/resource cleanup before sealing. */
  shutdown(): Promise<boolean>;
  /** Releases the composition's own registrations. Session lifetime stays with the surface. */
  dispose(): void;
}

/**
 * Compose one native agent.
 *
 * @throws whatever failed. The session is settled first: a session this call
 * opened is closed {@link COMPOSITION_FAILED}, a resumed one is released for a
 * later resume, and one that never opened is disposed. The caller must not
 * close it again.
 */
export function composeNativeAgent(init: NativeAgentInit): NativeAgent {
  const session = init.session;
  let opened = false;
  let prompt: NativePrompt | undefined;
  try {
    if (init.open !== undefined) { session.open(init.open); opened = true; }
    const tools = init.tools(session);
    let systemPrompt: string;
    let hooks: LoopHooks;
    let promptSections: readonly string[];
    let promptAssembly: PromptAssembly | string;
    if ("profile" in init.prompt) {
      prompt = composeNativePrompt(init.prompt.profile, { sessionId: session.sessionId, session, route: init.route,
        ...(init.resourceStatus === undefined ? {} : { resourceStatus: init.resourceStatus }) });
      const assembly = prompt.registry.assemble({ sessionId: session.sessionId });
      promptAssembly = assembly;
      // Rendered before any row: an unknown `{{variable}}` throws with nothing sent.
      systemPrompt = renderPrompt(assembly);
      promptSections = assembly.sections.map(section => section.name);
      hooks = { ...NO_HOOKS, notify: init.prompt.notify ?? NO_HOOKS.notify, preStep: init.aroundPreStep?.(prompt.preStep) ?? prompt.preStep };
    } else {
      systemPrompt = init.prompt.text;
      promptAssembly = systemPrompt;
      hooks = init.prompt.hooks;
      promptSections = [];
    }
    const llm = init.makeLlm(session);
    // An unknown route is a composition failure, not a turn that errors at its first request.
    const pinned = init.route.pinned ?? llm.pin?.({ providerId: init.route.providerId, model: init.route.model });
    if (pinned !== undefined && (pinned.providerId !== init.route.providerId || pinned.model !== init.route.model)) {
      throw new LlmRouteError("AMC_LLM_ROUTE_INVALID", "the pinned route does not match the selected provider/model");
    }
    const route = pinned === undefined ? init.route : { ...init.route, pinned };
    const systemPromptEventId = session.recordSystemPrompt(systemPrompt).eventId;
    const evidence = prepareCompositionEvidence(session, () => recordNativeComposition(session, promptAssembly, tools, init.route, init.compositionSources, undefined,
      { settings: { ...init.approvalSettings, ...(init.driver?.runLimits === undefined ? {} : { runLimits: init.driver.runLimits.limits }), ...(init.driver?.verifyOnStop === false ? { verifyOnStop: false as const } : {}), ...(init.driver?.validation === undefined ? {} : { validation: init.driver.validation }) },
        ...(init.harness === undefined ? {} : { caller: init.harness }) }));
    init.admit?.({ systemPrompt, tools, hooks, harnessDigest: evidence.harnessDigest });
    evidence.record();
    const driver = new AgentDriver({ session, llm, route, systemPromptEventId, tools, hooks,
      ...(init.driver?.runLimits === undefined ? {} : { runLimits: init.driver.runLimits }),
      ...(init.driver?.validation === undefined ? {} : { validation: init.driver.validation }),
      ...(init.driver?.verifyOnStop === undefined ? {} : { verifyOnStop: init.driver.verifyOnStop }),
      ...(init.driver?.config === undefined ? {} : { config: init.driver.config }),
      ...(init.driver?.compactionRule === undefined ? {} : { compactionRule: init.driver.compactionRule }) });
    const composedPrompt = prompt;
    let shutdown: Promise<boolean> | undefined;
    let disposed = false;
    return { driver, session, systemPromptEventId, promptSections,
      resourceStatus: () => !disposed && init.resourceStatus !== undefined ? init.resourceStatus() : projectNativeResourceStatus(),
      shutdown: () => {
        if (!shutdown) {
          const idle = driver.dispose();
          let cleanup: Promise<boolean>;
          try { cleanup = init.cleanup?.() ?? Promise.resolve(true); } catch { cleanup = Promise.resolve(false); }
          shutdown = Promise.all([idle, cleanup]).then(results => results.every(Boolean), () => false);
        }
        return shutdown;
      },
      dispose: () => { disposed = true; void driver.dispose(); composedPrompt?.dispose(); } };
  } catch (error) {
    prompt?.dispose();
    const how = opened ? "close" : init.open === undefined ? "release" : "dispose";
    if (init.hasOwnedWork?.()) {
      // A failed composition can still have resources created by a tool mount. Never seal ahead of their cleanup.
      void Promise.resolve().then(() => init.cleanup?.()).then(
        confirmed => settleFailedComposition(session, confirmed === true ? how : "dispose"),
        () => settleFailedComposition(session, "dispose"));
    } else settleFailedComposition(session, how);
    throw error;
  }
}

/** Settle a session whose composition threw. Never `completed`; a refused settle leaves it visibly unsealed. */
export function settleFailedComposition(session: SessionService, how: "close" | "release" | "dispose"): void {
  try {
    if (how === "close") session.close({ reason: COMPOSITION_FAILED });
    else if (how === "release") session.releaseWithoutClosing();
    else session.disposeWithoutClosing();
  } catch {
    // Retain the composition error; the evidence stays unsealed rather than claiming a seal.
    try { session.disposeWithoutClosing(); } catch { /* already disposed */ }
  }
}
