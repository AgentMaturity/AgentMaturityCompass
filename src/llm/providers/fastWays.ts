/**
 * The faster way of an AI, which its company sells at a higher price: the same model, answered sooner.
 *
 * - Anthropic (platform.claude.com/docs/en/build-with-claude/fast-mode): `speed: "fast"`, and `usage.speed` says what ran.
 *   Claude Opus 5 has it as a trial that needs a header and a word with Anthropic, and Opus 5.6 only on Google Cloud, so
 *   neither stands here.
 * - OpenAI (developers.openai.com/api/docs/guides/fast-mode and /pricing): `service_tier: "fast"`. The answer says "fast",
 *   or "priority" for GPT 5.6 and older, or "default" when it ran at the usual speed and price.
 *
 * Both pages were read on 2026-12-25. Neither way was tried with a real key.
 */
export type Speed = "fast" | "standard";

const TIMES: readonly { readonly company: "anthropic" | "openai"; readonly models: readonly string[]; readonly times: number }[] = [
  { company: "anthropic", times: 2, models: ["claude-opus-5-5", "claude-fable-5-2", "claude-mythos-5-2"] },
  { company: "openai", times: 2, models: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna",
    "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.4", "gpt-5.4-mini", "gpt-5.2", "gpt-5.1"] },
  { company: "openai", times: 2.5, models: ["gpt-5.5"] }
];
const companyOf = (provider: string): string => provider === "openai-responses" ? "openai" : provider;
/** A name may end with the day the model came out: 20261130 or 2026-11-30. */
const withoutDay = (model: string): string => model.replace(/-(?:\d{8}|\d{4}-\d{2}-\d{2})$/, "");

/** How many times the usual price the faster way costs, or null for a model that has none. */
export function fastTimes(provider: string, model: string): number | null {
  const company = companyOf(provider), name = withoutDay(model);
  return TIMES.find(one => one.company === company && one.models.includes(name))?.times ?? null;
}

type Params = Readonly<Record<string, unknown>>;
export const withFast = (provider: string, params: Params): Record<string, unknown> =>
  ({ ...params, ...(companyOf(provider) === "openai" ? { service_tier: "fast" } : { speed: "fast" }) });

/** OpenAI's older word for the same thing counts too. */
export const asksFast = (params: Params): boolean => params.speed === "fast" || params.service_tier === "fast" || params.service_tier === "priority";
export function withoutFast(params: Params): Record<string, unknown> {
  const { speed: _speed, service_tier: _tier, ...usual } = params;
  return usual;
}

/** What the answer says about its speed. Nothing for a word that AMC does not know. */
export function speedOf(reported: unknown): { readonly speed?: Speed } {
  return reported === "fast" || reported === "priority" ? { speed: "fast" } : reported === "standard" || reported === "default" ? { speed: "standard" } : {};
}
