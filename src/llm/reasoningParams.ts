/**
 * SH-PROVIDERS-02: `--thinking`, `--reasoning-effort` and `--thinking-budget` mapped to each native provider's wire.
 *
 * Pure and provider-honest: no effort name is remapped across providers (pi maps levels; AMC refuses an unknown one,
 * so the signed header never carries a value the operator did not write). A provider whose reasoning wire AMC cannot
 * yet decode or replay is refused here with the limit named, before any row exists:
 *
 *   - LM Studio, Azure and pi-ai: they name no way to set the level that AMC knows.
 *   - The other OpenAI-compatible routes: `reasoning_effort`, and `reasoning.effort` at OpenRouter.
 *   - OpenAI: `reasoning_effort` in Chat Completions, `reasoning.effort` in Responses. What one model lacks is refused
 *     by src/llm/providers/openaiLevels.ts.
 *   - Anthropic: thinking blocks are recorded with their signature (HP-53), and `anthropic-messages@6` sends the
 *     current turn's blocks back unchanged within a tool-use turn under history rule 2; earlier turns' blocks are
 *     omitted. A session recorded before that (history rule 1) is still refused at prepare when its history holds
 *     thinking. Not verified against the live API. `--reasoning-effort` alone is
 *     `output_config.effort`; whether the model then thinks depends on the model (src/llm/providers/
 *     anthropicThinkingDefaults.ts refuses the settings Anthropic documents as a 400, per model).
 *
 * HP-10 adds `--effort` (off, low, medium, high, xhigh, max) as one scale over the same rule: each level becomes the provider's
 * own flag through {@link EFFORT_TABLE}, only where the provider has a value of that name, so the table is one-to-one per
 * provider and the signed header's wire value names the level asked for. A level a provider lacks is refused in words
 * before any row exists; nothing is dropped or moved to a neighbouring level.
 *
 * The caller validates the result through the provider contract (`deepseekParams`, `geminiParams`, `ollamaParams`).
 */
import { deepseekParams } from "./providers/deepseekContract.js";

export interface ReasoningOptions {
  /** HP-10: one provider-neutral level ({@link EFFORT_LEVELS}), translated by {@link EFFORT_TABLE}; replaces the three flags below. */
  readonly effort?: string;
  readonly thinking?: string;
  readonly reasoningEffort?: string;
  /** Token budget as typed on the command line, or a number from an SDK. */
  readonly thinkingBudget?: string | number;
}

export interface ReasoningContext {
  readonly maxTokens: number;
  /** The run's tool mode; undefined means a tool seam may be offered. */
  readonly tools?: string;
}

const ANTHROPIC_MIN_BUDGET = 1024;
/** `output_config.effort` as Anthropic documents it; sent verbatim, never mapped from another provider's levels. */
const ANTHROPIC_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const GEMINI_LEVELS = ["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"] as const;
/** OpenAI, "Reasoning" (read 2026-12-25). `max` only through Responses. */
const OPENAI_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh"] as const;
const OLLAMA_LEVELS = ["low", "medium", "high", "max"] as const;

/** HP-10: the one effort scale `--effort` takes. */
export const EFFORT_LEVELS = ["off", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];
export interface Translation { readonly thinking?: "disabled"; readonly reasoningEffort?: string }

/** The companies and servers that share OpenAI's older form. What one model lacks is refused by ./providers/compatibleLevels.ts. */
const SAME_WORDS = { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" }, high: { reasoningEffort: "high" },
  xhigh: { reasoningEffort: "xhigh" }, max: { reasoningEffort: "max" } } as const;
export const COMPATIBLE_WITH_LEVELS = ["groq", "mistral", "xai", "openrouter", "together", "fireworks", "vllm", "llamacpp"] as const;

/**
 * HP-10: each level as the provider's own flags, then mapped by the per-provider rules below. Exact only, so the rule
 * above holds: a level is sent only where the provider has a value of the same name (Gemini spells it in capitals);
 * a level a provider lacks (DeepSeek medium, Gemini max) is absent here and refused, never moved to a neighbour.
 */
