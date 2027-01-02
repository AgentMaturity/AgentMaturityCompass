import type { BridgeProvider } from "./bridgeConfigSchema.js";

export type BridgeRequestKind =
  | "chat_completions"
  | "responses"
  | "batches"
  | "embeddings"
  | "images"
  | "audio"
  | "messages"
  | "generate_content";

export interface BridgeRouteMatch {
  provider: BridgeProvider;
  requestKind: BridgeRequestKind;
  incomingPath: string;
  gatewayPath: string;
  modelFromPath: string | null;
}

/** The runtime router, API reference and SDK coverage denominator use the same paths.
 * Independent route tests preserve the supported provider URLs and rewrites. */
interface ModelEndpoint {
  readonly provider: BridgeProvider;
  readonly requestKind: BridgeRequestKind;
  readonly path: string;
}

function endpoint(provider: BridgeProvider, requestKind: BridgeRequestKind, suffix: string): ModelEndpoint {
  return Object.freeze({ provider, requestKind, path: `/bridge/${provider}/${suffix}` });
}

const gemini = endpoint("gemini", "generate_content", "v1beta/models/{model}:generateContent");
const [beforeModel, afterModel] = gemini.path.split("{model}") as [string, string];

export const BRIDGE_MODEL_ENDPOINTS: readonly ModelEndpoint[] = Object.freeze([
  endpoint("openai", "chat_completions", "v1/chat/completions"),
  endpoint("openai", "responses", "v1/responses"),
  endpoint("openai", "batches", "v1/batches"),
  endpoint("openai", "embeddings", "v1/embeddings"),
  endpoint("openai", "images", "v1/images/generations"),
  endpoint("openai", "audio", "v1/audio/speech"),
  endpoint("anthropic", "messages", "v1/messages"),
  gemini,
  endpoint("openrouter", "chat_completions", "v1/chat/completions"),
  endpoint("xai", "chat_completions", "v1/chat/completions"),
  endpoint("local", "chat_completions", "v1/chat/completions")
]);

/** Concrete examples for the SDK comparison. The URL parameter is a fixture model name. */
export const BRIDGE_MODEL_ROUTES: readonly string[] = Object.freeze(
  BRIDGE_MODEL_ENDPOINTS.map(({ path }) => path.replace("{model}", "gemini-1.5-pro"))
);
const fixed = new Map(BRIDGE_MODEL_ENDPOINTS.filter(item => item !== gemini).map(item => [item.path, item]));

export function matchBridgeRoute(pathname: string): BridgeRouteMatch | null {
  let item = fixed.get(pathname);
  let modelFromPath: string | null = null;
  if (!item) {
    if (!pathname.startsWith(beforeModel) || !pathname.endsWith(afterModel)) return null;
    const segment = pathname.slice(beforeModel.length, -afterModel.length);
    if (!segment || /[/:]/.test(segment)) return null;
    try { modelFromPath = decodeURIComponent(segment); } catch { return null; }
    item = gemini;
  }
  const { provider, requestKind } = item;
  const suffix = pathname.slice(`/bridge/${provider}`.length);
  const gatewayPath = `/${provider === "xai" ? "grok" : provider}${suffix}`;
  return { provider, requestKind, incomingPath: pathname, gatewayPath, modelFromPath };
}

export function providerDisplayName(provider: BridgeProvider): string {
  switch (provider) {
    case "openai":
      return "OpenAI";
    case "anthropic":
      return "Anthropic";
    case "gemini":
      return "Google Gemini";
    case "openrouter":
      return "OpenRouter";
    case "xai":
      return "xAI Grok";
    case "local":
      return "Local OpenAI-compatible";
  }
}
