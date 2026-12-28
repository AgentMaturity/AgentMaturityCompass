/**
 * A few lines about what the AI thought, written by its company. AMC asks for them where the AI thinks anyway, so asking
 * never switches the thinking on. Read 2026-12-25, not verified with a key:
 * - Anthropic (platform.claude.com/docs/en/build-with-claude/adaptive-thinking): `display: "summarized"` beside `adaptive`,
 *   from Claude 4.6 on. The whole thinking counts, with or without a summary.
 * - Google (aistudio.google.com/docs/thinking): `includeThoughts`, from Gemini 2.5 on. The same holds for its cost.
 * - OpenAI (developers.openai.com/api/docs/guides/reasoning): `reasoning.summary`. OpenAI wants to check some organisations
 *   first and refuses the whole question until then, so AMC asks only when a person chose "always".
 */
import { claudeLevels, claudeVersion, thinksByItself } from "./providers/anthropicThinkingDefaults.js";
import { gptLevels } from "./providers/openaiLevels.js";

export type SummaryWish = "usual" | "always" | "never";
type Params = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Params => typeof value === "object" && value !== null ? value as Params : {};

/** Whether AMC can ask this AI for a summary at all. */
export function canSummarise(provider: string, model: string): boolean {
  if (provider === "anthropic") return (claudeVersion(model) ?? 0) >= 4.6 && claudeLevels(model).offered.length > 0;
  if (provider === "gemini" || provider === "gemini-audio") return /^gemini-helium/.test(model) || Number(/^gemini-(\d+(?:\.\d+)?)/.exec(model)?.[1] ?? 0) >= 2.5;
  return provider === "openai-responses" && gptLevels(provider, model).offered.length > 0;
}

/** The same for the typed wish (`--thinking-summary`). Nothing typed leaves the values as they are, and so does an AI that writes no summary. */
export function withTypedSummary(provider: string, model: string | undefined, params: Record<string, unknown>, typed: string | undefined): Record<string, unknown> {
  if (typed === undefined) return params;
  if (typed !== "usual" && typed !== "always" && typed !== "never") throw new Error("--thinking-summary takes usual, always or never.");
  return withSummary(provider, model ?? "", params, typed);
}

/** The values of a request with the wish for a summary, or the same values. */
export function withSummary(provider: string, model: string, params: Record<string, unknown>, wish: SummaryWish): Record<string, unknown> {
  if (wish === "never" || !canSummarise(provider, model)) return params;
  if (provider === "anthropic") {
    const { type } = fields(params.thinking), asked = type === "adaptive" || (type === undefined && fields(params.output_config).effort !== undefined);
    return asked || (type === undefined && thinksByItself(model)) ? { ...params, thinking: { type: "adaptive", display: "summarized" } } : params;
  }
  if (provider === "openai-responses") {
    const reasoning = fields(params.reasoning);
    return wish === "always" && reasoning.effort !== "none" ? { ...params, reasoning: { ...reasoning, summary: "auto" } } : params;
  }
  const config = fields(params.generationConfig), thinking = fields(config.thinkingConfig);
  return thinking.includeThoughts !== undefined || thinking.thinkingBudget === 0 ? params
    : { ...params, generationConfig: { ...config, thinkingConfig: { ...thinking, includeThoughts: true } } };
}