const EFFORT_TABLE: Readonly<Record<string, Partial<Record<Effort, Translation>>>> = Object.freeze({
  deepseek: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
  anthropic: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, xhigh: { reasoningEffort: "xhigh" }, max: { reasoningEffort: "max" } },
  gemini: { off: { thinking: "disabled" }, low: { reasoningEffort: "LOW" }, medium: { reasoningEffort: "MEDIUM" },
    high: { reasoningEffort: "HIGH" }, xhigh: { reasoningEffort: "XHIGH" } },
  "gemini-audio": { off: { thinking: "disabled" }, low: { reasoningEffort: "LOW" }, medium: { reasoningEffort: "MEDIUM" },
    high: { reasoningEffort: "HIGH" }, xhigh: { reasoningEffort: "XHIGH" } },
  openai: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, xhigh: { reasoningEffort: "xhigh" } },
  "openai-responses": { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, xhigh: { reasoningEffort: "xhigh" }, max: { reasoningEffort: "max" } },
  ollama: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
  ...Object.fromEntries(COMPATIBLE_WITH_LEVELS.map(id => [id, SAME_WORDS]))
});

/** `--effort` as the provider's own reasoning options, or a refusal in words before any request exists. */
function effortOptions(providerId: string, options: ReasoningOptions): ReasoningOptions {
  if (options.effort === undefined) return options;
  if (options.thinking !== undefined || options.reasoningEffort !== undefined || options.thinkingBudget !== undefined) {
    throw new Error("--effort replaces --thinking, --reasoning-effort and --thinking-budget; give one or the other, not both.");
  }
  return effortFlags(providerId, options.effort);
}

/** One level as the provider's own flags, or a refusal in words. */
export function effortFlags(providerId: string, effort: string): Translation {
  if (!(EFFORT_LEVELS as readonly string[]).includes(effort)) throw new Error(`--effort must be one of ${EFFORT_LEVELS.join(", ")}.`);
  const levels = Object.hasOwn(EFFORT_TABLE, providerId) ? EFFORT_TABLE[providerId]! : null;
  if (levels === null) {
    throw new Error(`--effort is not admitted for provider ${JSON.stringify(providerId)}: AMC does not know which levels this route takes, `
      + "so it sends none.");
  }
  const translated = levels[effort as Effort];
  if (translated === undefined) {
    const offered = EFFORT_LEVELS.filter(level => levels[level] !== undefined);
    throw new Error(`--effort ${effort} has no matching setting on ${providerId}, and AMC does not move it to a nearby level. `
      + `Choose one of ${offered.join(", ")}.`);
  }
  return translated;
}

function wants(options: ReasoningOptions): boolean {
  return options.thinking !== undefined || options.reasoningEffort !== undefined || options.thinkingBudget !== undefined;
}

function budget(options: ReasoningOptions): number | undefined {
  if (options.thinkingBudget === undefined) return undefined;
  const value = typeof options.thinkingBudget === "number" ? options.thinkingBudget : Number(options.thinkingBudget);
  if (!Number.isSafeInteger(value) || value < 0 || String(options.thinkingBudget).trim() === "") {
    throw new Error("--thinking-budget must be a non-negative integer token count.");
  }
  return value;
}

function mode(options: ReasoningOptions): "enabled" | "disabled" | undefined {
  if (options.thinking === undefined) return undefined;
  if (options.thinking !== "enabled" && options.thinking !== "disabled") throw new Error("--thinking must be enabled or disabled.");
  return options.thinking;
}

