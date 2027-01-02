/** Operator connections may be used for background tasks. Interactive trial sessions stay in their own list. */
export const STUDIO_KEY_PROVIDERS = ["openai", "openai-responses", "anthropic", "deepseek", "gemini", "gemini-audio",
  "groq", "mistral", "xai", "openrouter", "together", "fireworks"] as const;
export const STUDIO_LOCAL_PROVIDERS = ["ollama", "lmstudio", "vllm", "llamacpp"] as const;
/** Nobody pays these by use: they run on this computer, or a plan covers them. */
export const UNPAID_PROVIDERS: ReadonlySet<string> = new Set(["stub", "ondevice", "codex", "chatgpt", ...STUDIO_LOCAL_PROVIDERS]);
/** How Ollama names an AI that it runs in its own cloud. That one can cost money. */
export const IN_ITS_CLOUD = /[-:]cloud$/;
export const STUDIO_DRAFT_PROVIDERS = ["stub", "ondevice", "codex", ...STUDIO_LOCAL_PROVIDERS] as const;
export const STUDIO_DRAFT_CONNECTIONS = ["sample", "local", "codex"] as const;
export const STUDIO_NATIVE_PROVIDERS = ["stub", ...STUDIO_KEY_PROVIDERS, ...STUDIO_LOCAL_PROVIDERS] as const;
export const STUDIO_TRIAL_CONNECTIONS = ["sample", "local", "configured", "key", "chatgpt", "codex"] as const;
const interactive = ["chatgpt", "ondevice", "codex"] as const;
export const STUDIO_TRIAL_PROVIDERS = [...STUDIO_NATIVE_PROVIDERS, ...interactive] as const;
// Fixed identities for the desktop paths, shared with their adapters and API description.
export const ON_DEVICE_MODEL = "Qwen3-4B-Instruct-2507-Q4_K_M-3605803b982c";
export const CODEX_MODEL = "codex-default";

type TrialProvider = typeof STUDIO_TRIAL_PROVIDERS[number];
type TrialConnection = typeof STUDIO_TRIAL_CONNECTIONS[number];

/** A connection names the source of the model. The API contract and runner use the same pairs. */
export const STUDIO_TRIAL_ROUTES: readonly { providers: readonly TrialProvider[], connections: readonly TrialConnection[], model?: string }[] = [
  { providers: ["stub"], connections: ["sample"] },
  { providers: ["codex"], connections: ["codex"], model: CODEX_MODEL },
  { providers: ["chatgpt"], connections: ["chatgpt"] },
  { providers: ["ondevice"], connections: ["local"], model: ON_DEVICE_MODEL },
  { providers: STUDIO_LOCAL_PROVIDERS, connections: ["local"] },
  { providers: STUDIO_KEY_PROVIDERS, connections: ["key", "configured"] }
];

export function matchesTrialConnection(provider: TrialProvider, connection: TrialConnection): boolean {
  return STUDIO_TRIAL_ROUTES.some(route => route.providers.includes(provider) && route.connections.includes(connection));
}

export const STUDIO_PRACTICE_CONNECTIONS = STUDIO_TRIAL_CONNECTIONS.filter(value => value !== "sample");
export const STUDIO_PRACTICE_PROVIDERS = STUDIO_TRIAL_PROVIDERS.filter(value => value !== "stub");
export function supportsTrialPractice(provider: TrialProvider, connection: TrialConnection): boolean {
  return matchesTrialConnection(provider, connection) && STUDIO_PRACTICE_PROVIDERS.some(id => id === provider) && STUDIO_PRACTICE_CONNECTIONS.some(id => id === connection);
}
export function isTrialOnlyProvider(provider: typeof STUDIO_TRIAL_PROVIDERS[number]): boolean {
  return provider === "codex";
}
export function isPersonOnlyProvider(provider: string): boolean {
  return interactive.some(id => id === provider);
}
