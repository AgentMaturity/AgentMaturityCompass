/** Operator connections may be used for background tasks. Interactive trial sessions stay in their own list. */
export const STUDIO_KEY_PROVIDERS = ["openai", "openai-responses", "anthropic", "deepseek", "gemini", "gemini-audio",
  "groq", "mistral", "xai", "openrouter", "together", "fireworks"] as const;
export const STUDIO_LOCAL_PROVIDERS = ["ollama", "lmstudio", "vllm", "llamacpp"] as const;
export const STUDIO_NATIVE_PROVIDERS = ["stub", ...STUDIO_KEY_PROVIDERS, ...STUDIO_LOCAL_PROVIDERS] as const;
export const STUDIO_TRIAL_PROVIDERS = [...STUDIO_NATIVE_PROVIDERS, "chatgpt"] as const;