/** The provider-specific reasoning params for `providerId`, `{}` when none were asked for, or a thrown refusal. */
export function reasoningParamsFor(providerId: string, requested: ReasoningOptions, context: ReasoningContext): Record<string, unknown> {
  const options = effortOptions(providerId, requested);
  if (!wants(options)) return {};
  switch (providerId) {
    case "deepseek": {
      if (options.thinkingBudget !== undefined) throw new Error("--thinking-budget is not a DeepSeek wire option; DeepSeek takes --thinking and --reasoning-effort.");
      const params = { ...(options.thinking === undefined ? {} : { thinking: { type: options.thinking } }),
        ...(options.reasoningEffort === undefined ? {} : { reasoning_effort: options.reasoningEffort }) };
      // The contract refuses an unknown mode or a remapped effort here, before any surface spawns or records anything.
      deepseekParams({ max_tokens: context.maxTokens, ...params });
      return params;
    }
    case "anthropic": {
      const effort = options.reasoningEffort;
      if (effort !== undefined && !(ANTHROPIC_EFFORTS as readonly string[]).includes(effort)) {
        throw new Error(`--reasoning-effort for Anthropic must be one of ${ANTHROPIC_EFFORTS.join(", ")} (sent verbatim as output_config.effort).`);
      }
      const outputConfig = effort === undefined ? {} : { output_config: { effort } };
      const on = mode(options);
      const tokens = budget(options);
      if (on === "disabled") {
        if (tokens !== undefined) throw new Error("--thinking disabled takes no --thinking-budget.");
        return { thinking: { type: "disabled" }, ...outputConfig };
      }
      if (on === undefined && tokens === undefined) return outputConfig;
      // A budget asks for manual thinking (Claude 4.5/4.6); none asks for adaptive thinking (Claude 4.6 and later).
      if (tokens !== undefined && (tokens < ANTHROPIC_MIN_BUDGET || tokens >= context.maxTokens)) {
        throw new Error(`--thinking-budget must be at least ${ANTHROPIC_MIN_BUDGET} and below --max-tokens (${context.maxTokens}).`);
      }
      return { thinking: tokens === undefined ? { type: "adaptive" } : { type: "enabled", budget_tokens: tokens }, ...outputConfig };
    }
    case "gemini": case "gemini-audio": {
      const on = mode(options);
      const tokens = budget(options);
      const level = options.reasoningEffort;
      if (level !== undefined && !(GEMINI_LEVELS as readonly string[]).includes(level)) {
        throw new Error(`--reasoning-effort for Gemini must be one of ${GEMINI_LEVELS.join(", ")} (sent verbatim as thinkingLevel).`);
      }
      if (tokens !== undefined && level !== undefined) throw new Error("Gemini takes --thinking-budget or --reasoning-effort, not both.");
      if (on === "disabled" && (tokens !== undefined && tokens !== 0 || level !== undefined)) throw new Error("--thinking disabled conflicts with a Gemini budget or level.");
      const thinkingConfig = { ...(on === undefined ? {} : { includeThoughts: on === "enabled" }),
        ...(on === "disabled" ? { thinkingBudget: 0 } : tokens === undefined ? {} : { thinkingBudget: tokens }),
        ...(level === undefined ? {} : { thinkingLevel: level }) };
      return { generationConfig: { thinkingConfig } };
    }
    case "openai": case "openai-responses": case "groq": case "mistral": case "xai": case "openrouter": case "together": case "fireworks": case "vllm": case "llamacpp": {
      if (options.thinkingBudget !== undefined) throw new Error(`--thinking-budget is not a wire option of ${providerId}; it takes --reasoning-effort.`);
      const levels: readonly string[] = providerId === "openai" ? OPENAI_LEVELS : [...OPENAI_LEVELS, "max"];
      const on = mode(options);
      if (on === "enabled") throw new Error(`${providerId} has no switch that turns thinking on; choose a level with --reasoning-effort.`);
      if (on === "disabled" && options.reasoningEffort !== undefined) throw new Error(`${providerId} takes --thinking disabled or --reasoning-effort, not both.`);
      const effort = options.reasoningEffort ?? "none";
      if (!levels.includes(effort)) throw new Error(`--reasoning-effort for ${providerId} must be one of ${levels.join(", ")} (sent verbatim).`);
      return providerId === "openai-responses" || providerId === "openrouter" ? { reasoning: { effort } } : { reasoning_effort: effort };
    }
    case "ollama": {
      if (options.thinkingBudget !== undefined) throw new Error("--thinking-budget is not an Ollama wire option; Ollama takes --thinking or --reasoning-effort.");
      const on = mode(options);
      const level = options.reasoningEffort;
      if (level !== undefined && !(OLLAMA_LEVELS as readonly string[]).includes(level)) {
        throw new Error(`--reasoning-effort for Ollama must be one of ${OLLAMA_LEVELS.join(", ")} (sent verbatim as think).`);
      }
      if (on !== undefined && level !== undefined) throw new Error("Ollama takes --thinking or --reasoning-effort, not both.");
      return { think: level ?? (on === "enabled") };
    }
    default:
      throw new Error(`--thinking, --reasoning-effort and --thinking-budget are not admitted for provider ${JSON.stringify(providerId)}: `
        + `native reasoning controls reach deepseek, anthropic, gemini, openai, openai-responses, ollama, ${COMPATIBLE_WITH_LEVELS.join(", ")}.`);
  }
}
