/**
 * HP-09: a signed preset's fallback routes as runnable routes for `agent-loop run` (and chat, which runs it per turn).
 *
 * Each route is built and checked like the first one, before any session opens: its origin and credential reference
 * (defaulted as `--provider` defaults them, never guessed), its request params with the same reasoning and effort flags,
 * and a configured credential. One that fails refuses the whole run in words; a list is never shortened quietly.
 */
import type { LlmRouteConfig } from "../llm/adapter/adapterRegistry.js";
import type { LoopRoute } from "../agent/stepRunner.js";
import { STUB_PROVIDER_ID } from "../agent/stubProvider.js";
import { nativeRouteFor, paramsFor, type ParamsOptions, type RouteOptions } from "../cli-agent-options.js";
import type { AgentPreset } from "../presets/agentPresets.js";
import { escapeTerminalControls } from "../utils/terminalEscape.js";
import { nativeRouteDefaults } from "../llm/nativeRouteDefaults.js";

export interface FallbackSelection {
  /** Registered beside the first route. */
  readonly routes: readonly LlmRouteConfig[];
  readonly turn: { readonly fallbackRoutes?: readonly LoopRoute[] };
}

export interface FallbackInput {
  readonly preset: AgentPreset | undefined;
  readonly providerId: string;
  readonly model: string | undefined;
  readonly maxTokens: number;
  readonly options: RouteOptions & ParamsOptions;
  /** Null when the reference is configured, else the refusal's words (the first-use guide's MISSING_CREDENTIAL). */
  readonly missingCredential: (route: { readonly providerId: string; readonly model: string; readonly baseUrl?: string; readonly credential?: string }) => Promise<string | null>;
}

const NONE: FallbackSelection = Object.freeze({ routes: Object.freeze([]), turn: Object.freeze({}) });

/** The fallback routes, or a thrown refusal in plain words. */
export async function fallbackRoutesFor(input: FallbackInput): Promise<FallbackSelection> {
  const preset = input.preset, fallbacks = preset?.fallbacks ?? [];
  if (preset === undefined || fallbacks.length === 0) return NONE;
  const id = escapeTerminalControls(preset.id), first = escapeTerminalControls(`${preset.providerId}/${preset.model}`);
  if (input.providerId !== preset.providerId || input.model !== preset.model) {
    throw new Error(`The preset "${id}" lists fallback routes for ${first}. --provider or --model changes the first `
      + "route, so that list no longer applies. Run without them, or choose a preset written for the route you want.");
  }
  // Chat forwards the first route's default origin explicitly; only an origin other than the provider's default is refused.
  if (input.options.baseUrl !== undefined && input.options.baseUrl !== nativeRouteDefaults(preset.providerId)?.defaultBaseUrl) {
    throw new Error(`The preset "${id}" lists fallback routes, and --base-url would change where the first route sends requests, outside `
      + "what the signed list was written for. Run without --base-url, or choose a preset without fallbacks.");
  }
  const routes: LlmRouteConfig[] = [], loopRoutes: LoopRoute[] = [];
  for (const fallback of [{ providerId: preset.providerId, model: preset.model }, ...fallbacks]) {
    if (fallback.providerId === STUB_PROVIDER_ID || fallback.providerId.startsWith("pi-ai:")) {
      throw new Error(`The route ${escapeTerminalControls(fallback.providerId)} cannot be part of a fallback list: only native network routes can stand in for each other.`);
    }
  }
  const { maxRetries, retryMaxDelay, retryMaxProviderDelay } = input.options;
  const retry = { ...(maxRetries === undefined ? {} : { maxRetries }), ...(retryMaxDelay === undefined ? {} : { retryMaxDelay }),
    ...(retryMaxProviderDelay === undefined ? {} : { retryMaxProviderDelay }) };
  for (const fallback of fallbacks) {
    const where = `Fallback route ${escapeTerminalControls(`${fallback.providerId}/${fallback.model}`)} in preset "${id}"`;
    let route: LlmRouteConfig, params: Record<string, unknown>;
    try {
      route = nativeRouteFor(fallback.providerId, { ...retry, patience: input.options.patience ?? "auto", effort: input.options.effort, reasoningEffort: input.options.reasoningEffort, ...(fallback.baseUrl === undefined ? {} : { baseUrl: fallback.baseUrl }),
        ...(fallback.credential === undefined ? {} : { credential: fallback.credential }) }, fallback.model, process.cwd());
      params = paramsFor(fallback.providerId, input.maxTokens, { ...input.options, fast: undefined, contextWindow: undefined, baseUrl: route.baseUrl, model: fallback.model });
    } catch (error) { throw new Error(`${where}: ${error instanceof Error ? error.message : "it cannot be built"}`); }
    const missing = route.credentialRef === null ? null : await input.missingCredential(fallback);
    if (missing !== null) throw new Error(`${where}: ${missing}`);
    routes.push(route);
    loopRoutes.push({ providerId: fallback.providerId, model: fallback.model, params });
  }
  return { routes, turn: { fallbackRoutes: loopRoutes } };
}
