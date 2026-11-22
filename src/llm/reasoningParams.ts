/**
 * SH-PROVIDERS-02: `--thinking`, `--reasoning-effort` and `--thinking-budget` mapped to each native provider's wire.
 *
 * Pure and provider-honest: no effort name is remapped across providers (pi maps levels; AMC refuses an unknown one,
 * so the signed header never carries a value the operator did not write). A provider whose reasoning wire AMC cannot
 * yet decode or replay is refused here with the limit named, before any row exists:
 *
 *   - OpenAI Chat / Responses and every OpenAI-compatible route: `reasoning_effort` would be sent, but both decoders
 *     refuse reasoning output and admission marks `thinking-output` unsupported (deferred, D-05).
 *   - Anthropic: thinking blocks are recorded but `anthropic-messages@4` cannot replay them with a signature, so a
 *     thinking request (`adaptive`, or manual `enabled` with `budget_tokens`) is admitted only for a tools-free,
 *     single-turn run. A resumed or multi-turn session is refused at prepare by capability admission
 *     (`thinking-replay`), before spend (deferred signed replay, D-01). `--reasoning-effort` alone is
 *     `output_config.effort`; whether the model then thinks depends on the model, so src/llm/providers/
 *     anthropicThinkingDefaults.ts sends the explicit disable or refuses, per model, before any request.
 *
 * HP-10 adds `--effort` (off, low, medium, high, max) as one scale over the same rule: each level becomes the provider's
 * own flag through {@link EFFORT_TABLE}, only where the provider has a value of that name, so the table is one-to-one per
 * provider and the signed header's wire value names the level asked for. A level a provider lacks is refused in words
 * before any row exists; nothing is dropped or moved to a neighbouring level. The two refusals above stand: their
 * recorded reasons (no reasoning decoder for OpenAI; no signed thinking replay for Anthropic) are still true.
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
const GEMINI_LEVELS = ["MINIMAL", "LOW", "MEDIUM", "HIGH"] as const;
const OLLAMA_LEVELS = ["low", "medium", "high", "max"] as const;

/** HP-10: the one effort scale `--effort` takes. */
export const EFFORT_LEVELS = ["off", "low", "medium", "high", "max"] as const;
type Effort = (typeof EFFORT_LEVELS)[number];
type Translation = Pick<ReasoningOptions, "thinking" | "reasoningEffort">;

/**
 * HP-10: each level as the provider's own flags, then mapped by the per-provider rules below. Exact only, so the rule
 * above holds: a level is sent only where the provider has a value of the same name (Gemini spells it in capitals);
 * a level a provider lacks (DeepSeek medium, Gemini max) is absent here and refused, never moved to a neighbour.
 */
const EFFORT_TABLE: Readonly<Record<string, Partial<Record<Effort, Translation>>>> = Object.freeze({
  deepseek: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
  anthropic: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } },
  gemini: { off: { thinking: "disabled" }, low: { reasoningEffort: "LOW" }, medium: { reasoningEffort: "MEDIUM" }, high: { reasoningEffort: "HIGH" } },
  "gemini-audio": { off: { thinking: "disabled" }, low: { reasoningEffort: "LOW" }, medium: { reasoningEffort: "MEDIUM" }, high: { reasoningEffort: "HIGH" } },
  ollama: { off: { thinking: "disabled" }, low: { reasoningEffort: "low" }, medium: { reasoningEffort: "medium" },
    high: { reasoningEffort: "high" }, max: { reasoningEffort: "max" } }
});

/** `--effort` as the provider's own reasoning options, or a refusal in words before any request exists. */
function effortOptions(providerId: string, options: ReasoningOptions): ReasoningOptions {
  if (options.effort === undefined) return options;
  if (options.thinking !== undefined || options.reasoningEffort !== undefined || options.thinkingBudget !== undefined) {
    throw new Error("--effort replaces --thinking, --reasoning-effort and --thinking-budget; give one or the other, not both.");
  }
  if (!(EFFORT_LEVELS as readonly string[]).includes(options.effort)) throw new Error(`--effort must be one of ${EFFORT_LEVELS.join(", ")}.`);
  const levels = Object.hasOwn(EFFORT_TABLE, providerId) ? EFFORT_TABLE[providerId]! : null;
  if (levels === null) {
    throw new Error(`--effort is not admitted for provider ${JSON.stringify(providerId)}: AMC does not decode this route's reasoning output yet, `
      + "so it sends no reasoning setting rather than one it cannot record (OpenAI and compatible routes: D-05).");
  }
  const translated = levels[options.effort as Effort];
  if (translated === undefined) {
    const offered = EFFORT_LEVELS.filter(level => levels[level] !== undefined);
    throw new Error(`--effort ${options.effort} has no matching setting on ${providerId}, and AMC does not move it to a nearby level. `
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
      if (context.tools !== "none") {
        throw new Error("Anthropic thinking is admitted only with --tools none: anthropic-messages@4 cannot replay a signed thinking block beside tool calls (signed replay is deferred, D-01). A resumed session is refused at prepare for the same reason.");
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
        + "native reasoning controls reach deepseek, anthropic (tools-free), gemini and ollama; OpenAI reasoning output is not decoded yet (D-05).");
  }
}
