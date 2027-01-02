/** The flags of a run about trying again, waiting for a silent AI and the prompt cache, as parts of its route. */
import type { RouteOptions } from "../cli-agent-options.js";
import type { LlmRouteConfig } from "../llm/adapter/adapterRegistry.js";
import type { LlmStreamTimeouts } from "../llm/adapter/streamTimeouts.js";
import { LONGEST_PATIENCE_MINUTES, waitsFor } from "../llm/patience.js";
import { credentialOptionalOrigin } from "../llm/providers/openaiCompatibleRoutes.js";
import { isCacheRetention } from "../llm/request/cacheRetentionEncoders.js";
import { DEFAULT_INITIAL_DELAY_MS, DEFAULT_MAX_DELAY_MS, MAX_RETRY_DELAY_MS, type RetryPolicyConfig } from "../llm/retryPolicy.js";
import { STUDIO_LOCAL_PROVIDERS } from "../llm/studioProviders.js";

/** A flag's integer, or a refusal naming the flag; the bounds are the ones resolveRetryPolicy enforces, checked here so the operator reads the flag's name, not a config path. */
function flagInteger(flag: string, raw: string | undefined, min: number, max: number, bound: string): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${flag} must be an integer ${bound}.`);
  return value;
}

function retryFromFlags(options: RouteOptions): RetryPolicyConfig | undefined {
  if (options.maxRetries === undefined && options.retryMaxDelay === undefined && options.retryMaxProviderDelay === undefined) return undefined;
  const maxRetries = flagInteger("--max-retries", options.maxRetries, 0, Number.MAX_SAFE_INTEGER, "of 0 or more");
  const maxDelayMs = flagInteger("--retry-max-delay", options.retryMaxDelay, DEFAULT_INITIAL_DELAY_MS, MAX_RETRY_DELAY_MS,
    `of milliseconds from ${DEFAULT_INITIAL_DELAY_MS} (the initial delay) through ${MAX_RETRY_DELAY_MS}`);
  // Never below the local ceiling, which is the default when --retry-max-delay is absent.
  const localCeiling = maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const maxProviderDelayMs = flagInteger("--retry-max-provider-delay", options.retryMaxProviderDelay, localCeiling, MAX_RETRY_DELAY_MS,
    `of milliseconds from the local ceiling (${localCeiling}, --retry-max-delay) through ${MAX_RETRY_DELAY_MS}`);
  const backoff = { ...(maxDelayMs === undefined ? {} : { maxDelayMs }), ...(maxProviderDelayMs === undefined ? {} : { maxProviderDelayMs }) };
  return { mode: "normal", ...(maxRetries === undefined ? {} : { maxRetries }), ...(Object.keys(backoff).length === 0 ? {} : { backoff }) };
}

/** Providers whose adapter has a reviewed retention wire (the registry enforces the same set by adapter id). */
const RETENTION_PROVIDERS: readonly string[] = ["anthropic", "openai", "openai-responses"];

export function routeExtras(providerId: string, options: RouteOptions): Pick<LlmRouteConfig, "retry" | "cacheRetention"> & Partial<LlmStreamTimeouts> {
  const retry = retryFromFlags(options);
  const waits = options.patience === undefined ? {} : waitsFor({
    minutes: options.patience === "auto" ? null : flagInteger("--patience", options.patience, 1, LONGEST_PATIENCE_MINUTES, `of minutes from 1 through ${LONGEST_PATIENCE_MINUTES}`) ?? null,
    effort: options.effort ?? options.reasoningEffort,
    local: STUDIO_LOCAL_PROVIDERS.some(id => id === providerId) || (options.baseUrl !== undefined && credentialOptionalOrigin(options.baseUrl)) });
  if (options.cacheRetention !== undefined && !isCacheRetention(options.cacheRetention)) throw new Error("--cache-retention must be short or long.");
  if (options.cacheRetention !== undefined && !RETENTION_PROVIDERS.includes(providerId)) {
    throw new Error(`--cache-retention is not admitted for provider ${providerId}: only ${RETENTION_PROVIDERS.join(", ")} have a reviewed retention wire.`);
  }
  return { ...waits, ...(retry === undefined ? {} : { retry }), ...(options.cacheRetention === undefined ? {} : { cacheRetention: options.cacheRetention }) };
}
